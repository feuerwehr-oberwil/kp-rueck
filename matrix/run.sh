#!/usr/bin/env bash
# One run of one suite in one cell of the clock and calendar matrix.
#
#   matrix/run.sh <cell> <suite> [label] [-- extra arguments for the test runner]
#
#   cell   C1 C2 C3 C4 C5 Z1 Z2 Z3 Z4 O1 R1 P1 P2-1 P2-max   (matrix/lib/cells.sh)
#   suite  pytest | vitest | e2e                              (e2e serves the bundle of matrix/build-frontend.sh)
#   label  name of this run (default: date, time and process id). Results go to
#          $P01_OUT/runs/<suite>/<cell>/<label>/: log.txt, junit.xml, meta.env, tests.tsv – and one
#          row is appended to $P01_OUT/RESULTS.tsv. One folder is one run: a label that was used
#          before for this suite and cell is refused.
#
# The suites run unchanged. The cell comes from outside: environment variables (TZ, the clock
# offset), matrix/py/sitecustomize.py (Python), matrix/vitest/ (Vitest), matrix/playwright/
# (browser clock and time zone), libfaketime (Postgres, the Next server). README.md lists per
# cell which clocks that covers.
#
# No outbound network: the suite, the servers and the browser run in a new network namespace
# that has only a loopback interface, and the run stops when a connection to the outside still
# works there. Postgres is a podman container with `--network none`; the suite reaches it
# through a unix socket. The run takes down everything it starts.
#
# Knobs: P01_OUT (output folder, default matrix/out), P01_SEED (O1), P01_WORKERS (overrides
# the cell's worker count), P01_REPEAT (overrides R1's 20), P01_ANON_CGROUP +
# P01_ANON_LIMIT_GB (wait while the cgroup's anon memory is above the limit; P cells skip
# instead, exit 75), P01_PG_IMAGE, P01_FAKETIME_LIB, P01_TIME_LIMIT (seconds).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
# shellcheck source=lib/cells.sh
. "$here/lib/cells.sh"

[ $# -ge 2 ] || { sed -n '2,12p' "$0" >&2; exit 2; }
cell=$1 suite=$2; shift 2
label=$(date +%Y%m%d-%H%M%S)-$$
if [ $# -gt 0 ] && [ "$1" != -- ]; then label=$1; shift; fi
[ "${1:-}" = -- ] && shift
cell_config "$cell"
case "$suite" in pytest | vitest | e2e) ;; *) echo "unknown suite: $suite (pytest | vitest | e2e)" >&2; exit 2 ;; esac

# Absolute paths: inner.sh changes into backend/ or frontend/ before the suite writes its report
# and before the Next server loads the library.
out=$(realpath -m "${P01_OUT:-$here/out}")
run_dir=$out/runs/$suite/$cell/$label
mkdir -p "$out/runs/$suite/$cell"
# One folder is one run. In a folder that exists, an earlier report would stand in for a run
# that writes none, and two runs at the same time would read each other's. `mkdir` without -p
# fails for the second of two runs that start together, too.
mkdir "$run_dir" || { [ ! -d "$run_dir" ] || echo "one folder is one run: take another label, or none" >&2; exit 2; }
log=$run_dir/log.txt
pg_image=${P01_PG_IMAGE:-localhost/p01-kp-rueck-pg-faketime:16}
faketime_lib=$(realpath -m "${P01_FAKETIME_LIB:-$out/tools/libfaketime.so.1}")
workers=${P01_WORKERS:-$CELL_WORKERS}
# The specs share one board and the repository's Playwright config pins one worker: only
# P2-max leaves that.
[ "$suite" = e2e ] && [ "$cell" != P2-max ] && workers=${P01_WORKERS:-1}
repeat=$CELL_REPEAT
[ "$repeat" -gt 0 ] && repeat=${P01_REPEAT:-$repeat}
seed=
[ "$CELL_ORDER" = 1 ] && seed=${P01_SEED:-$(( (RANDOM << 15) | RANDOM ))}

say() { echo "[$(date +%H:%M:%S)] $*" | tee -a "$log" >&2; }

# ── the shared memory cap ────────────────────────────────────────────────────────────────
anon_gb() { awk '$1 == "anon" { printf "%d", $2 / 1073741824 }' "$P01_ANON_CGROUP/memory.stat" 2>/dev/null || echo 0; }
if [ -n "${P01_ANON_CGROUP:-}" ]; then
  limit=${P01_ANON_LIMIT_GB:-12}
  while [ "$(anon_gb)" -ge "$limit" ]; do
    if [ "$CELL_BUSY" -gt 0 ] || [ "$workers" -gt 2 ]; then
      say "SKIP: anon memory $(anon_gb) GB is at or above ${limit} GB"
      echo -e "$(date -Is)\tskip\t$suite\t$cell\t$label\tanon>=${limit}GB" >>"$out/RESULTS.tsv"
      exit 75
    fi
    say "anon memory $(anon_gb) GB is at or above ${limit} GB – waiting 5 minutes"
    sleep 300
  done
fi

