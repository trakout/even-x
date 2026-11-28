#!/usr/bin/env bash
# Upload the latest GitHub release using your local `evenhub login` session.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cli="$root/frontend/node_modules/.bin/evenhub"
command -v gh >/dev/null || { echo "Install GitHub CLI (gh) and run gh auth login." >&2; exit 1; }
[[ -x $cli ]] || { echo "Run npm ci --prefix \"$root/frontend\" first." >&2; exit 1; }
# download resolves the app from app.json, not the caller's working directory.
cd "$root/frontend"
repo=trakout/even-x
tag=$(gh release view --repo "$repo" --json tagName --jq .tagName)
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Unexpected release tag: $tag" >&2; exit 1; }
umask 077
work=$(mktemp -d "${TMPDIR:-/tmp}/x-gaze-upload.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
gh release download "$tag" --repo "$repo" --pattern X-Gaze.ehpk --dir "$work"
package="$work/X-Gaze.ehpk"
[[ -s $package ]] || { echo "Release package is missing or empty." >&2; exit 1; }
status=0
"$cli" upload "$package" -m "X-Gaze $tag" || status=$?
if [[ $status == 4 ]]; then
  "$cli" download "${tag#v}" -o "$work/existing.ehpk"
  if ! cmp -s "$package" "$work/existing.ehpk"; then
    echo "Even Hub already has a different package for $tag." >&2
    exit 1
  fi
  echo "Even Hub already has the identical package for $tag."
elif [[ $status != 0 ]]; then
  if [[ $status == 2 ]]; then echo "Run $cli login, then retry this script." >&2; fi
  exit "$status"
else
  echo "Uploaded X-Gaze $tag to Even Hub."
fi
