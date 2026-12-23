#!/usr/bin/env bash
# Skip a deterministic gate when it passed already on exactly this working tree.
#
#   tree-stamp.sh <name> [<ignored path>...] -- <command> [args...]
#   justfile:  check:
#                  bash scripts/tree-stamp.sh check frontend/.next/types -- just _check
#
# A green run leaves a stamp. The next run with the same key prints one line and returns 0.
# The key holds the name, the command and each file that git tracks or would track: its mode,
# its bytes and its path. An edit, a new file, a deleted file, a rebase or a changed lockfile
# changes the key. A commit, a push or another branch name does not. A symlink that git tracks
# is in the key as a link, not as the file behind it.
#
# A file that git ignores is NOT in the key: installed packages (node_modules, .venv), caches,
# build output. A changed lockfile changes the key; the install after it does not. If the
# command reads an ignored path, name that path before `--`: its files join the key.
#
# Use it for a deterministic gate only (format, lint, types, build). A stamp would hide a flaky
# test. No stamp is left by a failed run, or by a run during which the tree changed.
# Stamps are in the git directory of the checkout: git never tracks them, and they go with the
# worktree. A stamp is good for 7 days. TREE_STAMP=off runs the command always, and its result
# counts as that of each run: green leaves a stamp, red leaves none.
# Without a key the command runs and leaves no stamp: outside a git checkout, with a file that
# cannot be read, or with a symlink in a named path.
set -euo pipefail

usage() {
  echo "usage: tree-stamp.sh <name> [<ignored path>...] -- <command> [args...]" >&2
  exit 2
}
[ $# -gt 0 ] || usage
name=$1
shift
inputs=()
while [ $# -gt 0 ] && [ "$1" != -- ]; do
  inputs+=("$1")
  shift
done
[ $# -gt 1 ] || usage
shift

# Prints the key of the tree as it is now. A throwaway git directory takes each file from the
# working tree: its mode, its path and the hash of its bytes. For a commit, git changes line
# endings and runs filters; the attributes of the throwaway directory switch that off, because
# a gate reads the bytes of the file. `--info-only` hashes a file and writes no object, so the
# repository stays as it is.
tree_key() {
  local top tmp status
  top=$(git rev-parse --show-toplevel 2>/dev/null) || return
  tmp=$(mktemp -d) || return
  (
    mkdir "$tmp/objects" "$tmp/refs" "$tmp/info" && echo 'ref: refs/heads/key' > "$tmp/HEAD" &&
      echo '* -text -ident -filter !working-tree-encoding' > "$tmp/info/attributes" &&
      cd "$top" &&
      {
        git ls-files -z --cached --others --exclude-standard &&
          for path in ${inputs[@]+"${inputs[@]}"}; do
            # A named path that is not there has no file to hash. No key when a path cannot be
            # read or holds a symlink: git hashes the link, the command reads the file behind it.
            [ ! -L "$path" ] || exit
            [ ! -e "$path" ] || find "$path" \( -type f -print0 \) -o \( -type l -exec false {} + \) || exit
          done
      } | (
        # All four: a git hook can export them for the repository.
        export GIT_DIR=$tmp GIT_COMMON_DIR=$tmp GIT_INDEX_FILE=$tmp/index GIT_WORK_TREE=$top
        git update-index -z --add --remove --info-only --stdin &&
          { printf '%s\0' "$name" "$@" && git ls-files -z --stage; } | git hash-object --stdin
      )
  )
  status=$?
  rm -rf "$tmp"
  return $status
}

if ! before=$(tree_key "$@"); then
  exec "$@"
fi

dir=$(git rev-parse --git-path tree-stamps)
stamp=$dir/$name-$before
# 7 days: the key does not see a new version of a tool or of an installed package.
find "$dir" -type f -mmin +10080 -delete 2>/dev/null || true
if [ "${TREE_STAMP:-on}" != off ] && [ -f "$stamp" ]; then
  echo "tree-stamp: $name passed on this tree at $(cat "$stamp") – skipped. TREE_STAMP=off runs it."
  exit 0
fi

# A red run leaves no stamp. One can be there: from an earlier run when TREE_STAMP=off, or from
# a run at the same time. So a red run takes it away: of two runs on one tree, the one that
# ends last decides.
"$@" || {
  status=$?
  rm -f "$stamp" || echo "tree-stamp: cannot remove $stamp" >&2
  exit "$status"
}
# A stamp only when the tree has a key at the end of the run, and it is the key from before.
if after=$(tree_key "$@") && [ "$after" = "$before" ]; then
  mkdir -p "$dir" && date '+%Y-%m-%d %H:%M' > "$stamp" || echo "tree-stamp: cannot write $stamp" >&2
else
  echo "tree-stamp: the tree changed during the run – no stamp." >&2
fi
