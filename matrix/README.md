# Clock and calendar matrix

Runs the existing suites, unchanged, in cells that move the clock, the time zone, the test
order, the repetition or the load. The check is the pass rate per test and cell: a test below
100 % in a cell is a candidate.

```bash
matrix/build-frontend.sh                   # only for the e2e suite: once, and again after a frontend change
matrix/run.sh <cell> <suite> [label]       # one run: suite = pytest | vitest | e2e
matrix/aggregate.py <out folder>           # pass rate per test and cell, prints the candidates
```

`P01_OUT` names the output folder (default `matrix/out`). One run writes
`runs/<suite>/<cell>/<label>/` (`log.txt`, `junit.xml`, `meta.env`, `tests.tsv`) and appends a
row to `RESULTS.tsv`. One folder is one run: without a label the folder is named after date,
time and process id, and `run.sh` refuses a label that was used before for the same suite and
cell. Arguments after `--` go to the test runner, so one test in one cell is:

```bash
matrix/run.sh C3 pytest repro -- tests/test_events.py::test_name
matrix/run.sh Z4 vitest repro -- lib/some.test.ts
matrix/run.sh C5 e2e repro -- tests/e2e/15-time-indicators
```

## Needs

- `podman` (rootless), `unshare` and `ip` (util-linux, iproute2), unprivileged user namespaces,
  and `curl` for the e2e suite.
- `backend/.venv` from `uv sync --frozen --dev --python 3.12` in `backend/`, plus, from the
  repository root,
  `uv pip install --python backend/.venv/bin/python time-machine pytest-random-order pytest-repeat pytest-timeout`.
- `frontend/node_modules` from `pnpm install --frozen-lockfile` in `frontend/`, and Playwright's
  Chromium.
- For the e2e suite, the bundle of `matrix/build-frontend.sh` in `frontend/.next`. A run serves
  the bundle that is there: build again after a frontend change. The bundle is CI's, with
  `NEXT_PUBLIC_API_URL=http://localhost:8000` built in, so build again too before another script
  reuses `frontend/.next` with its skip-build option and a backend on another port.
- The Postgres image with libfaketime, and the library itself for the Next server:

  ```bash
  out=${P01_OUT:-matrix/out}
  mkdir -p "$out/tools"
  podman build -t localhost/p01-kp-rueck-pg-faketime:16 matrix/postgres
  podman run --rm mirror.gcr.io/library/postgres:16 sh -c 'apt-get update >&2 \
    && apt-get install -y --no-install-recommends libfaketime >&2 \
    && cat /usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1' > "$out/tools/libfaketime.so.1"
  ```

  Two builds of the library. `postgres/Containerfile` compiles it without its sleep, timer and
  pthread wrappers (`FAKE_SLEEP`, `FAKE_TIMERS`, `FAKE_PTHREAD`): with Debian's packaged build
  Postgres' `lock_timeout`, `deadlock_timeout` and `statement_timeout` never fire in a clock
  cell, and a run hangs. The Next server takes the packaged build.

Install all of it before the first run: a run has no network.

## Cells

| Cell | What it sets | Value |
| --- | --- | --- |
| C3 | clock | starts 2026-12-31 23:59:50 Europe/Zurich, ticks into 2027 |
| C5 | clock | starts 2027-01-03 23:59:50 Europe/Zurich, ticks into Monday 2027-01-04 (ISO 2026-W53 → 2027-W01) |
| C1 | clock | starts 2027-03-28 01:59:50 Europe/Zurich, 02:00 jumps to 03:00 |
| C2 | clock | starts 2027-10-31 02:59:50 Europe/Zurich (summer time), the hour 02:00–03:00 comes twice |
| C4 | clock | starts 2028-02-29 12:00 Europe/Zurich |
| Z1 Z2 Z3 Z4 | time zone | UTC, Europe/Zurich, America/Los_Angeles, Pacific/Kiritimati |
| O1 | order | random, seed in `meta.env` and `RESULTS.tsv` (`P01_SEED` repeats one) |
| R1 | repetition | each test file 20 times in a row (`P01_REPEAT` changes the 20) |
| P1 | load | 4 busy processes on the 4 CPUs the suite is pinned to, at most 10 minutes |
| P2-1, P2-max | workers | 1 worker, 4 workers |

