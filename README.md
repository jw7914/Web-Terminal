# TermOcean — Local & Tailscale Web Terminal GUI

A DigitalOcean-style web terminal control panel for local and Tailscale access, powered by Node.js, Express, `ws`, `node-pty`, and a React + xterm.js frontend.

## Quick Start

```bash
cd /home/jasonwu3/terminal-gui
./start.sh
```

Or run manually:

```bash
npm install
npm run build   # builds client/ if present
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

Run backend automated tests:

```bash
npm test
```

## API Overview

- `GET /api/health` — Server health & uptime
- `GET /api/system` — Host OS, Tailscale IP, CPU, memory, disk, and load metrics
- `GET /api/sessions` — List active & exited PTY sessions
- `POST /api/sessions` — Create a new shell or tmux-attached PTY session
- `PATCH /api/sessions/:id` — Rename a session
- `DELETE /api/sessions/:id` — Kill PTY and remove session
- `GET /api/sessions/:id/transcript` — Download ANSI-stripped session scrollback (`.txt`)
- `GET /api/tmux` — Discover existing `tmux` sessions on the host
- `GET /api/snippets` / `POST /api/snippets` / `DELETE /api/snippets/:id` — Manage persisted Quick Snippets (`data/snippets.json`)
- `WS /ws/terminal/:id` — Interactive JSON WebSocket PTY bridge (`ready`, `history`, `output`, `exit`, `pong`, `error` / `input`, `resize`, `ping`, `clear`)
