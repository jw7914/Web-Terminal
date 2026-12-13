# Web-Terminal

A self-hosted, DigitalOcean-inspired web terminal control panel built with Node.js, Express, `ws`, `node-pty`, React, Tailwind CSS, and `xterm.js`. Access real interactive Linux shells and live host telemetry from any browser over your local network, VPN (such as Tailscale or WireGuard), or an HTTPS reverse proxy.

## Features

- **Real Interactive Shells (`node-pty`)** — Full Linux PTY sessions over WebSockets with automatic terminal resize, 30-second keepalive heartbeats, and clean reconnect handling.
- **Collapsible Telemetry Sidebar** — DigitalOcean-inspired sidebar showing live CPU, RAM, disk, and load average metrics alongside host OS and network details.
- **Dark Console Top Bar** — Clean dark charcoal chrome (`#1b2028`) with a sidebar toggle, quick Keys helper menu, and fullscreen mode.
- **Multi-Session Tabs & Split Pane** — Run multiple independent terminal sessions in tabs and view two sessions side by side in split-pane mode.
- **MongoDB Session Persistence** — Persists terminal sessions (names, working directories, scrollback history, tab order, and exited status) to MongoDB so sessions automatically restore across server restarts, with graceful in-memory fallback when MongoDB is unavailable.
- **128 KB Scrollback Persistence** — Server-side ring buffer replays up to 128 KB of recent terminal output across browser reloads, reconnects, and server restarts.
- **Terminal Themes & Font Sizing** — Customize color themes and adjust font size directly in the UI.
- **In-Terminal Search** — Search live scrollback output inside any terminal pane.
- **Transcript `.txt` Export** — Download ANSI-stripped plain-text transcripts of any session.
- **Passkey Authentication (WebAuthn / FIDO2)** — Mandatory passkey sign-in enabled by default with signed `HttpOnly` session cookies (`wt_session`), multi-device passkey management, single-use invite codes, and CLI lockout recovery.
- **Optional Automation Token Auth** — Also supports a shared bearer or query token (`TERMINAL_GUI_TOKEN`) for scripts and automated tooling.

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

## Passkey Authentication & Recovery

Web-Terminal protects all `/api/*` and `/ws/terminal/*` endpoints with **Passkey (WebAuthn / FIDO2) authentication** by default (`AUTH_REQUIRED=true`). Credentials and session signing keys are persisted locally in `<DATA_DIR>/auth.json` (`0600` permissions).

> **Browser requirement:** WebAuthn passkeys require a secure context on a domain name (`https://terminal.example.com`) or `http://localhost:<port>`. Accessing over a raw HTTP IP address (e.g. `http://192.168.1.10:3080`) will not allow passkey registration—place an HTTPS reverse proxy such as Caddy in front for remote access.

### First-Time Setup

1. Start Web-Terminal (`npm start` or `docker compose up -d`). When no passkeys are registered yet, the server generates a one-time setup code (format `XXXX-XXXX-XXXX-XXXX`), prints it in the startup logs, and writes it to `data/.setup-code` (`0600`).
2. Read the setup code from logs or the file (or run `npm run auth:setup-code`):

   ```bash
   # Local / systemd
   cat data/.setup-code
   # or: npm run auth:setup-code

   # Docker Compose
   docker compose logs web-terminal
   # or: docker compose exec web-terminal npm run auth:setup-code
   ```

3. Open Web-Terminal in your browser, enter the one-time setup code and an optional device name, and click **Register Passkey**.
4. As soon as your first passkey is registered, `data/.setup-code` is automatically deleted and future visits prompt directly for passkey sign-in.

### Adding Additional Devices

You can enroll additional passkeys (laptop, phone, hardware security key) in two ways:

- **From an already signed-in browser:** Open **Passkeys** in the sidebar footer and either click **Add Passkey (This Device)** or click **Generate Device Invite Code** to create a 15-minute single-use code for another device.
- **From the server CLI:** Generate a 15-minute single-use invite code directly on the host or container:

  ```bash
  # Local
  npm run auth:invite

  # Docker Compose
  docker compose exec web-terminal npm run auth:invite
  ```

  On the new device's sign-in screen, choose **Have an invite code? Register this device**, enter the invite code, and register the passkey.

