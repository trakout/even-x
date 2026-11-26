#!/usr/bin/env bash
# Exercise reruns and occupied tailnet routes without modifying the test host.
set -euo pipefail
server_dir=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
export PATH="$work/bin:$PATH" EVEN_X_HOME="$work/data" MOCK_STATE="$work"
cat > "$work/bin/docker" <<'MOCK'
#!/bin/sh
printf '%s\n' "$*" >> "$MOCK_STATE/docker.log"
case "$1" in
  context) echo unix:///mock/docker.sock;;
  ps) if [ -f "$MOCK_STATE/api.env" ]; then echo api; fi;;
  volume) if [ -f "$MOCK_STATE/volume" ]; then echo even-x_browser-home; fi;;
  inspect) cat "$MOCK_STATE/api.env";;
  compose)
    case "$*" in
      *" up -d "*)
        test -z "${PAIR_KEY+x}" || exit 1
        test ! -f "$MOCK_STATE/fail-compose" || exit 1
        cp "$EVEN_X_HOME/credentials.env" "$MOCK_STATE/api.env";;
    esac;;
esac
MOCK
cat > "$work/bin/tailscale" <<'MOCK'
#!/bin/sh
set -eu
printf '%s\n' "$*" >> "$MOCK_STATE/tailscale.log"
case "$*" in
  'status --json --peers=false')
    test ! -f "$MOCK_STATE/fail-status"
    cat "$MOCK_STATE/status.json";;
  up) cp "$MOCK_STATE/running.json" "$MOCK_STATE/status.json";;
  'serve status --json')
    test ! -f "$MOCK_STATE/fail-serve-status"
    cat "$MOCK_STATE/serve.json";;
  'serve --bg --https=8443 http://127.0.0.1:8787')
    test ! -f "$MOCK_STATE/fail-serve"
    python3 - "$MOCK_STATE/serve.json" <<'PYTHON'
import json, sys
p = sys.argv[1]
with open(p) as f: cfg = json.load(f) or {}
cfg.setdefault("TCP", {})["8443"] = {"HTTPS": True}
cfg.setdefault("Web", {})["host.example.ts.net:8443"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8787"}}}
with open(p, "w") as f: json.dump(cfg, f)
PYTHON
    echo called >> "$MOCK_STATE/serve.calls";;
  *) exit 1;;
esac
MOCK
cat > "$work/bin/sudo" <<'MOCK'
#!/bin/sh
exec "$@"
MOCK
chmod +x "$work/bin/"*
echo '{"BackendState":"Running","Self":{"DNSName":"host.example.ts.net."}}' > "$work/running.json"
cp "$work/running.json" "$work/status.json"
echo '{"TCP":{"443":{"HTTPS":true}},"Web":{"host.example.ts.net:443":{"Handlers":{"/":{"Text":"existing app"}}}}}' > "$work/serve.json"
export PAIR_KEY=ambient-value-that-must-not-override-the-file
bash "$server_dir/install.sh" >/dev/null
test -s "$work/data/credentials.env"
cp "$work/data/credentials.env" "$work/original"
cp "$work/serve.json" "$work/ready.json"
grep -q 'existing app' "$work/ready.json"
bash "$server_dir/install.sh" --tailscale >/dev/null
cmp "$work/original" "$work/data/credentials.env"
cmp "$work/ready.json" "$work/serve.json"
test "$(wc -l < "$work/serve.calls" | tr -d ' ')" = 1
! grep -Fxq up "$work/tailscale.log" || exit 1
grep -q 'exec -T api even-x pair https://host.example.ts.net:8443' "$work/docker.log"

# Concurrent invocations in the same state directory converge on one route and key.
echo 'null' > "$work/serve.json"
bash "$server_dir/install.sh" >/dev/null & first=$!
bash "$server_dir/install.sh" >/dev/null & second=$!
wait "$first"
wait "$second"
test "$(wc -l < "$work/serve.calls" | tr -d ' ')" = 2
cmp "$work/original" "$work/data/credentials.env"

