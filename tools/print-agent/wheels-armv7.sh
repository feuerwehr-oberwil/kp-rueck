#!/usr/bin/env bash
# Builds the packages of uv.lock for a 32-bit Raspberry Pi whose agent runs on Python 3.12.
#
#   tools/print-agent/wheels-armv7.sh      # writes tools/print-agent/wheels/ (not in git)
#
# PyPI has no ready file of Pillow and PyYAML for 32-bit ARM, so uv would compile them on the
# Pi: too much for 1 GB of memory beside other services. This compiles them here, in an emulated
# 32-bit Debian 11, and deploy.sh takes them along with AGENT_WHEELS=tools/print-agent/wheels.
# Run it again when uv.lock changed: deploy.sh refuses the wheels of another uv.lock.
#
# Needs uv, podman (without root) and Linux 6.7 or later: from there on a container can register
# the emulator for itself, and nothing of this machine changes.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
[ "$(id -u)" != 0 ] || { echo "Run it as a normal user: as root the container could change this machine." >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

lock="$(sha256sum <uv.lock)"
# The packages with the hashes of uv.lock: pip refuses any other file.
uv export --quiet --frozen --no-dev --extra escpos --no-emit-project >"$work/locked.txt"
# Pillow with JPEG and zlib only, so that it needs no library that the Pi may not have. pip takes
# this only in the line of the package.
for feature in tiff freetype raqm lcms webp jpeg2000 imagequant xcb avif; do
  sed -i "s/^pillow==[^\\\\]*/&--config-settings=$feature=disable /" "$work/locked.txt"
done

podman run --rm --platform linux/amd64 -v "$work:/work" docker.io/library/debian:bookworm-slim bash -c '
  apt-get update -q && apt-get install -yq --no-install-recommends qemu-user-static busybox-static
  cp /usr/bin/qemu-arm-static /bin/busybox /work/' >/dev/null 2>&1

cat >"$work/build.sh" <<'BUILD'
set -euo pipefail
export PIP_ROOT_USER_ACTION=ignore
pip wheel --quiet --disable-pip-version-check --require-hashes -r /work/locked.txt -w /work/wheels
python - <<'PY'
import hashlib, pathlib
folder = pathlib.Path("/work/wheels")
lines = [
    f"{w.name.split('-')[0]}=={w.name.split('-')[1]} --hash=sha256:{hashlib.sha256(w.read_bytes()).hexdigest()}"
    for w in sorted(folder.glob("*.whl"))
]
(folder / "requirements.txt").write_text("\n".join(lines) + "\n")
PY
chown -R --reference=/work /work/wheels # to you, not to root of the container
BUILD

# The kernel starts an ARM program with the emulator: bytes 1–20 say «ELF, 32 bit, ARM».
podman run --rm --privileged --userns=keep-id --user 0 --platform linux/arm/v7 -v "$work:/work" \
  --entrypoint /work/busybox docker.io/library/python:3.12-bullseye sh -ec '
    /work/busybox mount -t binfmt_misc none /proc/sys/fs/binfmt_misc
    printf %s ":qemu-arm:M::\x7fELF\x01\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x28\x00:\xff\xff\xff\xff\xff\xff\xff\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff:/work/qemu-arm-static:F" >/proc/sys/fs/binfmt_misc/register
    exec bash /work/build.sh'

echo "$lock" >"$work/wheels/uv.lock.sha256"
rm -rf wheels
mv "$work/wheels" wheels
ls wheels
