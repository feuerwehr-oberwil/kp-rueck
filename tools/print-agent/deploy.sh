#!/usr/bin/env bash
# Updates the print agent on the station's machine to origin/main, and goes back to the old
# version by itself when the new one does not run.
#
#   tools/print-agent/deploy.sh <user>@<host> --no-einsatz
#
# `--no-einsatz` is your word that no real Einsatz is open: the restart takes some seconds, and
# a job that prints right then can print twice. Without it the script stops.
#
# For an install as a folder with its own .venv (Python 3.11 or later) that a systemd unit
# starts. Needs uv there, and sudo without a password. Settings, all optional:
#
#   AGENT_DIR     the folder (default: print-agent, in the home folder)
#   AGENT_UNIT    its systemd unit (default: kp-print-agent)
#   AGENT_CONFIG  its configuration (default: /etc/kp-print-agent.json)
#   AGENT_WHEELS  a folder with ready packages, for a 32-bit Pi: see wheels-armv7.sh
#   AGENT_KEEP    units of other services on that machine that must run on untouched, "a b"
#
#   1. refuses a checkout that is not clean and at origin/main
#   2. builds the new version in <folder>.new-<date>: the files from git, the packages from
#      uv.lock. It compiles nothing there. The old one still runs and nothing of it changed, so a
#      failure up to here has no effect.
#   3. checks that the new version loads and takes the station's configuration
#   4. renames the old folder to <folder>.bak-<date>, the new one to <folder>, and restarts
#   5. checks that the service stays up and that no connection (KP Rück, KP Front, …) is worse than
#      before. If not: the old folder comes back, the service restarts, and this script exits with 1
#
# It does not change the unit or the configuration. Of both it prints only the names of the
# connections: a log line of the agent can hold an address or more, so it stays on the machine.
set -euo pipefail

target="${1:?usage: deploy.sh <user>@<host> --no-einsatz}"
dir="${AGENT_DIR:-print-agent}"
unit="${AGENT_UNIT:-kp-print-agent}"
config="${AGENT_CONFIG:-/etc/kp-print-agent.json}"
wheels="${AGENT_WHEELS:+$(realpath "$AGENT_WHEELS")}"

refuse() {
  echo "REFUSED: $1" >&2
  exit 1
}

[ "${2:-}" = --no-einsatz ] || refuse "look first that no real Einsatz is open. Then add --no-einsatz."
[[ "$target" != -* ]] || refuse "$target is no <user>@<host>."
# A pattern such as «*» would reach other services too.
[[ "$unit" =~ ^[A-Za-z0-9@._-]+$ && " ${AGENT_KEEP:-} " != *" $unit "* ]] || refuse "$unit is not the name of one service."

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[ -z "$(git status --porcelain --untracked-files=no)" ] || refuse "this checkout has uncommitted changes."
git fetch --quiet origin "+refs/heads/main:refs/remotes/origin/main" || refuse "cannot fetch origin/main."
[ "$(git rev-parse HEAD)" = "$(git rev-parse refs/remotes/origin/main)" ] ||
  refuse "this checkout is not at origin/main: git switch main && git pull --ff-only"
[ -z "$wheels" ] || sha256sum <tools/print-agent/uv.lock | cmp -s - "$wheels/uv.lock.sha256" ||
  refuse "the packages in $wheels are not those of uv.lock. Build them again: tools/print-agent/wheels-armv7.sh"

echo "Print agent $(git rev-parse --short HEAD) → ${target}:${dir}"

# From git, not from the folder: a local .venv, a cache or an ignored file never travels along.
stamp="$(date +%Y%m%d-%H%M%S)"
new="$(printf '%q' "${dir}.new-${stamp}")"
# shellcheck disable=SC2029 # the name is meant to be filled in here
git archive HEAD:tools/print-agent | ssh "$target" "mkdir ${new} && tar -xf - -C ${new}"
# shellcheck disable=SC2029
[ -z "$wheels" ] || tar -C "$wheels" -cf - . | ssh "$target" "mkdir ${new}/wheels && tar -xf - -C ${new}/wheels"

