#!/usr/bin/env bash
set -euo pipefail

main() {
  local script=${BASH_SOURCE[0]:-} dir
  if [[ -f $script ]]; then
    dir=$(cd "$(dirname "$script")" && pwd)
    if [[ -f $dir/compose.yaml && -f $dir/setup.sh ]]; then
      exec bash "$dir/setup.sh" "$@"
    fi
  fi

  local repo=https://github.com/trakout/even-x release_url tag
  release_url=$(curl -fsSLI --retry 3 -o /dev/null -w '%{url_effective}' "$repo/releases/latest")
  tag=${release_url#"$repo/releases/tag/"}
  if [[ $tag = "$release_url" || ! $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
    echo "X-Gaze: No stable release is available. See $repo/releases." >&2
    return 1
  fi

  installer=$(mktemp "${TMPDIR:-/tmp}/even-x-setup.XXXXXXXX")
  trap 'rm -f -- "$installer"' EXIT
  echo "Installing X-Gaze $tag."
  curl -fsSL --retry 3 "$repo/releases/download/$tag/setup.sh" -o "$installer"
  EVEN_X_RELEASE="$tag" bash "$installer" "$@"
}

main "$@"
