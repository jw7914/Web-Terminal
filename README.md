# Web-Terminal

A DigitalOcean-inspired web terminal control panel for local and Tailscale access, powered by Node.js, Express, `ws`, `node-pty`, and a React + Tailwind CSS + `xterm.js` frontend.

## Highlights

- **Collapsible Telemetry Sidebar** — Live host OS, Tailscale & local IPs, CPU, memory, disk, and load average metrics alongside one-click `tmux` session discovery and attach.
- **Dark Console Chrome** — Dark charcoal top bar (`#1b2028`) with a single sidebar toggle, multi-session tabs, split-pane terminal view, inline search, Keys helper menu, ANSI-stripped transcript download, and fullscreen mode.
- **Real Linux PTYs over WebSockets** — Full interactive shells (`bash` / `tmux`) via `node-pty` with automatic resize, scrollback replay on reconnect, and 30s WebSocket keepalive heartbeats for reverse proxies and Tailscale NATs.
- **Flexible Deployment** — Run directly on the host with `systemd --user` behind Caddy (`https://terminal.jw7914.com`) or in an isolated container via Docker / Docker Compose.

## Quick Start

```bash
cd /home/jasonwu3/terminal-gui
./start.sh
```

Or run manually:

```bash
npm install
npm --prefix client install
npm run build
npm start
```

## Accessing the Console

By default the server binds to `0.0.0.0:3080`:

- **Published (Caddy HTTPS):** `https://terminal.jw7914.com`
- **Local:** `http://127.0.0.1:3080`
- **Tailscale:** `http://100.115.5.21:3080`

## Persistent Service (`systemd --user`)

A user-level systemd unit template is provided at [deploy/terminal-gui.service](./deploy/terminal-gui.service) and installed at `~/.config/systemd/user/terminal-gui.service` (with lingering enabled so it survives logout and reboot):

```bash
systemctl --user status terminal-gui.service
systemctl --user restart terminal-gui.service
journalctl --user -u terminal-gui.service -f
```

## Docker / Docker Compose

Build and run Web-Terminal in a container using the multi-stage [Dockerfile](./Dockerfile) and [docker-compose.yml](./docker-compose.yml):

```bash
docker compose up -d --build
```

Customize the published host port or enable token authentication via environment variables:

```bash
PORT=3081 TERMINAL_GUI_TOKEN=change-me docker compose up -d --build
```

> **Note:** Running inside Docker spawns isolated **container shells** (as the non-root `node` user in Debian bookworm-slim, with `bash`, `tmux`, `git`, `curl`, `nano`, `vim-tiny`, `procps`, and `iproute2`), whereas the `systemd --user` service (`terminal-gui.service`) runs shells directly on the host (`delljason`). Persistent `/app/data` is stored in the `termocean-data` volume; uncomment the workspace bind mount in `docker-compose.yml` to expose a host directory inside container shells.

## Configuration (Environment Variables)

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Interface to bind HTTP/WebSocket server |
| `PORT` | `3080` | Listening port |
| `TERMINAL_GUI_TOKEN` | *(disabled)* | Optional shared bearer/query token (`Authorization: Bearer <token>` or `?token=<token>`) for `/api/*` and `/ws/*` |

## Development

Run the backend with file watching:

```bash
npm run dev
```

Run the Vite frontend dev server (proxies `/api` and `/ws` to `127.0.0.1:3080`):

```bash
npm --prefix client run dev
```

Run backend automated tests:

```bash
npm test
```

## API Overview

- `GET /api/health` — Server health & uptime
- `GET /api/system` — Host OS, Tailscale IP, CPU, memory, disk, and load metrics
- `GET /api/sessions` — List active & exited PTY sessions
- `POST /api/sessions` — Create a new shell or `tmux`-attached PTY session
- `PATCH /api/sessions/:id` — Rename a session
- `DELETE /api/sessions/:id` — Kill PTY and remove session
- `GET /api/sessions/:id/transcript` — Download ANSI-stripped session scrollback (`.txt`)
- `GET /api/tmux` — Discover existing `tmux` sessions
- `WS /ws/terminal/:id` — Interactive JSON WebSocket PTY bridge (`ready`, `history`, `output`, `exit`, `pong`, `error` / `input`, `resize`, `ping`, `clear`)