# One function, so that bash has read all of it before it starts: a connection that breaks in the
# middle must not stop the way back.
# shellcheck disable=SC2029
ssh "$target" "bash -s -- $(printf '%q ' "$dir" "$unit" "$config" "$stamp" "${AGENT_KEEP:-}")" <<'REMOTE'
update() {
  trap '' HUP PIPE
  local dir=$1 unit=$2 config=$3 stamp=$4 keep=$5
  local new="$dir.new-$stamp" bak="$dir.bak-$stamp" failed="$dir.failed-$stamp"
  local uv python run before worse other kept=""

  stop() {
    echo "FAIL: $1" >&2
    echo "Nothing was changed: what ran before still runs. You can delete the copy in ~/$new." >&2
    finish 1
  }

  started() { systemctl show -p InvocationID --value "$1"; } # new with each start
  log() { sudo -n journalctl --no-pager -a -o "${1:-cat}" "_SYSTEMD_INVOCATION_ID=$run"; }
  has() { log | grep -a "$1" >/dev/null; } # reads to the end: with -q the log would break off

  # The names of the connections that do not work: refused, or with an error whose next try had no
  # time yet to go well (it can hang for 60 s). Lines: «[front] WARN: … — retrying in 5s», and for
  # KP Rück also «WARN: pending jobs → HTTP 503» without a name.
  troubled() {
    log short-unix | awk -v now="$(date +%s)" '
      function name(s) { s = substr($0, RSTART + 1); sub(/\].*/, "", s); return s }
      BEGIN { rueck = "rueck" }
      match($0, /\[[^]]*\] .*: kp-rueck @ /) { rueck = name() }
      /WARN: pending jobs / { till[rueck] = $1 + 70 }
      match($0, /\[[^]]*\] FATAL: /) { till[name()] = now + 1 }
      match($0, /\[[^]]*\] WARN: /) {
        n = name()
        if (match($0, /retrying in [0-9]+/)) till[n] = $1 + substr($0, RSTART + 12, RLENGTH - 12) + 70
      }
      END { for (n in till) if (till[n] > now) print n }'
  }
  # After a start KP Rück says at once if it prints. Without that it gave no answer, and an answer
  # with an error reads as «switched off» too. (KP Front says nothing to an idle agent.)
  unanswered() {
    has 'printer enabled in settings' && return
    has 'switched off in the settings' && ! has 'WARN: printer config' && return
    log | sed -n 's/^\[\([^]]*\)\] .*: kp-rueck @ .*/\1/p'
  }

  # Restarts, and waits until no connection is worse than $before. At least 70 s: a server that
  # does not answer shows only after 60 s. (A test sets both limits lower.)
  runs() {
    local second
    worse=""
    sudo -n systemctl reset-failed "$unit" 2>/dev/null # crashes of the other version must not block it
    sudo -n systemctl restart "$unit" || return 1
    run="$(started "$unit")"
    for second in $(seq "${AGENT_WAIT:-150}"); do
      sleep 1
      systemctl is-active --quiet "$unit" && [ "$run" = "$(started "$unit")" ] || return 1
      [ "$second" -ge "${AGENT_SETTLE:-70}" ] || continue
      worse="$({ troubled; unanswered; } | sort -u | grep -vxF "$before" | paste -sd' ')"
      [ -n "$worse" ] || break
    done
    [ -z "$worse" ] && has 'backend(s)' # the agent's first line: the log can be read
  }

  # Each service of $keep with its start: the same text before and after says that it ran on.
  others() { for other in $keep; do echo "$other $(systemctl is-active "$other") $(started "$other")"; done; }
  finish() {
    if [ -n "$kept" ]; then
      if [ "$(others)" != "$kept" ]; then
        echo "LOOK AT ONCE: a service that must run on did not. This script does not restart it." >&2
        others | cut -d' ' -f1,2 >&2
        exit 1
      fi
      echo "Untouched and running: $keep"
    fi
    exit "$1"
  }

  cd || stop "no home folder."
  exec 9>"$dir.lock" && flock -n 9 || stop "another update runs."
  [ -d "$dir/.venv" ] || stop "there is no $dir with a .venv."
  sudo -n true || stop "sudo asks for a password."
  systemctl show -p ExecStart --value "$unit" | grep -F "$(cd "$dir" && pwd)/.venv/bin/python" >/dev/null ||
    stop "$unit does not start $dir/.venv/bin/python. See docs/PRINT_AGENT.md › Updating."
  systemctl is-active --quiet "$unit" || stop "$unit does not run already now."
  uv="$(command -v uv || echo "$HOME/.local/bin/uv")"
  [ -x "$uv" ] || stop "there is no uv."
  for other in $keep; do systemctl is-active --quiet "$other" || stop "$other does not run already now."; done
  kept="$(others)"

  # The Python that runs now: uv would take the newest one, and the packages fit only one version.
  python="$("$dir/.venv/bin/python" -c 'import platform; print(platform.python_version())')" ||
    stop "the .venv of the old version has no Python."
  if [ -d "$new/wheels" ]; then
    (cd "$new" && "$uv" venv --quiet --python "$python" &&
      "$uv" pip sync --quiet --no-build --no-index --find-links wheels --require-hashes wheels/requirements.txt) ||
      stop "cannot install the packages that came along."
  else
    # `--extra escpos`: without it uv leaves out the packages of the thermal printer.
    (cd "$new" && "$uv" sync --quiet --frozen --no-dev --extra escpos --no-build --python "$python") ||
      stop "uv sync did not work. For a 32-bit Pi use AGENT_WHEELS, see wheels-armv7.sh."
  fi
  (cd "$new" && .venv/bin/python -c 'import agent, escpos.printer, formatters, PIL.Image, qrcode') ||
    stop "the new version does not load."
  if [ -r "$config" ]; then
    # Its message can hold a value of the configuration, so it stays there.
    (cd "$new" && .venv/bin/python -c 'import sys, agent; agent.load_backends(sys.argv[1])' "$config" 2>/dev/null) ||
      stop "the new version does not take $config. See why there: cd $new && .venv/bin/python -c 'import agent; agent.load_backends(\"$config\")'"
  else
    echo "Note: $config is not readable for $(id -un), so it was not checked before the restart."
  fi

  run="$(started "$unit")"
  before="$(troubled)"
  [ -z "$before" ] || echo "Did not work before the update either:" $before

  mv -T "$dir" "$bak" && mv -T "$new" "$dir" || {
    [ -d "$dir" ] || mv -T "$bak" "$dir" || {
      echo "LOOK AT ONCE: the old version still runs, but it cannot start again: ~/$bak must be ~/$dir." >&2
      finish 1
    }
    stop "cannot rename the folders."
  }
  if runs; then
    echo "OK: the new version runs, and no connection is worse than before."
    echo "The old one is in ~/$bak"
    finish 0
  fi

  if [ -n "$worse" ]; then
    echo "FAIL: with the new version these connections do not work: $worse. Back to the old one." >&2
  else
    echo "FAIL: the new version does not stay up. Back to the old one." >&2
  fi
  mv -T "$dir" "$failed" && mv -T "$bak" "$dir" || {
    echo "LOOK AT ONCE: cannot bring the old folder back. ~/$bak must be ~/$dir, then restart $unit." >&2
    finish 1
  }
  if runs; then
    echo "The old version runs again as before. The new one is in ~/$failed" >&2
  elif [ -n "$worse" ]; then
    echo "The old version is back, but with it these do not work now either: $worse. Is that server up?" >&2
  else
    echo "LOOK AT ONCE: the old version is back, but it does not stay up. NOTHING PRINTS." >&2
  fi
  echo "The reason is in the log there: journalctl -u $unit" >&2
  finish 1
}
update "$@"
REMOTE
