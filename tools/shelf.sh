#!/usr/bin/env bash
# Put a built release on the shelf, per the human's rule (2026-10-06, firm):
#   - the NEWEST release sits LOOSE in hive/build/: MSPC-<ver>-linux-x86_64.AppImage, -win-x64-setup.exe,
#     -win-x64-portable.exe, -win-x64-setup.exe.blockmap, [-mac-x64.zip], and MSPC-<ver>-SHA256SUMS. NO per-version subfolders.
#   - the previous release's loose MSPC-* files move to hive/build/viejos/ (flat, no subfolders).
# Usage: tools/shelf.sh <version> <dist-dir> [<build-dir>]      (build-dir defaults to $HIVE_ROOT/build)
# Refuses (before touching anything) if a file it needs is missing, if viejos/ already holds a file of the
# same name, or if the version is already on the shelf. Run the smoke on "$BUILD/MSPC-<ver>-linux-x86_64.AppImage".
set -euo pipefail
VER="${1:?version}"; DIST="${2:?dist dir}"; BUILD="${3:-${HIVE_ROOT:?set HIVE_ROOT or pass <build-dir>}/build}"
test -d "$DIST" && test -d "$BUILD" || { echo "shelf: no such dist or build dir" >&2; exit 2; }
DIST="$(cd "$DIST" && pwd)"; BUILD="$(cd "$BUILD" && pwd)"
OLDDIR="$BUILD/viejos"
NEW=("MSPC-$VER-linux-x86_64.AppImage" "MSPC-$VER-win-x64-portable.exe" "MSPC-$VER-win-x64-setup.exe" "MSPC-$VER-win-x64-setup.exe.blockmap")
# t-2013/675: the mac x64 zip is shelved with the rest WHEN it was built (it is optional: not every cut builds it).
test -f "$DIST/MSPC-$VER-mac-x64.zip" && NEW+=("MSPC-$VER-mac-x64.zip")
for f in "${NEW[@]}"; do test -f "$DIST/$f" || { echo "shelf: missing $DIST/$f" >&2; exit 2; }; done
test -d "$OLDDIR" || { echo "shelf: no $OLDDIR" >&2; exit 2; }
for f in "${NEW[@]}" "MSPC-$VER-SHA256SUMS"; do test ! -e "$BUILD/$f" || { echo "shelf: $BUILD/$f already exists" >&2; exit 3; }; done
mapfile -t OLD < <(cd "$BUILD" && find . -maxdepth 1 -type f -name 'MSPC-*' -printf '%f\n' | sort)
for f in "${OLD[@]}"; do test ! -e "$OLDDIR/$f" || { echo "shelf: $OLDDIR/$f already exists, not overwriting" >&2; exit 3; }; done
# Kelly N1: the new release is copied and VERIFIED first; only then does the old one move to viejos/, so a failed copy
# never leaves an empty shelf (the checks above already ruled out every name collision).
# If the copy or the check fails, remove what this run copied (nothing else), so the shelf is exactly as before.
trap 'for f in "${NEW[@]}" "MSPC-$VER-SHA256SUMS"; do rm -f "$BUILD/$f"; done; echo "shelf: failed, removed the partial copy" >&2' ERR
for f in "${NEW[@]}"; do cp -p "$DIST/$f" "$BUILD/$f"; done
(cd "$BUILD" && sha256sum "${NEW[@]}" > "MSPC-$VER-SHA256SUMS" && sha256sum -c "MSPC-$VER-SHA256SUMS")
(cd "$DIST" && sha256sum -c "$BUILD/MSPC-$VER-SHA256SUMS" >/dev/null)
echo "shelf: shelf == $DIST"
trap - ERR
for f in "${OLD[@]}"; do mv -n "$BUILD/$f" "$OLDDIR/$f"; echo "shelf: moved $f -> viejos/"; done
cat "$BUILD/MSPC-$VER-SHA256SUMS"