# ── what this run starts, and how it stops ───────────────────────────────────────────────
pg=
sock=
busy_pids=()
cleanup() {
  for pid in "${busy_pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  [ -z "$pg" ] || podman rm -f -v "$pg" >/dev/null 2>&1 || true
  [ -z "$sock" ] || rm -rf "$sock" 2>/dev/null || podman unshare rm -rf "$sock" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ── the cell clock: one offset for every process of this run ─────────────────────────────
offset_s=0
if [ -n "$CELL_CLOCK_UTC" ]; then
  offset_s=$(( $(date -u -d "$CELL_CLOCK_UTC" +%s) - $(date +%s) ))
fi
# For libfaketime, with exactly one sign. The offset is negative when the cell's instant is in
# the past, and libfaketime reads «+-90» as no offset at all.
faketime=$(printf '%+d' "$offset_s")

# ── Postgres (pytest, e2e): no network, unix socket, the cell clock through libfaketime ──
db_url=
if [ "$suite" != vitest ]; then
  db=kprueck_test
  [ "$suite" = e2e ] && db=kprueck
  pg=p01-kp-rueck-pg-$suite-$cell-$label-$$
  sock=$(mktemp -d /tmp/p01-kp-rueck-sock.XXXXXX)
  chmod 777 "$sock"
  pg_env=(-e POSTGRES_USER=kprueck -e POSTGRES_PASSWORD=kprueck -e "POSTGRES_DB=$db")
  if [ "$offset_s" != 0 ]; then
    pg_env+=(-e LD_PRELOAD=/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1 -e "FAKETIME=$faketime"
      -e FAKETIME_DONT_FAKE_MONOTONIC=1)
  fi
  # --user postgres: the entrypoint must not switch users under libfaketime (it hangs there).
  # fsync off: a throwaway database. The server's own time zone stays UTC, as in production.
  podman run -d --name "$pg" --user postgres --network none "${pg_env[@]}" \
    -v "$sock:/var/run/postgresql" "$pg_image" -c fsync=off -c full_page_writes=off >/dev/null
  for _ in $(seq 90); do
    [ -S "$sock/.s.PGSQL.5432" ] && podman exec "$pg" pg_isready -h 127.0.0.1 -U kprueck -d "$db" -q 2>/dev/null && break
    sleep 1
  done
  podman exec "$pg" pg_isready -h 127.0.0.1 -U kprueck -d "$db" -q || { say "Postgres did not start"; podman logs --tail 20 "$pg" >&2; exit 1; }
  # No host in the URL: asyncpg reads the socket folder from PGHOST (inner.sh). A `?host=/…` in
  # the URL is rendered with `%2F`, which alembic's ini parser refuses in the migration tests.
  db_url="postgresql+asyncpg://kprueck:kprueck@/$db"
  say "postgres: $pg, database now() = $(podman exec "$pg" psql -U kprueck -d "$db" -Atc 'select now()')"
fi

# ── P1: busy processes on the same CPUs as the suite ─────────────────────────────────────
pin=()
if [ "$CELL_BUSY" -gt 0 ]; then
  last=$(( $(nproc) - 1 ))
  cpus=$(( last - CELL_BUSY + 1 ))-$last
  for _ in $(seq "$CELL_BUSY"); do
    taskset -c "$cpus" timeout 600 sh -c 'while :; do :; done' &
    busy_pids+=($!)
  done
  pin=(taskset -c "$cpus")
  say "P1: $CELL_BUSY busy processes and the suite on CPUs $cpus, for at most 10 minutes"
fi

# The wrapper configs in matrix/ import the frontend's packages (vitest, @playwright/test).
# -f: a link that is there but leads nowhere yet (no frontend/node_modules) is no error, and
# neither is a second run that makes the link at the same moment.
[ -e "$here/node_modules" ] || ln -sfn ../frontend/node_modules "$here/node_modules"

started=$(date +%s)
cat >"$run_dir/meta.env" <<META
cell=$cell
suite=$suite
label=$label
started=$(date -Is)
tz=$CELL_TZ
clock_start_utc=$CELL_CLOCK_UTC
offset_s=$offset_s
workers=$workers
seed=$seed
repeat=$repeat
busy=$CELL_BUSY
commit=$(git -C "$root" rev-parse --short HEAD)
META

# ── the suite, inside a namespace with loopback only and its own process tree ────────────
# Two user namespaces: the first one (root inside) may bring the loopback interface up; the
# second one maps back to the caller's uid, so the suite does not run as root. --pid with
# --kill-child: when inner.sh ends, the kernel stops every process it left behind.
say "start: cell $cell, suite $suite, TZ $CELL_TZ, clock ${CELL_CLOCK_UTC:-real} UTC (offset ${offset_s}s), workers $workers${seed:+, seed $seed}, repeat $repeat"
set +e
"${pin[@]}" env \
  P01_HERE="$here" P01_ROOT="$root" P01_RUN_DIR="$run_dir" P01_SUITE="$suite" P01_CELL="$cell" \
  P01_TZ="$CELL_TZ" P01_OFFSET_S="$offset_s" P01_DB_URL="$db_url" P01_PG_SOCK="$sock" P01_WORKERS="$workers" \
  P01_SEED="$seed" P01_REPEAT="$repeat" P01_FAKETIME_LIB="$faketime_lib" \
  P01_TIME_LIMIT="${P01_TIME_LIMIT:-}" P01_UID="$(id -u)" P01_GID="$(id -g)" \
  unshare --user --map-root-user --net --pid --fork --mount-proc --kill-child bash -c '
    ip link set lo up || exit 98
    exec unshare --user --map-user="$P01_UID" --map-group="$P01_GID" bash "$P01_HERE/inner.sh" "$@"
  ' inner "$@" >>"$log" 2>&1
rc=$?
set -e
seconds=$(( $(date +%s) - started ))
{ echo "rc=$rc"; echo "seconds=$seconds"; echo "ended=$(date -Is)"; } >>"$run_dir/meta.env"
say "end: rc $rc after ${seconds}s"

python3 "$here/collect.py" "$out" "$run_dir" | tee -a "$log" >&2 || true
exit "$rc"