Every cell but Z1, Z3 and Z4 runs with `TZ=Europe/Zurich`; every cell but P2 with 2 workers
(pytest, vitest) and 1 worker (e2e, as the repository's Playwright config pins it). Without
arguments the e2e suite is CI's required set: `--grep @smoke --grep-invert @quarantine`;
`-- --grep-invert @quarantine` runs every spec.

A clock cell does not freeze time. `run.sh` computes one offset when the suite starts (cell
start minus real now) and hands it to every clock below, so all of them show the same time
and tick at the real pace. The suite starts 10 seconds before the edge; collection and start-up
take longer than that, so most tests run in the first minutes after the edge.

## Which clocks a cell controls

| Clock | pytest | vitest | e2e | How |
| --- | --- | --- | --- | --- |
| Test process: wall clock | yes | yes (`Date`) | no (the Playwright runner in Node) | Python: `py/sitecustomize.py` (time-machine, ticking). Vitest: `vitest/clock.setup.ts` |
| Test process: time zone | yes | yes | yes | `TZ` |
| Second Python process (xdist worker, alembic, seed, uvicorn) | yes | – | yes | inherits `PYTHONPATH` + `P01_CLOCK_OFFSET_S` |
| A child process a test starts with a cleaned environment, or a non-Python one (`bash`, `date`) | no | no | no | – |
| Database `now()`, `CURRENT_TIMESTAMP`, `clock_timestamp()` | yes | – | yes | libfaketime in the Postgres container, same offset |
| Database session time zone | no (UTC, as in production) | – | no | – |
| Next server (Node) | – | – | yes | libfaketime (`LD_PRELOAD`), same offset |
| Browser page: `Date`, timers | – | – | yes | `context.clock.install` in `playwright/playwright.matrix.config.ts` |
| Browser time zone | – | – | yes | `timezoneId` |
| Browser network stack (cookie expiry, HTTP cache) | – | – | no | real clock |
| Service worker | – | – | none exists in this app | – |
| Monotonic clocks (`time.monotonic`, `performance.now`), timers, `asyncio` | no | no | no | real pace on purpose: timeouts must still work |
| `Intl.DateTimeFormat().format()` without an argument | – | no | yes | reads the engine clock |
| A test's own frozen or fake clock | its own | its own, starting at the cell time | its own | not overridden |

## Order, repetition, load per suite

| Cell | pytest | vitest | e2e |
| --- | --- | --- | --- |
| O1 | pytest-random-order, `--random-order-bucket=global` | `--sequence.shuffle.files --sequence.shuffle.tests --sequence.seed` | Playwright has no random order: not run |
| R1 | pytest-repeat, `--count=20 --repeat-scope=module` | `--repeats=19`: each test 20 times in its file's one context; one failed repetition fails the test | `--repeat-each=20` |
| P1 | pinned with 4 busy loops | the same | the same |
| P2 | no xdist / `-n 4`, one database per worker | `--maxWorkers=1` / `4` | `--workers=1` (as every cell) / `4` – the specs share one board and the repository's config pins 1, so a failure only at 4 is by design |

## No network

`run.sh` starts the suite, the servers and the browser in a new network namespace that has
only a loopback interface, and in its own PID namespace: when the run ends, the kernel stops
every process it left behind. Before the suite starts, `inner.sh` tries a TCP connection to
1.1.1.1:443 and a DNS lookup; if either works the run stops with exit code 99. Postgres runs
with `--network none` and is reached through a unix socket. Each run's `log.txt` opens with the
`netblock:` line.
