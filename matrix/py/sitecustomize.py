"""The cell clock of a matrix run, for every Python process that inherits its environment.

Python imports `sitecustomize` at start-up when it is on the path. matrix/run.sh puts this
folder on PYTHONPATH and sets P01_CLOCK_OFFSET_S: the difference in seconds between the cell
clock and the real clock. pytest, its xdist workers, alembic, the seed and uvicorn then all
read the same clock, and it ticks: fake = real + offset (time-machine, `tick=True`).

Faked: `datetime.now()`, `datetime.utcnow()`, `date.today()`, `time.time()`, `time.time_ns()`,
`time.localtime()`, `time.gmtime()`, `time.strftime()`. Not faked: `time.monotonic()`,
`time.perf_counter()` (timeouts and asyncio keep their real pace), and a child process that
starts with another interpreter or a cleaned environment.
"""

import os

_offset = float(os.environ.get("P01_CLOCK_OFFSET_S") or 0)
if _offset:
    import time

    import time_machine

    # The destination is a plain time stamp. For a datetime in UTC, time-machine also sets TZ=UTC
    # for this process and each child of it, and the cell's time zone is lost.
    time_machine.travel(time.time() + _offset, tick=True).start()
    # A ticking time-machine clock starts to tick at its first read, not at `.start()`. Without
    # this read the Python clock stays behind the database's and the browser's by the time the
    # process takes to its first read: 0.6 to 2 s under pytest.
    time.time()
