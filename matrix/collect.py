#!/usr/bin/env python3
"""Turn one run's junit.xml into tests.tsv, and append the run's row to RESULTS.tsv.

    collect.py <out folder> <run folder>

tests.tsv: one line per executed test – `test<TAB>outcome` (pass | fail | skip). A test's name
is `<file or module>::<name>`. In cell R1 pytest-repeat adds `[3-20]` to each name; that part
is cut, so the 20 executions of one test count as 20 lines of the same test.
RESULTS.tsv row: time, «run», suite, cell, label, tests, passed, failed, skipped, exit code,
seconds, TZ, clock start (UTC), workers, seed, repeat, commit.
"""

import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

REPEAT_SUFFIX = re.compile(r"\[(?:(.*)-)?\d+-\d+\]$")


def read_meta(run_dir: Path) -> dict[str, str]:
    meta = {}
    for line in (run_dir / "meta.env").read_text().splitlines():
        key, _, value = line.partition("=")
        meta[key] = value
    return meta


def test_rows(junit: Path, repeated: bool) -> list[tuple[str, str]]:
    rows = []
    for case in ET.parse(junit).getroot().iter("testcase"):
        name = case.get("name", "")
        if repeated:
            name = REPEAT_SUFFIX.sub(lambda m: f"[{m.group(1)}]" if m.group(1) else "", name)
        test = f"{case.get('classname', '')}::{name}".replace("\t", " ").replace("\n", " ")
        if case.find("failure") is not None or case.find("error") is not None:
            outcome = "fail"
        elif case.find("skipped") is not None:
            outcome = "skip"
        else:
            outcome = "pass"
        rows.append((test, outcome))
    return rows


def main() -> None:
    out, run_dir = Path(sys.argv[1]), Path(sys.argv[2])
    meta = read_meta(run_dir)
    junit = run_dir / "junit.xml"
    rows = test_rows(junit, meta.get("repeat", "0") not in ("", "0")) if junit.exists() else []
    (run_dir / "tests.tsv").write_text("".join(f"{test}\t{outcome}\n" for test, outcome in rows))
    count = {outcome: sum(1 for _, o in rows if o == outcome) for outcome in ("pass", "fail", "skip")}
    fields = [
        datetime.now().astimezone().isoformat(timespec="seconds"),
        "run",
        meta.get("suite", ""),
        meta.get("cell", ""),
        meta.get("label", ""),
        str(len(rows)),
        str(count["pass"]),
        str(count["fail"]),
        str(count["skip"]),
        meta.get("rc", ""),
        meta.get("seconds", ""),
        meta.get("tz", ""),
        meta.get("clock_start_utc", ""),
        meta.get("workers", ""),
        meta.get("seed", ""),
        meta.get("repeat", ""),
        meta.get("commit", ""),
    ]
    with (out / "RESULTS.tsv").open("a") as results:
        results.write("\t".join(fields) + "\n")
    print(f"collect: {len(rows)} tests – {count['pass']} passed, {count['fail']} failed, {count['skip']} skipped")
    for test, outcome in rows:
        if outcome == "fail":
            print(f"  FAIL {test}")


if __name__ == "__main__":
    main()
