#!/usr/bin/env bash
# Install a private, single-user X-Gaze service. Invoke as the regular host user.
set -euo pipefail
umask 077

die() { echo "X-Gaze: $*" >&2; exit 1; }
admin() { if [[ $EUID = 0 ]]; then "$@"; else sudo "$@"; fi; }
docker_cmd() { if $needs_sudo; then sudo docker --host "$endpoint" "$@"; else docker "$@"; fi; }

install_engine() {
  if ! command -v docker >/dev/null; then
    [[ $os = Linux && -f /etc/os-release ]] || die "Install and start Docker Desktop, then rerun this command."
    # shellcheck disable=SC1091
    . /etc/os-release
    case "$ID" in debian|ubuntu) ;; *) die "Install Docker Engine and Compose v2 for $ID, then rerun." ;; esac
    echo "Installing Docker Engine and Compose using Docker's Linux installer."
    curl -fsSL --retry 3 https://get.docker.com -o "$scratch/docker-install.sh"
    admin sh "$scratch/docker-install.sh"
  fi
  if [[ -n ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]]; then
    endpoint=$DOCKER_HOST
  else
    endpoint=$(docker context inspect --format '{{(index .Endpoints "docker").Host}}')
  fi
  case "$endpoint" in
    unix://*|tcp://127.0.0.1:*|tcp://localhost:*|tcp://\[::1\]:*) ;;
    *) die "Run the installer on the Docker host. The active Docker endpoint is remote." ;;
  esac
  if [[ $os = Linux && -d /run/systemd/system && $endpoint = unix:///var/run/docker.sock ]] &&
      systemctl cat docker.service >/dev/null 2>&1; then
    if ! systemctl is-enabled --quiet docker || ! systemctl is-active --quiet docker; then
      admin systemctl enable --now docker.service
    fi
  fi
  if ! docker info >/dev/null 2>&1; then
    [[ $os = Linux ]] || die "Start Docker Desktop and rerun. Enable start at login for automatic recovery."
    [[ $endpoint = unix:///var/run/docker.sock || $endpoint = unix:///run/docker.sock ]] ||
      die "Start the Docker daemon for your selected endpoint, then rerun."
    admin docker --host "$endpoint" info >/dev/null 2>&1 || die "Start your Docker daemon, then rerun."
    if [[ $EUID != 0 ]]; then needs_sudo=true; fi
  fi
  if ! docker_cmd compose version >/dev/null 2>&1; then
    if [[ $os != Linux ]] || ! command -v apt-get >/dev/null; then die "Install Docker Compose v2 and rerun."; fi
    admin apt-get update
    if apt-cache show docker-compose-plugin >/dev/null 2>&1; then admin apt-get install -y docker-compose-plugin
    else admin apt-get install -y docker-compose-v2; fi
    docker_cmd compose version >/dev/null || die "Install Docker Compose v2 and rerun."
  fi
}

configure_tailnet() {
  if ! command -v tailscale >/dev/null; then
    [[ $os = Linux ]] || die "Install Tailscale and sign in on this host, then rerun."
    curl -fsSL --retry 3 https://tailscale.com/install.sh -o "$scratch/install-tailscale.sh"
    admin sh "$scratch/install-tailscale.sh"
  fi
  if ! command -v python3 >/dev/null; then
    if [[ $os != Linux ]] || ! command -v apt-get >/dev/null; then die "Install Python 3 to check the Tailscale configuration."; fi
    admin apt-get install -y python3
  fi
  local status_file="$scratch/tailscale.json" backend dns
  tailscale status --json --peers=false > "$status_file" || die "Cannot read tailscaled status. Check that the daemon is running."
  backend=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["BackendState"])' < "$status_file")
  case "$backend" in
    Running) ;;
    NeedsLogin|Stopped)
      echo "Connecting this host to Tailscale. Follow any sign-in prompt."
      if [[ $os = Linux ]]; then admin tailscale up; else tailscale up; fi
      tailscale status --json --peers=false > "$status_file" ;;
    *) die "Tailscale reports $backend. Rerun when this host is connected." ;;
  esac
  dns=$(python3 -c '
import json, sys
s = json.load(sys.stdin)
if s["BackendState"] != "Running": sys.exit("Tailscale is not connected yet.")
print((s["Self"].get("DNSName") or "").rstrip("."))
' < "$status_file")
  [[ -n $dns ]] || die "Enable MagicDNS for this tailnet and rerun."
  public_url="https://$dns:8443"
}

