#!/usr/bin/env python3
"""The check of the matrix: the pass rate per test and cell, over every run under <out>/runs.

    aggregate.py <out folder> [--append]

Writes <out>/per-test.tsv – `suite, cell, test, runs, passes` for every test and cell (skipped
executions do not count) – and prints the candidates: each test below 100 % in a cell. With
--append the candidate rows also go to RESULTS.tsv (time, «test», suite, cell, test, runs,
passes). A run that ended without a junit.xml (killed, timed out) is listed as incomplete.
"""

import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path


def main() -> None:
    out = Path(sys.argv[1])
    append = "--append" in sys.argv[2:]
    runs: dict[tuple[str, str, str], int] = defaultdict(int)
    passes: dict[tuple[str, str, str], int] = defaultdict(int)
    incomplete = []
    for run_dir in sorted(p for p in (out / "runs").glob("*/*/*") if p.is_dir()):
        suite, cell = run_dir.parts[-3], run_dir.parts[-2]
        tests = run_dir / "tests.tsv"
        if not tests.exists() or tests.stat().st_size == 0:
            incomplete.append(str(run_dir.relative_to(out)))
            continue
        for line in tests.read_text().splitlines():
            test, _, outcome = line.rpartition("\t")
            if outcome == "skip":
                continue
            runs[(suite, cell, test)] += 1
            passes[(suite, cell, test)] += outcome == "pass"

    with (out / "per-test.tsv").open("w") as table:
        table.write("suite\tcell\ttest\truns\tpasses\n")
        for key in sorted(runs):
            table.write("\t".join(key) + f"\t{runs[key]}\t{passes[key]}\n")

    candidates = sorted(key for key in runs if passes[key] < runs[key])
    now = datetime.now().astimezone().isoformat(timespec="seconds")
    print(f"{len(runs)} test×cell pairs, {len(candidates)} below 100 %, {len(incomplete)} incomplete runs")
    for run in incomplete:
        print(f"  INCOMPLETE {run}")
    for key in candidates:
        print(f"  {key[0]}\t{key[1]}\t{passes[key]}/{runs[key]}\t{key[2]}")
    if append:
        with (out / "RESULTS.tsv").open("a") as results:
            for key in candidates:
                results.write(f"{now}\ttest\t{key[0]}\t{key[1]}\t{key[2]}\t{runs[key]}\t{passes[key]}\n")


if __name__ == "__main__":
    main()
