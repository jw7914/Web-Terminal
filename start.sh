#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

FORCE_BUILD=0
BUILD_SANDBOX=0

print_usage() {
  cat <<'EOF'
Usage: ./start.sh [OPTIONS]

Start the Web-Terminal server (installing dependencies and building the client
bundle automatically if needed).

Options:
  --build           Force rebuild of client/dist before starting
  --build-sandbox   Build the optional web-terminal-sandbox:latest Docker image
                    from deploy/Dockerfile.sandbox before starting
  -h, --help        Show this help message and exit

Environment Variables (also loaded from .env if present; existing env wins):
  HOST                    Bind address (default: 0.0.0.0)
  PORT                    Listen port (default: 3080)
  NODE_ENV                Node environment (default: production)
  DATA_DIR                Persistent data directory for auth & workspaces
  AUTH_REQUIRED           Require passkey/token auth (default: true; false disables)
  TERMINAL_GUI_TOKEN      Optional bearer token for API/WebSocket access
  MONGODB_URI             MongoDB URI (default: mongodb://127.0.0.1:27017; "" disables)
  MONGODB_DB              MongoDB database name (default: web_terminal)
  FLAME_API_URL           Optional Flame dashboard API URL for Services card
  FLAME_DASHBOARD_URL     Optional public Flame dashboard URL
  SANDBOX_IMAGE           Docker image for sandboxed members (auto: web-terminal-sandbox:latest if built, else ubuntu:24.04)
  SANDBOX_WORKSPACES_DIR  Host directory for per-user /workspace bind mounts
  SANDBOX_AGY_BIN         Host agy binary path to mount :ro (auto-detected if present; "false"/"none" disables)
  SANDBOX_CA_CERT_FILE    Host root CA bundle mounted :ro inside sandboxes ("false"/"none" disables)
  SANDBOX_MEMORY          Container memory limit (default: 2g)
  SANDBOX_CPUS            Container CPU limit (default: 1)
  SANDBOX_PIDS_LIMIT      Container PIDs limit (default: 256)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --build)
      FORCE_BUILD=1
      shift
      ;;
    --build-sandbox)
      BUILD_SANDBOX=1
      shift
      ;;
    -h|--help)
      print_usage
      exit 0
      ;;
    *)
      echo "[Web-Terminal] Unknown option: $1" >&2
      echo "Run './start.sh --help' for usage." >&2
      exit 1
      ;;
  esac
done

# Ensure user tool paths are available (matching systemd service environment)
for _bin_dir in "${HOME:-}/.local/bin" "${HOME:-}/.cargo/bin"; do
  if [ -n "${HOME:-}" ] && [ -d "$_bin_dir" ]; then
    case ":$PATH:" in
      *":$_bin_dir:"*) ;;
      *) PATH="$_bin_dir:$PATH" ;;
    esac
  fi
done
export PATH

# Load optional .env file safely without overriding already-set environment variables
if [ -f "$SCRIPT_DIR/.env" ]; then
  while IFS= read -r _line || [ -n "$_line" ]; do
    _line="${_line%$'\r'}"
    case "$_line" in
      ''|'#'*) continue ;;
    esac
    _line="${_line#export }"
    if [[ "$_line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      _key="${BASH_REMATCH[1]}"
      _val="${BASH_REMATCH[2]}"
      if [ -z "${!_key+x}" ]; then
        if [[ "$_val" =~ ^\"(.*)\"$ ]]; then
          _val="${BASH_REMATCH[1]}"
        elif [[ "$_val" =~ ^\'(.*)\'$ ]]; then
          _val="${BASH_REMATCH[1]}"
        fi
        export "$_key=$_val"
      fi
    fi
  done < "$SCRIPT_DIR/.env"
fi

# Sensible runtime defaults (respect explicit empty MONGODB_URI="" to disable MongoDB)
export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-3080}"
export NODE_ENV="${NODE_ENV:-production}"
export MONGODB_URI="${MONGODB_URI-mongodb://127.0.0.1:27017}"
export MONGODB_DB="${MONGODB_DB:-web_terminal}"
export SANDBOX_MEMORY="${SANDBOX_MEMORY:-2g}"
export SANDBOX_CPUS="${SANDBOX_CPUS:-1}"
export SANDBOX_PIDS_LIMIT="${SANDBOX_PIDS_LIMIT:-256}"

# Optional: build the custom Docker sandbox image before resolving SANDBOX_IMAGE
if [ "$BUILD_SANDBOX" -eq 1 ]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "[Web-Terminal] Error: 'docker' is required for --build-sandbox." >&2
    exit 1
  fi
  if [ ! -f "$SCRIPT_DIR/deploy/Dockerfile.sandbox" ]; then
    echo "[Web-Terminal] Error: deploy/Dockerfile.sandbox not found." >&2
    exit 1
  fi
  _target_image="${SANDBOX_IMAGE:-web-terminal-sandbox:latest}"
  echo "[Web-Terminal] Building Docker sandbox image '${_target_image}'..."
  docker build -t "$_target_image" -f "$SCRIPT_DIR/deploy/Dockerfile.sandbox" "$SCRIPT_DIR/deploy"
fi

# Smart SANDBOX_IMAGE default: prefer built web-terminal-sandbox:latest if available
if [ -z "${SANDBOX_IMAGE:-}" ]; then
  if command -v docker >/dev/null 2>&1 && docker image inspect web-terminal-sandbox:latest >/dev/null 2>&1; then
    export SANDBOX_IMAGE="web-terminal-sandbox:latest"
  else
    export SANDBOX_IMAGE="ubuntu:24.04"
  fi
else
  export SANDBOX_IMAGE
fi

# Smart SANDBOX_AGY_BIN default: auto-detect if unset (respect explicit false/none/"")
if [ -z "${SANDBOX_AGY_BIN+x}" ]; then
  if [ -n "${HOME:-}" ] && [ -x "$HOME/.local/bin/agy" ]; then
    export SANDBOX_AGY_BIN="$HOME/.local/bin/agy"
  elif [ -x "/usr/local/bin/agy" ]; then
    export SANDBOX_AGY_BIN="/usr/local/bin/agy"
  fi
else
  export SANDBOX_AGY_BIN
fi

if [ ! -d "node_modules" ]; then
  echo "[Web-Terminal] Installing root dependencies..."
  npm install
fi

if [ -f "client/package.json" ] && { [ "$FORCE_BUILD" -eq 1 ] || [ ! -d "client/dist" ]; }; then
  echo "[Web-Terminal] Building frontend client..."
  if [ ! -d "client/node_modules" ]; then
    npm --prefix client install
  fi
  npm --prefix client run build
fi

echo "[Web-Terminal] Starting server on http://${HOST}:${PORT} (sandbox image: ${SANDBOX_IMAGE}) ..."
exec node server/index.js
