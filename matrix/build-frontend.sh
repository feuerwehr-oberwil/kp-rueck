#!/usr/bin/env bash
# The production bundle the e2e suite runs against, as CI's «Frontend Build» job makes it
# (NEXT_PUBLIC_API_URL=http://localhost:8000 baked in) and laid out as
# frontend/scripts/serve-standalone.sh does it. Run it again after a frontend change: a matrix
# run serves the bundle that is there. Built inside a namespace with loopback only, which also
# shows that the build needs no network.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
P01_ROOT=$root P01_UID=$(id -u) P01_GID=$(id -g) \
  unshare --user --map-root-user --net --pid --fork --mount-proc --kill-child bash -c '
    ip link set lo up || exit 98
    exec unshare --user --map-user="$P01_UID" --map-group="$P01_GID" bash -c "
      set -euo pipefail
      cd \"\$P01_ROOT/frontend\"
      env -i PATH=\"\$PATH\" HOME=\"\$HOME\" LANG=C.UTF-8 CI=true NEXT_TELEMETRY_DISABLED=1 \
        NEXT_PUBLIC_API_URL=http://localhost:8000 pnpm build
      rm -rf .next/standalone/.next/static .next/standalone/public
      cp -r .next/static .next/standalone/.next/
      cp -r public .next/standalone/
    "
  '