### Emergency Lockout Recovery

If you lose access to all registered passkeys, reset authentication from the host or container shell. This clears all registered passkeys, immediately invalidates existing session cookies, and generates a fresh bootstrap setup code:

```bash
# Local
npm run auth:reset

# Docker Compose
docker compose exec web-terminal npm run auth:reset
```

To inspect registered passkeys from the CLI without modifying anything:

```bash
npm run auth:status
```

### Disabling Auth (Local / Trusted Dev Only)

To disable mandatory passkey authentication for isolated local development, set `AUTH_REQUIRED=false`:

```bash
AUTH_REQUIRED=false npm start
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
| `DATA_DIR` | `./data` | Directory where `auth.json`, `.setup-code`, and `snippets.json` are stored |
| `AUTH_REQUIRED` | `true` | Require Passkey (WebAuthn) authentication for `/api/*` and `/ws/*` (set to `false` to disable) |
| `AUTH_RP_ID` | *(derived from request host)* | Override WebAuthn Relying Party ID (domain name, e.g. `terminal.example.com`) |
| `AUTH_ORIGIN` | *(derived from `X-Forwarded-Proto` + host)* | Override expected WebAuthn origin URL (e.g. `https://terminal.example.com`) |
| `AUTH_SETUP_TOKEN` | *(auto-generated)* | Optional fixed initial bootstrap setup code (used only when zero passkeys are registered) |
| `AUTH_SESSION_DAYS` | `7` | Signed `wt_session` cookie lifetime in days |
| `TERMINAL_GUI_TOKEN` | *(disabled)* | Optional shared auth token accepted via `Authorization: Bearer <token>` or `?token=<token>` for scripts/automation |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017` | MongoDB connection URI for persistent terminal sessions (`false`/`none` to disable and use in-memory only) |
| `MONGODB_DB` | `web_terminal` | MongoDB database name used to store persisted terminal sessions (`sessions` collection) |
| `SHELL` | System `$SHELL` (fallback `/bin/bash`, `/bin/sh`) | Default shell executable spawned for new PTY sessions |

## Security Note

Web-Terminal provides **direct interactive shell access** to the host (when run natively) or container (when run in Docker).

- Keep `AUTH_REQUIRED=true` (the default) whenever Web-Terminal is reachable beyond `localhost`.
- Always terminate TLS through an HTTPS reverse proxy (e.g. Caddy, Nginx, or Traefik) on a domain name so WebAuthn passkeys and `Secure` session cookies are enforced end-to-end.
- Revoking a passkey in the **Passkeys** modal (or running `npm run auth:reset`) immediately invalidates all active session cookies issued for that passkey.
- When running behind a local reverse proxy on the same machine, consider setting `HOST=127.0.0.1` so port `3080` is not directly reachable on external interfaces.

## API Overview

- `GET /api/health` — Public server health and uptime
- `GET /api/auth/status` — Public auth status, RP ID/origin info, and passkey presence
- `POST /api/auth/register/options` & `POST /api/auth/register/verify` — WebAuthn passkey registration (requires setup/invite code or active session)
- `POST /api/auth/login/options` & `POST /api/auth/login/verify` — WebAuthn passkey authentication
- `POST /api/auth/logout` — Clear session cookie
- `GET /api/auth/passkeys` & `DELETE /api/auth/passkeys/:id` — List or revoke registered passkeys (protected)
- `POST /api/auth/invite` — Generate a 15-minute single-use device invite code (protected)
- `GET /api/system` — Host OS, IP addresses, CPU, memory, disk, and load metrics (protected)
- `GET /api/sessions` — List active and exited PTY sessions (protected)
- `POST /api/sessions` — Create a new shell or `tmux`-attached PTY session (protected)
- `PUT /api/sessions/reorder` — Persist custom session tab order (protected)
- `PATCH /api/sessions/:id` — Rename a session (protected)
- `DELETE /api/sessions/:id` — Terminate PTY and remove session (protected)
- `GET /api/sessions/:id/transcript` — Download ANSI-stripped session scrollback `.txt` (protected)
- `GET /api/tmux` — Discover existing `tmux` sessions (protected)
- `WS /ws/terminal/:id` — Interactive JSON WebSocket PTY bridge (protected; rejects unauthenticated upgrades with `401`)
