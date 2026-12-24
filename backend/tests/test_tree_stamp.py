"""scripts/tree-stamp.sh in a scratch repository: when it runs a gate and when it skips it.

The gate of a test appends one line to a log outside the repository, so the number of lines
is the number of real runs.
"""

import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/tree-stamp.sh"
GIT = shutil.which("git")
pytestmark = pytest.mark.skipif(
    not SCRIPT.exists() or GIT is None, reason="repo root or git not available (running from the image)"
)

COUNT = 'echo ran >> "$LOG"'


class Scratch:
    """A scratch repository with one commit, and a gate that counts its runs."""

    def __init__(self, tmp_path: Path) -> None:
        self.path = tmp_path / "repo"
        self.log = tmp_path / "runs.log"
        # No hook, identity or ignore rule of this machine, not the repository of a git hook that
        # started the test run, and not the TREE_STAMP of its shell.
        inherited = {
            key: value for key, value in os.environ.items() if not key.startswith("GIT_") and key != "TREE_STAMP"
        }
        self.env = inherited | {
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_SYSTEM": os.devnull,
            "GIT_AUTHOR_NAME": "Test",
            "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "Test",
            "GIT_COMMITTER_EMAIL": "test@example.invalid",
            "LOG": str(self.log),
        }
        self.path.mkdir()
        self.git("init", "--quiet", "--initial-branch=main")
        (self.path / ".gitignore").write_text("generated/\nnode_modules/\n")
        (self.path / ".gitattributes").write_text("* text=auto eol=lf\n")  # as in this repository
        (self.path / "a.txt").write_text("a\n")
        self.commit("init")

    def run(self, *argv: str, **env: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(  # noqa: S603 — the repository script, git and sh in a disposable repository
            argv, cwd=self.path, env=self.env | env, capture_output=True, text=True, timeout=60, check=False
        )

    def git(self, *args: str) -> str:
        result = self.run(str(GIT), *args)
        assert result.returncode == 0, result.stderr
        return result.stdout.strip()

    def commit(self, message: str) -> None:
        self.git("add", "--all")
        self.git("commit", "--quiet", "--message", message)

    def gate(self, *ignored_paths: str, command: str = COUNT, **env: str) -> subprocess.CompletedProcess[str]:
        return self.run("/bin/bash", str(SCRIPT), "gate", *ignored_paths, "--", "sh", "-c", command, **env)

    @property
    def runs(self) -> int:
        return len(self.log.read_text().splitlines()) if self.log.exists() else 0


@pytest.fixture
def repo(tmp_path: Path) -> Scratch:
    return Scratch(tmp_path)


def test_a_green_run_is_skipped_on_the_same_tree(repo: Scratch) -> None:
    assert repo.gate().returncode == 0
    again = repo.gate()

    assert again.returncode == 0
    assert "gate passed on this tree at" in again.stdout
    assert "skipped" in again.stdout
    assert repo.runs == 1


def test_a_commit_and_a_new_branch_name_keep_the_stamp(repo: Scratch) -> None:
    (repo.path / "a.txt").write_text("b\n")
    (repo.path / "new.txt").write_text("new\n")
    repo.gate()

    repo.git("add", "a.txt")
    repo.gate()
    repo.commit("the edit")
    repo.gate()
    repo.git("switch", "--quiet", "--create", "other-name")
    repo.gate()

    assert repo.runs == 1


def edit(repo: Scratch) -> None:
    # same size, right after the commit: nothing but the content tells the two apart
    (repo.path / "a.txt").write_text("b\n")


def new_file(repo: Scratch) -> None:
    (repo.path / "new.txt").write_text("new\n")


def deleted_file(repo: Scratch) -> None:
    (repo.path / "a.txt").unlink()


def executable_bit(repo: Scratch) -> None:
    (repo.path / "a.txt").chmod(0o755)


def line_endings(repo: Scratch) -> None:
    # git would commit the same content (.gitattributes), but a gate reads the bytes of the file
    (repo.path / "a.txt").write_bytes(b"a\r\n")


def rebase(repo: Scratch) -> None:
    repo.git("switch", "--quiet", "--create", "base", "HEAD~1")
    (repo.path / "from-base.txt").write_text("base\n")
    repo.commit("the base moved")
    repo.git("switch", "--quiet", "main")
    repo.git("rebase", "--quiet", "base")


@pytest.mark.parametrize("change", [edit, new_file, deleted_file, executable_bit, line_endings, rebase])
def test_a_changed_tree_runs_the_gate_again(repo: Scratch, change) -> None:
    (repo.path / "b.txt").write_text("b\n")
    repo.commit("second commit")
    repo.gate()

    change(repo)
    repo.gate()

    assert repo.runs == 2


def test_a_changed_command_runs_the_gate_again(repo: Scratch) -> None:
    repo.gate()
    repo.gate(command=f"{COUNT}; true")

    assert repo.runs == 2


def test_a_failed_gate_leaves_no_stamp_and_returns_its_exit_code(repo: Scratch) -> None:
    fail = f"{COUNT}; exit 3"

    assert repo.gate(command=fail).returncode == 3
    assert repo.gate(command=fail).returncode == 3
    assert repo.runs == 2


def test_off_runs_the_gate_always(repo: Scratch) -> None:
    repo.gate()
    repo.gate(TREE_STAMP="off")

    assert repo.runs == 2


def test_a_failed_run_with_off_takes_the_stamp_of_the_tree_away(repo: Scratch) -> None:
    # node_modules is not in the key, so this gate can fail on a tree that has a stamp
    packages_work = f"{COUNT}; test ! -e node_modules/broken"
    repo.gate(command=packages_work)
    (repo.path / "node_modules").mkdir()
    (repo.path / "node_modules/broken").write_text("")

    assert repo.gate(command=packages_work).returncode == 0
    assert repo.gate(command=packages_work, TREE_STAMP="off").returncode == 1
    assert repo.gate(command=packages_work).returncode == 1
    assert repo.runs == 3


def test_a_failed_run_takes_away_the_stamp_of_a_run_at_the_same_time(repo: Scratch) -> None:
    # The environment is not in the key, so two runs on one tree can end differently.
    command = f'{COUNT}; eval "$RESULT"'
    argv = ["/bin/bash", str(SCRIPT), "gate", "--", "sh", "-c", command]
    # The red run stays in its gate until its stdin closes, at the end of the `with`.
    wait_then_fail = repo.env | {"RESULT": "read _; exit 1"}
    with subprocess.Popen(argv, cwd=repo.path, env=wait_then_fail, stdin=subprocess.PIPE) as red:  # noqa: S603 — the repository script and sh in a disposable repository
        while repo.runs < 1 and red.poll() is None:
            time.sleep(0.05)
        assert repo.gate(command=command, RESULT="true").returncode == 0
    assert red.returncode == 1

    repo.gate(command=command, RESULT="true")
    assert repo.runs == 3


def test_an_ignored_file_is_in_the_key_only_when_the_call_names_its_path(repo: Scratch) -> None:
    repo.gate("generated")
    repo.gate("generated")
    assert repo.runs == 1

    # git ignores both folders; the call names one of them
    (repo.path / "node_modules").mkdir()
    (repo.path / "node_modules/package.js").write_text("installed\n")
    repo.gate("generated")
    assert repo.runs == 1

    (repo.path / "generated").mkdir()
    (repo.path / "generated/routes.d.ts").write_text("type Routes = '/'\n")
    repo.gate("generated")
    assert repo.runs == 2

    (repo.path / "generated/routes.d.ts").write_text("type Routes = '/' | '/new'\n")
    repo.gate("generated")
    assert repo.runs == 3

    # A symlink in a named path: git would hash the link, the gate reads the file behind it.
    # So there is no key, and no run is skipped.
    (repo.path / "generated/linked.d.ts").symlink_to("../node_modules/package.js")
    repo.gate("generated")
    repo.gate("generated")
    assert repo.runs == 5


def test_no_stamp_when_the_tree_changes_during_the_run(repo: Scratch) -> None:
    edits_the_tree = f"{COUNT}; echo more >> a.txt"

    first = repo.gate(command=edits_the_tree)
    repo.git("checkout", "--", "a.txt")
    repo.gate(command=edits_the_tree)

    assert first.returncode == 0
    assert "no stamp" in first.stderr
    assert repo.runs == 2


def test_no_stamp_when_the_run_ends_without_a_key(repo: Scratch) -> None:
    # The gate leaves a symlink in the named path: at the end of the run the tree has no key.
    leaves_a_link = f"{COUNT}; mkdir generated; ln -s ../a.txt generated/link"

    repo.gate("generated", command=leaves_a_link)
    shutil.rmtree(repo.path / "generated")
    repo.gate("generated", command=leaves_a_link)

    assert repo.runs == 2


def test_a_stamp_is_good_for_7_days(repo: Scratch) -> None:
    repo.gate()
    (stamp,) = (repo.path / repo.git("rev-parse", "--git-path", "tree-stamps")).iterdir()
    day = 24 * 3600
    # Aged from the stamp's own time, not from this process's clock: the script wrote the stamp and
    # `find` reads its age on the system clock, which a clock cell of the matrix does not move.
    written = stamp.stat().st_mtime

    os.utime(stamp, (written - 6 * day, written - 6 * day))
    repo.gate()
    assert repo.runs == 1

    os.utime(stamp, (written - 8 * day, written - 8 * day))
    repo.gate()
    assert repo.runs == 2


def test_outside_a_checkout_the_command_runs(repo: Scratch, tmp_path: Path) -> None:
    outside = tmp_path / "no-repository"
    outside.mkdir()
    for _ in range(2):
        result = subprocess.run(  # noqa: S603 — the repository script and sh in a disposable folder
            ["/bin/bash", str(SCRIPT), "gate", "--", "sh", "-c", COUNT],
            cwd=outside,
            env=repo.env | {"GIT_CEILING_DIRECTORIES": str(tmp_path)},
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        assert result.returncode == 0, result.stderr

    assert repo.runs == 2


def test_the_push_hook_takes_a_stamp_only_when_nothing_is_uncommitted(repo: Scratch, tmp_path: Path) -> None:
    for file in ("scripts/tree-stamp.sh", ".githooks/pre-push"):
        (repo.path / file).parent.mkdir()
        shutil.copy(ROOT / file, repo.path / file)
    repo.commit("the hook and the script")
    repo.git("config", "core.hooksPath", ".githooks")
    repo.git("init", "--quiet", "--bare", str(tmp_path / "remote.git"))
    repo.git("remote", "add", "origin", str(tmp_path / "remote.git"))
    # `just ci-static` without just: the stamp script around a gate that counts its runs
    just = tmp_path / "bin/just"
    just.parent.mkdir()
    just.write_text(f"#!/bin/sh\nexec bash scripts/tree-stamp.sh ci-static -- sh -c '{COUNT}'\n")
    just.chmod(0o700)
    repo.env["PATH"] = f"{just.parent}:{repo.env['PATH']}"

    repo.git("push", "--quiet", "origin", "HEAD:refs/heads/first")
    assert repo.runs == 1
    repo.git("push", "--quiet", "origin", "HEAD:refs/heads/second")
    assert repo.runs == 1

    # The working tree with one more file passes and gets its stamp. The push sends the commit,
    # which is another tree: the hook runs the gate.
    (repo.path / "not-committed.txt").write_text("new\n")
    repo.run("just")
    repo.run("just")
    assert repo.runs == 2
    repo.git("push", "--quiet", "origin", "HEAD:refs/heads/third")
    assert repo.runs == 3

    # The same with an edit that `git status` does not show: the file is marked assume-unchanged.
    (repo.path / "not-committed.txt").unlink()
    repo.git("update-index", "--assume-unchanged", "a.txt")
    (repo.path / "a.txt").write_text("an edit\n")
    assert repo.git("status", "--porcelain") == ""
    repo.run("just")
    repo.run("just")
    assert repo.runs == 4
    repo.git("push", "--quiet", "origin", "HEAD:refs/heads/fourth")
    assert repo.runs == 5


def test_check_names_each_ignored_path_that_tsc_reads() -> None:
    # tsc reads generated types that git ignores, and the same tree can pass with one state of
    # them and fail with another. The stamp of `check` holds only if each of them is in its key.
    include = json.loads((ROOT / "frontend/tsconfig.json").read_text())["include"]
    paths = [f"frontend/{entry.split('/**')[0]}" for entry in include if not entry.startswith("**")]
    ignored = [
        path
        for path in paths
        if subprocess.run([str(GIT), "check-ignore", "--quiet", path], cwd=ROOT, check=False).returncode == 0  # noqa: S603 — git and paths from the repository's own tsconfig
    ]
    call = next(line for line in (ROOT / "justfile").read_text().splitlines() if "tree-stamp.sh check " in line)

    assert ignored
    assert set(ignored) <= set(call.split(" -- ")[0].split())
