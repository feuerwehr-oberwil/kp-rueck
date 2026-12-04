"""Which Python commands start.sh runs before the server – with a fake `uv`, no application.

On the public demo the app's boot reset is the one seed (background/demo_reset.py). The demo
seeder marks the database it runs on as disposable, so a seed in start.sh would let that reset
truncate any database, and the viewer account would make it refuse an empty one.

start.sh asks the app whether this is the demo. Only that question is answered for real here,
by this interpreter and the app's own settings.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]

MIGRATE = "run alembic upgrade head"
SEED = "run python -m app.seeds"
ACCOUNTS = "run python -m app.ensure_accounts"


def run_start(
    tmp_path: Path, *, env_file: str = "", **environment: str
) -> tuple[subprocess.CompletedProcess[str], list[str]]:
    """Run start.sh. Returns the finished process and what it ran through `uv`, one line per
    call – the question to the app's settings left out.

    The script runs in an empty directory, so the only `.env` the app can read is `env_file`.
    `QUESTION_KILLED` in the environment ends the question the way a killed process does.
    """
    commands = tmp_path / "bin"
    commands.mkdir()
    calls = tmp_path / "calls"
    uv = commands / "uv"
    uv.write_text(
        "#!/bin/bash\n"
        'if [ "$1 $2 $3" = "run python -c" ]; then\n'
        '  [ -z "${QUESTION_KILLED:-}" ] || exit 137\n'
        f'  shift 2; exec "{sys.executable}" "$@"\n'
        "fi\n"
        f'echo "$*" >> "{calls}"\n'
    )
    uv.chmod(0o755)
    home = tmp_path / "home"
    home.mkdir()
    (home / ".env").write_text(env_file)
    env = {
        "PATH": f"{commands}:{os.defpath}",
        "PYTHONPATH": str(BACKEND),
        "PHOTOS_DIR": str(tmp_path / "photos"),
        "PREMIGRATION_BACKUP": "false",
        **environment,
    }
    result = subprocess.run(  # noqa: S603 - the repository's own script with a fake uv and a synthetic environment
        ["/bin/bash", str(BACKEND / "start.sh")], cwd=home, env=env, capture_output=True, text=True, check=False
    )
    return result, calls.read_text().splitlines()


def commands_run(tmp_path: Path, *, env_file: str = "", **environment: str) -> list[str]:
    """What a start.sh that gets as far as the server ran through `uv`."""
    result, calls = run_start(tmp_path, env_file=env_file, **environment)
    assert result.returncode == 0, result.stderr
    return calls


def test_the_demo_seeds_only_in_its_boot_reset(tmp_path):
    calls = commands_run(tmp_path, DEMO_MODE="true")
    assert calls[0] == MIGRATE
    assert SEED not in calls
    assert ACCOUNTS not in calls
    assert calls[-1].startswith("run uvicorn app.main:app")


def test_every_other_deployment_seeds_and_syncs_its_accounts(tmp_path):
    calls = commands_run(tmp_path)
    assert calls[:3] == [MIGRATE, SEED, ACCOUNTS]
    assert calls[-1].startswith("run uvicorn app.main:app")


@pytest.mark.parametrize(
    "demo",
    [{"demo_mode": "true"}, {"DEMO_MODE": "YES"}, {"env_file": "DEMO_MODE=true\n"}],
    ids=["lower-case name", "another spelling of true", "from a .env file"],
)
def test_start_sh_takes_the_apps_word_for_demo_mode(tmp_path, demo):
    """Every way the app is told it is the demo: a seed here would mark the database as
    disposable just before the reset checks for that mark."""
    assert SEED not in commands_run(tmp_path, **demo)


@pytest.mark.parametrize(
    "no_answer",
    [{"DEMO_MODE": "2"}, {"DEMO_MODE": "true", "QUESTION_KILLED": "1"}],
    ids=["settings the app refuses", "the question was killed"],
)
def test_without_the_apps_answer_nothing_is_seeded_and_nothing_starts(tmp_path, no_answer):
    """A guess could take a demo for a station – and the seed marks the database as disposable."""
    result, calls = run_start(tmp_path, **no_answer)
    assert result.returncode != 0
    assert calls == [MIGRATE]
    assert "Not started" in result.stderr
