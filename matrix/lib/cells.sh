# Cell definitions of the clock and calendar matrix. Sourced by run.sh: `cell_config <cell>`
# sets the CELL_* variables. A cell changes the environment of a suite, never a test file.
#
#   CELL_CLOCK_UTC  the instant the cell clock shows when the suite starts (empty = real clock).
#                   Each clock cell starts 10 s before its edge and then ticks across it.
#   CELL_TZ         the TZ of every test and server process, and the browser's time zone
#   CELL_ORDER      1 = random test order with a logged seed
#   CELL_REPEAT     n = each test file n times in a row (0 = once)
#   CELL_BUSY       n = n busy processes on the CPUs the suite is pinned to (0 = none)
#   CELL_WORKERS    workers of the test runner
cell_config() {
  CELL_CLOCK_UTC= CELL_TZ=Europe/Zurich CELL_ORDER=0 CELL_REPEAT=0 CELL_BUSY=0 CELL_WORKERS=2
  case "$1" in
    # 2026-12-31 23:59:50 Europe/Zurich (CET, UTC+1): the year changes after 10 s.
    C3) CELL_CLOCK_UTC='2026-12-31 22:59:50' ;;
    # 2027-01-03 23:59:50 Europe/Zurich: Sunday of ISO week 2026-W53; Monday 2027-01-04 starts 2027-W01.
    C5) CELL_CLOCK_UTC='2027-01-03 22:59:50' ;;
    # 2027-03-28 01:59:50 Europe/Zurich (CET): 02:00 jumps to 03:00 (CEST).
    C1) CELL_CLOCK_UTC='2027-03-28 00:59:50' ;;
    # 2027-10-31 02:59:50 Europe/Zurich in summer time (CEST, UTC+2): 03:00 falls back to 02:00,
    # the hour from 02:00 to 03:00 comes a second time.
    C2) CELL_CLOCK_UTC='2027-10-31 00:59:50' ;;
    # 2028-02-29 12:00 Europe/Zurich: a leap day (no edge to cross).
    C4) CELL_CLOCK_UTC='2028-02-29 11:00:00' ;;
    Z1) CELL_TZ=UTC ;;
    Z2) CELL_TZ=Europe/Zurich ;;
    Z3) CELL_TZ=America/Los_Angeles ;;
    Z4) CELL_TZ=Pacific/Kiritimati ;;
    O1) CELL_ORDER=1 ;;
    R1) CELL_REPEAT=20 ;;
    P1) CELL_BUSY=4 ;;
    P2-1) CELL_WORKERS=1 ;;
    P2-max) CELL_WORKERS=4 ;;
    *) echo "unknown cell: $1 (C1 C2 C3 C4 C5 Z1 Z2 Z3 Z4 O1 R1 P1 P2-1 P2-max)" >&2; return 2 ;;
  esac
}
