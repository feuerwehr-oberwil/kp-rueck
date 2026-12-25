"""deploy.sh against a station in a temp folder: `ssh`, `systemctl`, `journalctl`, `sudo` and `uv` are
stand-ins, the files, the folder swap and the way back are real.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).parent
ANSWERED = "printer enabled in settings"
START = "kp-print-agent: 2 backend(s)\n[front] front: kp-front @ url\n[rueck] rueck: kp-rueck @ url\n"
DOWN = "[front] WARN: down — retrying in 60s"
NO_JOBS = "WARN: pending jobs → HTTP 503"  # of KP Rück: the agent names no connection here
AGENT = """def load_backends(path): pass
if __name__ == "__main__":
    print({says!r})
    {does}
"""

STAND_INS = {
    "ssh": 'shift; cd "$HOME"; exec bash -c "$*"',
    "sudo": 'shift; exec "$@"',
    # One log per start, and the time before each line as `-o short-unix` writes it.
    "journalctl": """log="$STATE/log-${!#}"; log="${log/_SYSTEMD_INVOCATION_ID=/}"
case "$*" in *short-unix*) sed "s/^/$(stat -c %Y "$log").5 pi python[1]: /" "$log" ;; *) cat "$log" ;; esac""",
    "uv": f'[ "$1" = sync ] && mkdir -p .venv/bin && ln -s {sys.executable} .venv/bin/python',
    # `restart` runs the agent once: it «runs on» when it ended well.
    "systemctl": """
