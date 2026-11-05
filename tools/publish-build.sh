#!/usr/bin/env bash
# Publish one complete local release into the hive's durable build shelf.
# Run only after both `npm run dist:linux` and `npm run dist:win` succeed.

set -euo pipefail
export LC_ALL=C

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd -- "$SCRIPT_DIR/.." && pwd)
DIST_DIR=${MSPC_DIST_DIR:-"$ROOT_DIR/dist"}
PUBLISH_DIR=${MSPC_RELEASE_OUT:-/home/neindev8/HarnessAgents/hive/build}

die() {
  printf 'publish-build: %s\n' "$*" >&2
  exit 1
}

for command in node sha256sum cp mv mktemp; do
  command -v "$command" >/dev/null 2>&1 || die "required command is unavailable: $command"
done

# t-2111 (Jim P2-1): this script publishes a release to the hive's durable shelf, so it is a
# release path too — and the last one, where a wrong astral-scm stops being recoverable. Checked
# before anything is staged, for the same reason the version-already-on-the-shelf check below runs
# first: refuse before touching the shelf, never half-way through.
node "$ROOT_DIR/tools/check-astral-pin.cjs" || die "the built release does not match vendor/astral-scm.pin (see above) — not publishing it"

case "$DIST_DIR" in /*) ;; *) die "MSPC_DIST_DIR must be an absolute path: $DIST_DIR" ;; esac
case "$PUBLISH_DIR" in /*) ;; *) die "MSPC_RELEASE_OUT must be an absolute path: $PUBLISH_DIR" ;; esac

VERSION=$(node -e 'process.stdout.write(require(process.argv[1]).version)' "$ROOT_DIR/package.json") \
  || die "cannot read the version from $ROOT_DIR/package.json"
[[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z.+-]*$ ]] \
  || die "package.json contains an unsafe version: $VERSION"

ARTIFACTS=(
  "MSPC-$VERSION-linux-x86_64.AppImage"
  "MSPC-$VERSION-win-x64-setup.exe"
  "MSPC-$VERSION-win-x64-portable.exe"
)

[ -d "$DIST_DIR" ] || die "build output directory is missing: $DIST_DIR"

verify_artifact() {
  local directory=$1 name=$2 expected actual
  [ -f "$directory/$name" ] && [ ! -L "$directory/$name" ] \
    || die "artifact is missing or is not a regular file: $directory/$name"
  [ -f "$directory/$name.sha256" ] && [ ! -L "$directory/$name.sha256" ] \
    || die "sidecar is missing or is not a regular file: $directory/$name.sha256"

  expected=$(cd -- "$directory" && sha256sum -- "$name") \
    || die "cannot hash $directory/$name"
  actual=$(cat -- "$directory/$name.sha256") \
    || die "cannot read $directory/$name.sha256"
  [ "$actual" = "$expected" ] \
    || die "sidecar does not exactly match $name: $directory/$name.sha256"
  (cd -- "$directory" && sha256sum -c -- "$name.sha256") \
    || die "sha256 verification failed for $directory/$name"
}

# A direct electron-builder run does not create the sidecars. Make a missing
# one from the completed artifact, but never replace a present mismatch: that
# would turn evidence of stale/corrupt bytes into a fresh-looking checksum.
for name in "${ARTIFACTS[@]}"; do
  [ -f "$DIST_DIR/$name" ] && [ ! -L "$DIST_DIR/$name" ] \
    || die "required release artifact is missing: $DIST_DIR/$name"
  [ ! -L "$DIST_DIR/$name.sha256" ] \
    || die "refusing checksum sidecar symlink: $DIST_DIR/$name.sha256"
  if [ ! -e "$DIST_DIR/$name.sha256" ]; then
    (cd -- "$DIST_DIR" && sha256sum -- "$name" > "$name.sha256") \
      || die "could not create $DIST_DIR/$name.sha256"
  fi
  verify_artifact "$DIST_DIR" "$name"
done

# Refuse before staging anything if this version is already on the shelf.
for name in "${ARTIFACTS[@]}"; do
  for file in "$name" "$name.sha256"; do
    [ ! -e "$PUBLISH_DIR/$file" ] \
      || die "refusing to overwrite existing release file: $PUBLISH_DIR/$file"
  done
done

mkdir -p -- "$PUBLISH_DIR" || die "cannot create publish directory: $PUBLISH_DIR"
[ -d "$PUBLISH_DIR" ] && [ ! -L "$PUBLISH_DIR" ] \
  || die "publish destination is not a real directory: $PUBLISH_DIR"

STAGING_DIR=$(mktemp -d "$PUBLISH_DIR/.mspc-$VERSION.XXXXXX") \
  || die "cannot create staging directory inside $PUBLISH_DIR"
PUBLISHED=()
PUBLISH_COMMITTED=0

cleanup() {
  local cleanup_status=$?
  trap - EXIT
  if [ "$PUBLISH_COMMITTED" -eq 0 ]; then
    for published in "${PUBLISHED[@]}"; do
      rm -f -- "$PUBLISH_DIR/$published"
    done
  fi
  case "$STAGING_DIR" in
    "$PUBLISH_DIR"/.mspc-"$VERSION".*) rm -rf -- "$STAGING_DIR" ;;
    *) printf 'publish-build: refusing unsafe staging cleanup: %s\n' "$STAGING_DIR" >&2 ;;
  esac
  exit "$cleanup_status"
}
trap cleanup EXIT

for name in "${ARTIFACTS[@]}"; do
  cp -p -- "$DIST_DIR/$name" "$DIST_DIR/$name.sha256" "$STAGING_DIR/"
  verify_artifact "$STAGING_DIR" "$name"
done

# Staging lives inside the destination filesystem, so each rename is atomic.
# `-nT` treats the destination as one exact filename, never as a directory to
# move into. Together with the source check it closes the race between the
# earlier collision preflight and this loop; cleanup rolls back only names
# moved by this run.
for name in "${ARTIFACTS[@]}"; do
  for file in "$name" "$name.sha256"; do
    mv -nT -- "$STAGING_DIR/$file" "$PUBLISH_DIR/$file" \
      || die "destination appeared during publish; nothing was overwritten: $PUBLISH_DIR/$file"
    [ ! -e "$STAGING_DIR/$file" ] \
      || die "destination appeared during publish; nothing was overwritten: $PUBLISH_DIR/$file"
    PUBLISHED+=("$file")
  done
done

PUBLISH_COMMITTED=1
printf 'Published MSPC %s to %s\n' "$VERSION" "$PUBLISH_DIR"
for name in "${ARTIFACTS[@]}"; do
  printf '  %s\n' "$name"
done
