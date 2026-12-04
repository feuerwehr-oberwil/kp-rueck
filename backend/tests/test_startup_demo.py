"""Which Python commands start.sh runs before the server – with fake commands, no application.

On the public demo the app's boot reset is the one seed (background/demo_reset.py). The demo
seeder marks the database it runs on as disposable, so a seed in start.sh would let that reset
truncate any database, and the viewer account would make it refuse an empty one.
"""

import os
import subprocess
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

START = Path(__file__).resolve().parents[1] / "start.sh"

MIGRATE = "run alembic upgrade head"
SEED = "run python -m app.seeds"
ACCOUNTS = "run python -m app.ensure_accounts"


def commands_run(tmp_path: Path, **settings: str) -> list[str]:
    """Run start.sh with a `uv` that only writes down its arguments. Returns them, one per call."""
    commands = tmp_path / "bin"
    commands.mkdir()
    calls = tmp_path / "calls"
    uv = commands / "uv"
    uv.write_text(f'#!/bin/bash\necho "$*" >> "{calls}"\n')
    uv.chmod(0o755)
    env = {
        "PATH": f"{commands}:{os.defpath}",
        "PHOTOS_DIR": str(tmp_path / "photos"),
        "PREMIGRATION_BACKUP": "false",
        **settings,
    }
    result = subprocess.run(  # noqa: S603 - the repository's own script with a fake uv and a synthetic environment
        ["/bin/bash", str(START)], env=env, capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    return calls.read_text().splitlines()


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
    "spelling",
    ["true", "TRUE", "True", "1", "on", "t", "y", "yes", "false", "0", "off", "no", "n", "f", "2", "ja", "true "],
)
def test_start_sh_reads_demo_mode_as_the_app_does(tmp_path, spelling):
    """A station that start.sh takes for the demo is never seeded; a demo it takes for a station
    is seeded twice and loses the reset's guard. `Settings.demo_mode` is a plain bool, so
    pydantic decides what counts; a value it refuses stops the app, and start.sh seeds."""
    try:
        demo = TypeAdapter(bool).validate_python(spelling)
    except ValidationError:
        demo = False
    assert (SEED not in commands_run(tmp_path, DEMO_MODE=spelling)) is demo
