""".githooks/pre-commit and `just hooks` against a made-up global git config: which hook gets
the commit, and when the recipe stops.

The user's real config is neither read nor changed.
"""

import functools
import os
import shutil
import subprocess
import textwrap
from pathlib import Path

import pytest

from tests.test_dev_recipes import recipe_body

ROOT = Path(__file__).resolve().parents[2]
HOOK = ROOT / ".githooks/pre-commit"
pytestmark = pytest.mark.skipif(
    not HOOK.exists() or shutil.which("git") is None, reason="repo root or git not available (running from the image)"
)


def git_env(tmp_path: Path, hooks_path: str | None) -> dict[str, str]:
    """The environment with a made-up global git config. `hooks_path` is its `core.hooksPath`
    (None: not set)."""
    config = tmp_path / "gitconfig"
    config.write_text("" if hooks_path is None else f"[core]\n\thooksPath = {hooks_path}\n")
    return {key: value for key, value in os.environ.items() if not key.startswith("GIT_")} | {
        "GIT_CONFIG_GLOBAL": str(config),
        "GIT_CONFIG_NOSYSTEM": "1",
    }


def pre_commit(tmp_path: Path, hooks_path: str | None, *args: str) -> int:
    """Run the hook from the top of the working tree, as git does. A hook that started itself
    would never end: the timeout fails the test."""
    return subprocess.run(  # noqa: S603 — the repository hook with a synthetic git config
        [str(HOOK), *args], cwd=ROOT, env=git_env(tmp_path, hooks_path), timeout=10, check=False
    ).returncode


def global_hooks(tmp_path: Path, code: int) -> Path:
    """A hook folder for all repositories whose `pre-commit` records its arguments and exits with `code`."""
    folder = tmp_path / "hooks"
    folder.mkdir()
    hook = folder / "pre-commit"
    hook.write_text(f'#!/bin/sh\nprintf \'%s\\n\' "$@" > "{folder}/args"\nexit {code}\n')
    hook.chmod(0o755)
    return folder


def in_repo(repo: Path, env: dict[str, str], *command: str) -> subprocess.CompletedProcess[str]:
    """Run git, or the text of a recipe, in a disposable repository."""
    return subprocess.run(  # noqa: S603 — git and the recipe's own text in a disposable repository
        command, cwd=repo, env=env, capture_output=True, text=True, timeout=30, check=False
    )


def test_runs_the_users_pre_commit_with_the_same_arguments_and_returns_its_exit_code(tmp_path: Path) -> None:
    folder = global_hooks(tmp_path, 7)

    assert pre_commit(tmp_path, str(folder), "one", "two words") == 7
    assert (folder / "args").read_text() == "one\ntwo words\n"


def test_passes_the_commit_without_a_global_hook_folder_or_without_a_pre_commit_in_it(tmp_path: Path) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()

    assert pre_commit(tmp_path, None) == 0
    assert pre_commit(tmp_path, str(empty)) == 0


def test_does_not_start_itself_when_the_global_hook_folder_is_githooks(tmp_path: Path) -> None:
    assert pre_commit(tmp_path, ".githooks") == 0


def test_just_hooks_stops_while_a_worktree_has_no_pre_commit_that_passes_a_commit_on(tmp_path: Path) -> None:
    # One core.hooksPath serves every worktree of a clone, and each runs the hooks of its own
    # branch. In a worktree from before .githooks/pre-commit, a commit would skip the user's hook.
    env = git_env(tmp_path, str(global_hooks(tmp_path, 0)))
    repo, older = tmp_path / "repo", tmp_path / "older"
    repo.mkdir()
    run = functools.partial(in_repo, repo, env)
    identity = ("-c", "user.name=Test", "-c", "user.email=test@example.invalid")
    for command in (
        ("git", "init", "--quiet"),
        ("git", *identity, "commit", "--quiet", "--allow-empty", "-m", "first"),
        ("git", "worktree", "add", "--quiet", "--detach", str(older)),
    ):
        assert run(*command).returncode == 0
    shutil.copytree(ROOT / ".githooks", repo / ".githooks")
    recipe = textwrap.dedent(recipe_body("hooks"))

    stopped = run("bash", "-c", recipe)
    assert stopped.returncode == 1
    assert str(older) in stopped.stderr
    assert run("git", "config", "--local", "core.hooksPath").stdout == ""

    shutil.copytree(ROOT / ".githooks", older / ".githooks")
    assert run("bash", "-c", recipe).returncode == 0
    assert run("git", "config", "--local", "core.hooksPath").stdout == ".githooks\n"


def test_just_hooks_keeps_the_hook_path_of_a_clone_that_only_the_users_config_trusts(tmp_path: Path) -> None:
    # The folder has another owner (a container mount, a shared checkout), and git trusts the
    # clone only through `safe.directory` of the user's config. Without that config git shows
    # no value of the clone, and the recipe would replace the one it has.
    repo = tmp_path / "repo"
    repo.mkdir()
    env = git_env(tmp_path, None) | {"GIT_TEST_ASSUME_DIFFERENT_OWNER": "1"}
    (tmp_path / "gitconfig").write_text(f"[safe]\n\tdirectory = {repo.resolve()}\n")
    run = functools.partial(in_repo, repo, env)
    assert run("git", "init", "--quiet").returncode == 0
    assert run("git", "config", "core.hooksPath", "own-hooks").returncode == 0

    stopped = run("bash", "-c", textwrap.dedent(recipe_body("hooks")))

    assert stopped.returncode == 1
    assert "own-hooks" in stopped.stderr
    assert run("git", "config", "--local", "core.hooksPath").stdout == "own-hooks\n"
