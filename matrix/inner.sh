#!/usr/bin/env bash
# The part of a matrix run that happens INSIDE the network namespace. Started by run.sh, never
# by hand: it reads the P01_* variables run.sh sets. Every process it starts gets a clean
# environment (`env -i`) with the cell's TZ and clock offset, and nothing else of the caller's.
set -euo pipefail
here=$P01_HERE root=$P01_ROOT run_dir=$P01_RUN_DIR
offset_s=$P01_OFFSET_S
offset_ms=$(( offset_s * 1000 ))
workers=$P01_WORKERS

# ── prove the block before anything runs ─────────────────────────────────────────────────
if timeout 5 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null; then
  echo "netblock: FAILED – a TCP connection to 1.1.1.1:443 works in this namespace"; exit 99
fi
if timeout 5 getent hosts example.com >/dev/null 2>&1; then
  echo "netblock: FAILED – DNS answers in this namespace"; exit 99
fi
(exec 3<>/dev/tcp/127.0.0.1/1) 2>/dev/null || true
echo "netblock: ok – interfaces: $(ip -br link | awk '{print $1}' | tr '\n' ' '), routes: $(ip route | wc -l), no TCP to 1.1.1.1:443, no DNS"

# CI=true as on GitHub: Vitest writes no new snapshot, Playwright refuses `test.only`.
base_env=(env -i "PATH=$PATH" "HOME=$HOME" LANG=C.UTF-8 CI=true "TZ=$P01_TZ")
# PGHOST: the folder of Postgres' unix socket (run.sh); the database URL names no host.
py_env=("${base_env[@]}" "PYTHONPATH=$here/py" "P01_CLOCK_OFFSET_S=$offset_s" "PGHOST=$P01_PG_SOCK")
# The Next server (Node) reads the cell clock through libfaketime, like Postgres.
node_clock=()
if [ "$offset_s" != 0 ]; then
  [ -f "$P01_FAKETIME_LIB" ] || { echo "libfaketime not found: $P01_FAKETIME_LIB"; exit 97; }
  # One sign, also for a negative offset: libfaketime reads «+-90» as no offset at all.
  node_clock=("LD_PRELOAD=$P01_FAKETIME_LIB" "FAKETIME=$(printf '%+d' "$offset_s")" FAKETIME_DONT_FAKE_MONOTONIC=1)
fi

echo "clock: real $(date -u +%FT%TZ)$( [ "$offset_s" != 0 ] && echo ", cell $(date -u -d "@$(( $(date +%s) + offset_s ))" +%FT%TZ)" ) – TZ $P01_TZ"