# Known conflicts and unreadable status must abort before Compose changes anything.
reject_before_compose() {
  local before
  before=$(wc -l < "$work/docker.log")
  if bash "$server_dir/install.sh" > "$work/error" 2>&1; then echo "Unexpected install success" >&2; exit 1; fi
  test "$(wc -l < "$work/docker.log")" = "$before"
}
for conflict in \
  '{"AllowFunnel":{"host.example.ts.net:8443":true}}' \
  '{"AllowFunnel":{"host.example.ts.net:443":true},"Web":{"host.example.ts.net:443":{"Handlers":{"/app":{"Proxy":"http://localhost:8787/"}}}}}' \
  '{"AllowFunnel":{"host.example.ts.net:443":true},"TCP":{"443":{"TCPForward":"127.0.0.1:8787"}}}' \
  '{"TCP":{"8443":{"TCPForward":"localhost:2222"}}}' \
  '{"Foreground":{"session":{"TCP":{"8443":{"HTTPS":true}}}}}' \
  '{"Web":{"host.example.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://localhost:9999"}}}}}' \
  '{"TCP":{"8443":{"HTTP":true}},"Web":{"host.example.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8787"}}}}}'; do
  echo "$conflict" > "$work/serve.json"
  reject_before_compose
  test "$(cat "$work/serve.json")" = "$conflict"
done
cp "$work/ready.json" "$work/serve.json"
for failure in fail-status fail-serve-status; do
  touch "$work/$failure"
  reject_before_compose
  rm "$work/$failure"
done
! grep -Fxq up "$work/tailscale.log" || exit 1

# Login and route creation can be retried independently of the Docker install.
echo '{"BackendState":"NeedsLogin"}' > "$work/status.json"
echo 'null' > "$work/serve.json"
touch "$work/fail-compose"
if bash "$server_dir/install.sh" > "$work/error" 2>&1; then exit 1; fi
rm "$work/fail-compose"
test "$(cat "$work/serve.json")" = null
touch "$work/fail-serve"
if bash "$server_dir/install.sh" > "$work/error" 2>&1; then exit 1; fi
rm "$work/fail-serve"
bash "$server_dir/install.sh" >/dev/null
test "$(grep -Fxc up "$work/tailscale.log")" = 1
cmp "$work/original" "$work/data/credentials.env"

# Another home directory and a stale key must not replace the installed key.
if EVEN_X_HOME="$work/other" bash "$server_dir/install.sh" > "$work/error" 2>&1; then exit 1; fi
test ! -e "$work/other/credentials.env"
mkdir -p "$work/other"
printf 'PAIR_KEY=%064d\n' 0 > "$work/other/credentials.env"
if EVEN_X_HOME="$work/other" bash "$server_dir/install.sh" > "$work/error" 2>&1; then exit 1; fi
cmp "$work/original" "$work/api.env"

# A leftover browser volume is user data even after the containers are gone.
mv "$work/api.env" "$work/api.saved"
touch "$work/volume"
if EVEN_X_HOME="$work/empty" bash "$server_dir/install.sh" --url https://reader.example.test > "$work/error" 2>&1; then exit 1; fi
test ! -e "$work/empty/credentials.env"
mv "$work/api.saved" "$work/api.env"
rm "$work/volume"
if DOCKER_CONTEXT='' DOCKER_HOST=ssh://other-host bash "$server_dir/install.sh" --url https://reader.example.test > "$work/error" 2>&1; then exit 1; fi
grep -Fq 'active Docker endpoint is remote' "$work/error"

touch "$work/fail-status"
cp "$work/tailscale.log" "$work/before-url.log"
# Both explicit source paths select the same Compose project.
for source_dir in "$server_dir/.." "$server_dir"; do
  bash "$server_dir/install.sh" --source "$source_dir" --url https://reader.example.test >/dev/null
  tail -n 1 "$work/docker.log" | grep -Fq -- "-f $server_dir/compose.yaml exec"
done
# With a downloaded script (stdin), the source archive is fetched into a
# stable version directory. Substitute the local fixture for the GitHub URL.
mkdir -p "$work/archive/server" "$work/archive/frontend"
cp "$server_dir/compose.yaml" "$work/archive/server/"
cp "$server_dir/../frontend/package.json" "$work/archive/frontend/"
tar -czf "$work/fixture.tar.gz" -C "$work" archive
cat > "$work/bin/curl" <<'MOCK'
#!/bin/sh
case "$*" in *https://codeload.github.com/trakout/even-x/tar.gz/master*) ;; *) exit 1;; esac
while [ "$1" != "-o" ]; do shift; done
cp "$MOCK_STATE/fixture.tar.gz" "$2"
MOCK
chmod +x "$work/bin/curl"
for _ in 1 2; do
  bash -s -- --url https://reader.example.test < "$server_dir/install.sh" >/dev/null
done
test "$(find "$work/data/versions" -name compose.yaml | wc -l | tr -d ' ')" = 1
grep -Eq -- "-f $work/data/versions/[a-f0-9]+/server/compose.yaml up" "$work/docker.log"
cmp "$work/original" "$work/data/credentials.env"
cmp "$work/before-url.log" "$work/tailscale.log"
echo "Installer rerun, concurrency, conflict, recovery, saved-key, custom URL and downloaded-script checks passed."
