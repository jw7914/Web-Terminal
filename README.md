# Web-Terminal

A self-hosted, DigitalOcean-inspired web terminal control panel built with Node.js, Express, `ws`, `node-pty`, React, Tailwind CSS, and `xterm.js`. Access real interactive Linux shells and live host telemetry from any browser over your local network, VPN (such as Tailscale or WireGuard), or an HTTPS reverse proxy.

## Features

- **Real Interactive Shells (`node-pty`)** — Full Linux PTY sessions over WebSockets with automatic terminal resize, 30-second keepalive heartbeats, and clean reconnect handling.
- **Collapsible Telemetry Sidebar** — DigitalOcean-inspired sidebar showing live CPU, RAM, disk, and load average metrics alongside host OS and network details.
- **Dark Console Top Bar** — Clean dark charcoal chrome (`#1b2028`) with a sidebar toggle, quick Keys helper menu, and fullscreen mode.
- **Multi-Session Tabs & Split Pane** — Run multiple independent terminal sessions in tabs and view two sessions side by side in split-pane mode.
- **`tmux` Session Attach** — Discover existing `tmux` sessions on the machine and attach to them in one click.
- **128 KB Scrollback Persistence** — Server-side ring buffer replays up to 128 KB of recent terminal output across browser reloads and reconnects.
- **Terminal Themes & Font Sizing** — Customize color themes and adjust font size directly in the UI.
- **In-Terminal Search** — Search live scrollback output inside any terminal pane.
- **Transcript `.txt` Export** — Download ANSI-stripped plain-text transcripts of any session.
- **Optional Token Auth** — Protect `/api/*` and `/ws/*` endpoints with a shared bearer or query token (`TERMINAL_GUI_TOKEN`).

## Quick Start — Docker Compose

The fastest way to try Web-Terminal is with Docker and Docker Compose:

```bash
git clone https://github.com/jw7914/Web-Terminal.git
cd Web-Terminal
docker compose up -d --build
```

Then open `http://localhost:3080` in your browser.

To customize the published port or enable token authentication:

```bash
PORT=3081 TERMINAL_GUI_TOKEN=change-me docker compose up -d --build
```

> **Container Shells vs. Host Shells:** Running via Docker Compose spawns isolated **container shells** inside the Debian `bookworm-slim` runtime image (as the non-root `node` user with `bash`, `tmux`, `git`, `curl`, `nano`, `vim-tiny`, `procps`, and `iproute2`). Persistent `/app/data` is stored in the `web-terminal-data` Docker volume, and you can uncomment the workspace bind mount in [docker-compose.yml](./docker-compose.yml) to expose a host directory inside the container. If you want shells directly on your host machine, run Web-Terminal locally with Node.js (below).

## Running Locally (Node.js)

Requires **Node.js 20+** (Node.js 24 LTS recommended) and build tools (`python3`, `make`, `g++`) for compiling `node-pty` on Linux.

```bash
git clone https://github.com/jw7914/Web-Terminal.git
cd Web-Terminal

npm install
npm --prefix client install
npm run build
npm start
```

Or use the included helper script, which installs dependencies, builds the frontend if needed, and starts the server:

```bash
./start.sh
```

By default, Web-Terminal listens on `http://0.0.0.0:3080` (accessible locally at `http://127.0.0.1:3080` or from your LAN/VPN at `http://<your-host-ip>:3080`).

### Development & Tests

Run the backend with auto-reload:

```bash
npm run dev
```

Run the Vite frontend dev server (proxies `/api` and `/ws` to `http://127.0.0.1:3080`):

```bash
npm --prefix client run dev
```

Run the backend test suite:

```bash
npm test
```

## Reverse Proxy & HTTPS (Caddy / Tailscale / LAN)

When running on a local network or private mesh VPN (such as Tailscale or WireGuard), you can access Web-Terminal directly at:

```text
http://<your-host-ip>:3080
```

To publish it behind HTTPS with automatic TLS certificates and WebSocket support, place a reverse proxy in front of port `3080`. Example `Caddyfile` for [Caddy](https://caddyserver.com/):

```caddyfile
terminal.example.com {
    reverse_proxy 127.0.0.1:3080
}
```

Caddy automatically upgrades WebSocket connections (`/ws/terminal/:id`) and sets `X-Forwarded-*` headers. If your reverse proxy runs on a different machine on your LAN or VPN, replace `127.0.0.1:3080` with `<your-host-ip>:3080`.

## Optional `systemd --user` Service

To keep a host-level installation running automatically in the background across logins and reboots on Linux, use the template unit file at [deploy/terminal-gui.service](./deploy/terminal-gui.service).

1. Clone the repository to `~/Web-Terminal` (or edit `WorkingDirectory` and `ExecStart` in the copied unit file to match `/path/to/Web-Terminal`):

   ```bash
   mkdir -p ~/.config/systemd/user
   cp deploy/terminal-gui.service ~/.config/systemd/user/terminal-gui.service
   ```

2. Reload systemd, enable, and start the service:

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now terminal-gui.service
   ```

3. *(Optional)* Enable lingering so the user service stays running after logout and starts automatically on boot:

   ```bash
   loginctl enable-linger "$USER"
   ```

4. Check status and logs:

   ```bash
   systemctl --user status terminal-gui.service
   journalctl --user -u terminal-gui.service -f
   ```

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Network interface to bind the HTTP/WebSocket server (`127.0.0.1` to restrict to localhost only) |
| `PORT` | `3080` | Listening port for the HTTP/WebSocket server |
| `TERMINAL_GUI_TOKEN` | *(disabled)* | Optional shared auth token accepted via `Authorization: Bearer <token>` or `?token=<token>` for `/api/*` and `/ws/*` |
| `SHELL` | System `$SHELL` (fallback `/bin/bash`, `/bin/sh`) | Default shell executable spawned for new PTY sessions |

## Security Note

Web-Terminal provides **direct interactive shell access** to the host (when run natively) or container (when run in Docker). It is designed for **local networks and private VPNs** such as Tailscale or WireGuard:

- Do **not** expose an unauthenticated instance directly to the public internet.
- If you expose Web-Terminal beyond localhost, always set a strong `TERMINAL_GUI_TOKEN` and terminate TLS through an HTTPS reverse proxy (e.g. Caddy, Nginx, or Traefik), ideally behind an identity proxy or VPN.
- When running behind a local reverse proxy on the same machine, consider setting `HOST=127.0.0.1` so port `3080` is not directly reachable on external interfaces.

## API Overview

- `GET /api/health` — Server health and uptime
- `GET /api/system` — Host OS, IP addresses, CPU, memory, disk, and load metrics
- `GET /api/sessions` — List active and exited PTY sessions
- `POST /api/sessions` — Create a new shell or `tmux`-attached PTY session
- `PATCH /api/sessions/:id` — Rename a session
- `DELETE /api/sessions/:id` — Terminate PTY and remove session
- `GET /api/sessions/:id/transcript` — Download ANSI-stripped session scrollback (`.txt`)
- `GET /api/tmux` — Discover existing `tmux` sessions
- `WS /ws/terminal/:id` — Interactive JSON WebSocket PTY bridge (`ready`, `history`, `output`, `exit`, `pong`, `error` / `input`, `resize`, `ping`, `clear`)