case "$P01_SUITE" in
  pytest)
    args=(-p no:cacheprovider -q -o console_output_style=classic --junitxml="$run_dir/junit.xml" --timeout=900)
    # sitecustomize imports time_machine before pytest can rewrite its plugin's asserts; the
    # suite turns every warning into an error, so this one category is let through.
    args+=(-W ignore::pytest.PytestAssertRewriteWarning)
    # 1 worker = no xdist at all: plain `uv run pytest`, one database.
    [ "$workers" -gt 1 ] && args+=(-n "$workers")
    [ -n "$P01_SEED" ] && args+=(--random-order-bucket=global --random-order-seed="$P01_SEED")
    [ "$P01_REPEAT" -gt 0 ] && args+=(--count="$P01_REPEAT" --repeat-scope=module)
    cd "$root/backend"
    # The variables of CI's backend job (ci.yml, «Run tests with coverage»).
    timeout "${P01_TIME_LIMIT:-2700}" "${py_env[@]}" "DATABASE_URL=$P01_DB_URL" "TEST_DATABASE_URL=$P01_DB_URL" \
      SECRET_KEY=ci-test-secret-key-not-for-production-use-1234567890 \
      .venv/bin/pytest "${args[@]}" "$@"
    ;;

  vitest)
    args=(--config "$here/vitest/vitest.matrix.config.ts" --maxWorkers="$workers"
      --reporter=default --reporter=junit --outputFile.junit="$run_dir/junit.xml")
    [ -n "$P01_SEED" ] && args+=(--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed="$P01_SEED")
    # --repeats n runs each test n more times: 19 = 20 times in a row, in the file's one context.
    [ "$P01_REPEAT" -gt 0 ] && args+=(--repeats=$(( P01_REPEAT - 1 )))
    cd "$root/frontend"
    timeout "${P01_TIME_LIMIT:-2700}" "${base_env[@]}" "P01_CLOCK_OFFSET_MS=$offset_ms" \
      pnpm exec vitest run "${args[@]}" "$@"
    ;;

  e2e)
    # CI's job «E2E (@smoke)»: migrate, seed with the CI password, uvicorn on :8000, the
    # production bundle on :3000 (matrix/build-frontend.sh), then Playwright. The ports are
    # private to this namespace.
    password=e2e-ci-password-not-a-secret # gitleaks:allow
    print_token=e2e-print-agent-token-not-a-secret # gitleaks:allow
    standalone=$root/frontend/.next/standalone
    [ -f "$standalone/server.js" ] || { echo "no production bundle – run matrix/build-frontend.sh first"; exit 96; }
    work=$(mktemp -d)
    db=("DATABASE_URL=$P01_DB_URL" "PYTHONPATH=$here/py:$root/backend")
    py=$root/backend/.venv/bin
    (cd "$work" && "${py_env[@]}" "${db[@]}" "$py/alembic" -c "$root/backend/alembic.ini" upgrade head) >"$run_dir/migrate.log" 2>&1 \
      || { tail -20 "$run_dir/migrate.log"; exit 1; }
    (cd "$work" && "${py_env[@]}" "${db[@]}" "ADMIN_SEED_PASSWORD=$password" "VIEWER_PASSWORD=$password" \
      "$py/python" -m app.seeds) >"$run_dir/seed.log" 2>&1 || { tail -20 "$run_dir/seed.log"; exit 1; }
    (cd "$work" && exec "${py_env[@]}" "${db[@]}" CORS_ORIGINS=http://localhost:3000 "PRINT_AGENT_TOKEN=$print_token" \
      "$py/uvicorn" app.main:app --host 127.0.0.1 --port 8000 --log-level warning) >"$run_dir/api.log" 2>&1 &
    (cd "$standalone" && exec "${base_env[@]}" "${node_clock[@]}" PORT=3000 HOSTNAME=127.0.0.1 \
      API_URL=http://localhost:8000 node server.js) >"$run_dir/web.log" 2>&1 &
    for _ in $(seq 90); do curl -sf --max-time 5 -o /dev/null localhost:8000/health && break; sleep 1; done
    curl -sf --max-time 5 -o /dev/null localhost:8000/health || { echo "the backend did not answer"; tail -20 "$run_dir/api.log"; exit 1; }
    for _ in $(seq 90); do curl -sf --max-time 10 -o /dev/null localhost:3000/login && break; sleep 1; done
    curl -sf --max-time 10 -o /dev/null localhost:3000/login || { echo "the frontend did not answer"; tail -20 "$run_dir/web.log"; exit 1; }
    echo "servers: backend Date header «$(curl -sI localhost:8000/health | tr -d '\r' | awk -F': ' 'tolower($1) == "date" {print $2}')», frontend «$(curl -sI localhost:3000/login | tr -d '\r' | awk -F': ' 'tolower($1) == "date" {print $2}')»"

    # No arguments = CI's set. Retries are off: a retry hides the candidate.
    select=(--grep @smoke --grep-invert @quarantine)
    [ $# -gt 0 ] && select=("$@")
    [ "$P01_REPEAT" -gt 0 ] && select+=(--repeat-each="$P01_REPEAT")
    cd "$root/frontend"
    timeout "${P01_TIME_LIMIT:-2700}" "${base_env[@]}" "P01_CLOCK_OFFSET_MS=$offset_ms" "P01_TZ=$P01_TZ" \
      E2E_BASE_URL=http://localhost:3000 API_BASE_URL=http://localhost:8000 NEXT_PUBLIC_API_URL=http://localhost:8000 \
      TEST_USERNAME=admin "TEST_PASSWORD=$password" "VIEWER_PASSWORD=$password" "PRINT_AGENT_TOKEN=$print_token" \
      "PLAYWRIGHT_JUNIT_OUTPUT_NAME=$run_dir/junit.xml" \
      pnpm exec playwright test --config "$here/playwright/playwright.matrix.config.ts" --project chromium \
      --workers="$workers" --retries=0 --reporter=list,junit --output "$run_dir/pw-results" "${select[@]}"
    ;;
esac