case "$*" in
  *ExecStart*) echo "$HOME/print-agent/.venv/bin/python agent.py" ;;
  *InvocationID*) cat "$STATE/start-${!#}" ;;
  restart*) id="$(date +%s%N)"; echo "$id" >"$STATE/start-$2"; cd "$HOME/print-agent"
    .venv/bin/python agent.py >"$STATE/log-$id" 2>&1; echo $? >"$STATE/ended-$2" ;;
  is-active*) [ "$(cat "$STATE/ended-${!#}")" = 0 ] && echo active || { echo failed; exit 3; } ;;
esac""",
}


class Station:
    """A checkout at its own origin/main, and a home folder with the old agent."""

    def __init__(self, tmp: Path) -> None:
        self.home, self.state, self.repo = tmp / "home", tmp / "state", tmp / "repo"
        self.old = self.home / "print-agent"
        self.source = self.repo / "tools/print-agent"
        for folder in (tmp / "bin", self.state, self.old / ".venv/bin", self.source / "escpos", self.source / "PIL"):
            folder.mkdir(parents=True)
        for name, body in STAND_INS.items():
            (tmp / "bin" / name).write_text(f"#!/bin/bash\n{body}\n")
            (tmp / "bin" / name).chmod(0o755)
        (self.old / ".venv/bin/python").symlink_to(sys.executable)
        (self.old / "agent.py").write_text("# old\n" + AGENT.format(says=START + ANSWERED, does="pass"))
        (self.state / "log-1").write_text(START + ANSWERED)
        for service in ("kp-print-agent", "relay"):
            (self.state / f"start-{service}").write_text("1")
            (self.state / f"ended-{service}").write_text("0")
        shutil.copy(HERE / "deploy.sh", self.source)
        for empty in ("formatters.py", "qrcode.py", "escpos/printer.py", "PIL/Image.py"):
            (self.source / empty).touch()
        self.env = {
            **os.environ,
            "HOME": str(self.home),
            "STATE": str(self.state),
            "PATH": f"{tmp / 'bin'}:{os.environ['PATH']}",
            "AGENT_WAIT": "1",
            "AGENT_SETTLE": "0",
            "AGENT_KEEP": "relay",
            "AGENT_CONFIG": "/dev/null",
        }
        self.git("init", "-q", "-b", "main")
        self.git("remote", "add", "origin", str(self.repo))

    def git(self, *args: str) -> None:
        subprocess.run(
            ["git", "-c", "user.name=t", "-c", "user.email=t@example.org", *args],
            cwd=self.repo,
            env=self.env,
            check=True,
        )

    def deploy(self, says: str, *args: str, does: str = "pass") -> subprocess.CompletedProcess[str]:
        """`says` and `does` are what the new version logs and does after its start."""
        (self.source / "agent.py").write_text("# new\n" + AGENT.format(says=START + says, does=does))
        self.git("add", "-A")
        self.git("commit", "-qm", "new")
        return subprocess.run(
            [str(self.source / "deploy.sh"), "u@pi", *args],
            env=self.env,
            check=False,
            capture_output=True,
            text=True,
            timeout=60,
        )

    def runs(self) -> str:
        return (self.old / "agent.py").read_text().splitlines()[0]


@pytest.fixture
def station(tmp_path: Path) -> Station:
    return Station(tmp_path)


def test_the_new_version_takes_over_and_the_old_one_stays_as_a_backup(station: Station) -> None:
    run = station.deploy(ANSWERED, "--no-einsatz")
    assert (run.returncode, station.runs()) == (0, "# new"), run.stderr
    [backup] = station.home.glob("print-agent.bak-*/agent.py")
    assert backup.read_text().startswith("# old")


@pytest.mark.parametrize(
    ("says", "does"),
    [
        (ANSWERED, "raise RuntimeError"),
        ("", "pass"),
        ("WARN: printer config → HTTP 503\nprinting is switched off in the settings", "pass"),
        (f"{ANSWERED}\n[front] FATAL: refused", "pass"),
        (f"{ANSWERED}\n{DOWN}", "pass"),
        (f"{ANSWERED}\n{NO_JOBS}", "pass"),
    ],
    ids=["crash", "no answer", "answer with an error", "refused", "a connection is down", "no jobs"],
)
def test_a_new_version_that_does_not_work_goes_back_by_itself(station: Station, says: str, does: str) -> None:
    run = station.deploy(says, "--no-einsatz", does=does)
    assert (run.returncode, station.runs()) == (1, "# old")
    assert "The old version runs again as before" in run.stderr


@pytest.mark.parametrize(("error", "name"), [(DOWN, "front"), (NO_JOBS, "rueck")])
def test_a_connection_that_was_down_before_is_no_reason_to_go_back(station: Station, error: str, name: str) -> None:
    (station.state / "log-1").write_text(f"{START}{ANSWERED}\n{error}")
    run = station.deploy(f"{ANSWERED}\n{error}", "--no-einsatz")
    assert (run.returncode, station.runs()) == (0, "# new"), run.stderr
    assert f"Did not work before the update either: {name}" in run.stdout


def test_settings_that_failed_once_before_hide_no_new_error(station: Station) -> None:
    (station.state / "log-1").write_text(f"{START}{ANSWERED}\nWARN: printer config → HTTP 503")
    run = station.deploy(f"{ANSWERED}\n{NO_JOBS}", "--no-einsatz")
    assert (run.returncode, station.runs()) == (1, "# old")


def test_folders_that_cannot_be_renamed_back_are_said(station: Station, tmp_path: Path) -> None:
    mv = tmp_path / "bin/mv"  # only the first one works
    mv.write_text(f'#!/bin/bash\nmkdir "$STATE/moved" && exec {shutil.which("mv")} "$@"\n')
    mv.chmod(0o755)
    run = station.deploy(ANSWERED, "--no-einsatz")
    assert run.returncode == 1
    assert "LOOK AT ONCE: the old version still runs, but it cannot start again" in run.stderr


def test_nothing_starts_without_the_word_that_no_einsatz_is_open(station: Station) -> None:
    run = station.deploy(ANSWERED)
    assert (run.returncode, station.runs()) == (1, "# old")
    assert (station.state / "start-kp-print-agent").read_text() == "1"
    assert list(station.home.iterdir()) == [station.old]


@pytest.mark.parametrize("installs", [True, False])
def test_a_service_that_must_run_on_and_did_not_is_said(station: Station, installs: bool) -> None:
    stops = f"open({str(station.state / 'ended-relay')!r}, 'w').write('1')"
    if not installs:
        (station.source / "formatters.py").write_text(f"{stops}\nraise SystemExit(1)")
    run = station.deploy(ANSWERED, "--no-einsatz", does=stops)
    assert (run.returncode, station.runs()) == (1, "# new" if installs else "# old")
    assert "LOOK AT ONCE: a service" in run.stderr