# Classify only node-level listeners. Tailscale Services have separate virtual IPs.
serve_route() {
  tailscale serve status --json > "$scratch/serve.json" || return 1
  python3 - "$scratch/serve.json" "${public_url#https://}" "$proxy_target" <<'PYTHON'
import json, sys
from urllib.parse import urlsplit
with open(sys.argv[1]) as f:
    config = json.load(f)
if config is None:
    config = {}
host, proxy = sys.argv[2:]
port = host.rsplit(":", 1)[1]

def occupied(cfg):
    return (port in cfg.get("TCP", {}) or
            any(h.endswith(":" + port) for h in cfg.get("Web", {})) or
            any(on and h.endswith(":" + port) for h, on in cfg.get("AllowFunnel", {}).items()))

def points_to_gateway(target):
    if not target or target.startswith("unix:"):
        return False
    url = urlsplit(target if "://" in target else "//" + target)
    return url.hostname in ("localhost", "127.0.0.1", "::1") and url.port == urlsplit(proxy).port

for cfg in [config, *config.get("Foreground", {}).values()]:
    for name, on in cfg.get("AllowFunnel", {}).items():
        if not on:
            continue
        handlers = cfg.get("Web", {}).get(name, {}).get("Handlers", {})
        forward = cfg.get("TCP", {}).get(name.rsplit(":", 1)[1], {}).get("TCPForward")
        if (name.endswith(":" + port) or points_to_gateway(forward) or
                any(points_to_gateway(h.get("Proxy")) for h in handlers.values())):
            sys.exit("An existing Funnel would expose X-Gaze publicly. Check your Tailscale routes.")

if any(occupied(c) for c in config.get("Foreground", {}).values()):
    sys.exit("A foreground Tailscale listener already uses port 8443.")

web = {h: v for h, v in config.get("Web", {}).items() if h.endswith(":" + port)}
if not occupied(config):
    print("unused")
elif (config.get("TCP", {}).get(port) == {"HTTPS": True} and list(web) == [host]
      and web[host].get("Handlers") in ({"/": {"Proxy": proxy}}, {"/": {"Proxy": proxy + "/"}})):
    print("ready")
else:
    sys.exit("Another Tailscale configuration uses port 8443. Use --url with a separate private HTTPS origin.")
PYTHON
}

main() {
  local os state public_url="" tailnet=false source_dir="" tag
  local needs_sudo=false endpoint proxy_target="http://127.0.0.1:8787"
  os=$(uname -s)
  state="${EVEN_X_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/even-x}"
  tag="${EVEN_X_RELEASE:-}"
  while (( $# )); do
    case "$1" in
      --tailscale) tailnet=true; shift ;;
      --url) [[ $# -gt 1 ]] || die "--url requires an HTTPS origin"; public_url=$2; shift 2 ;;
      --source) [[ $# -gt 1 ]] || die "--source requires a project directory"; source_dir=$(cd "$2" && pwd); shift 2 ;;
      --help) echo "Usage: install.sh [--tailscale | --url https://reader.example.org] [--source DIR]"; return ;;
      *) die "Unknown option $1. Use --help." ;;
    esac
  done
  if $tailnet && [[ -n $public_url ]]; then die "Choose either --tailscale or --url."; fi
  if [[ -z $public_url ]]; then tailnet=true
  elif ! [[ $public_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]]; then die "--url requires an HTTPS origin."; fi
  mkdir -p "$state"
  exec 9>>"$state/install.lock"
  if command -v flock >/dev/null; then flock 9
  else python3 -c 'import fcntl; fcntl.flock(9, fcntl.LOCK_EX)'; fi
  scratch=$(mktemp -d "$state/.install.XXXXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  local script_file="${BASH_SOURCE[0]:-}"
  if [[ -z $source_dir && -z $tag && -f $script_file ]]; then
    local checkout
    checkout=$(cd "$(dirname "$script_file")" && pwd)
    if [[ -f $checkout/compose.yaml ]]; then source_dir=$checkout; fi
  fi
  if [[ -z $source_dir ]]; then
    [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Use the GitHub-hosted server/install.sh to install a release."
    local base="https://github.com/trakout/even-x/releases/download/$tag" digest sum
    curl -fsSL --retry 3 "$base/SHA256SUMS" -o "$scratch/SHA256SUMS"
    digest=$(awk '$2 == "even-x-server.tar.gz" { print $1 }' "$scratch/SHA256SUMS")
    [[ $digest =~ ^[a-f0-9]{64}$ ]] || die "Missing or invalid server checksum for $tag."
    source_dir="$state/versions/$digest"
    if [[ ! -d $source_dir ]]; then
      echo "Downloading the X-Gaze $tag server…"
      curl -fsSL --retry 3 "$base/even-x-server.tar.gz" -o "$scratch/server.tar.gz"
      if command -v sha256sum >/dev/null; then sum=$(sha256sum < "$scratch/server.tar.gz")
      else sum=$(shasum -a 256 < "$scratch/server.tar.gz"); fi
      [[ ${sum%% *} = "$digest" ]] || die "The downloaded server checksum does not match $tag."
      mkdir -p "$state/versions" "$scratch/unpacked"
      tar -xzf "$scratch/server.tar.gz" -C "$scratch/unpacked"
      [[ -f $scratch/unpacked/server/compose.yaml ]] || die "This release is missing its server configuration."
      mv "$scratch/unpacked" "$source_dir"
    fi
  fi
  # --source accepts either the repository root or its server directory.
  if [[ -f $source_dir/server/compose.yaml ]]; then source_dir="$source_dir/server"; fi
  [[ -f $source_dir/compose.yaml ]] || die "Cannot find the server's compose.yaml in $source_dir."
  local route existing_api existing_volume
  if $tailnet; then
    configure_tailnet
    serve_route >/dev/null
  fi
  install_engine
  # Compose gives shell variables precedence over --env-file.
  unset PAIR_KEY
  existing_api=$(docker_cmd ps -aq --filter label=com.docker.compose.project=even-x --filter label=com.docker.compose.service=api)
  if [[ -f $state/credentials.env ]]; then
    [[ $(<"$state/credentials.env") =~ ^PAIR_KEY=[[:xdigit:]]{64}$ ]] || die "Invalid pairing key file at $state/credentials.env. Restore it before rerunning."
    if [[ -n $existing_api ]]; then
      local old_key
      old_key=$(docker_cmd inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$existing_api" | sed -n '/^PAIR_KEY=/p')
      [[ $old_key = "$(<"$state/credentials.env")" ]] || die "The existing X-Gaze server uses a different pairing key. Rerun with its original install user and state directory."
    fi
  else
    existing_volume=$(docker_cmd volume ls -q --filter 'name=^even-x_browser-home$' --filter 'name=^even-x_camofox-home$')
    if [[ -n $existing_api || -n $existing_volume ]]; then
      die "Existing X-Gaze data found without its pairing key. Use the original install user or restore $state/credentials.env."
    fi
    local key
    key=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    [[ ${#key} = 64 ]] || die "Could not generate a pairing key."
    printf 'PAIR_KEY=%s\n' "$key" > "$scratch/credentials.env"
    ln "$scratch/credentials.env" "$state/credentials.env" 2>/dev/null || [[ -f $state/credentials.env ]]
  fi
  local -a project=(compose --project-name even-x --env-file "$state/credentials.env" -f "$source_dir/compose.yaml")
  echo "Starting X-Gaze. The first install downloads Camofox and its Camoufox browser."
  # Reconcile the whole stack, including an unchanged but stuck browser. Merely
  # building images does not guarantee that Compose replaces every container.
  # Recreate gracefully: retain the named browser volume and the saved key.
  docker_cmd "${project[@]}" up -d --build --force-recreate --remove-orphans --wait --wait-timeout 240
  if $tailnet; then
    # Recheck after the build in case another administrator changed the routes.
    route=$(serve_route)
    if [[ $route = unused ]]; then
      if [[ $os = Linux ]]; then admin tailscale serve --bg --https=8443 "$proxy_target"
      else tailscale serve --bg --https=8443 "$proxy_target"; fi
      route=$(serve_route)
      [[ $route = ready ]] || die "Could not verify the private Tailscale route."
    fi
  fi
  echo "X-Gaze server is ready. Keep the pairing details private."
  docker_cmd "${project[@]}" exec -T api even-x pair "$public_url"
  echo "Rerun the same install command for updates or to show the pairing QR again."
}
main "$@"
