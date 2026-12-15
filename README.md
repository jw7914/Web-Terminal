# Web-Terminal

A self-hosted, DigitalOcean-inspired web terminal control panel built with Node.js, Express, `ws`, `node-pty`, React, Tailwind CSS, and `xterm.js`. Access real interactive Linux shells and live host telemetry from any browser over your local network, VPN (such as Tailscale or WireGuard), or an HTTPS reverse proxy.

## Features

- **Real Interactive Shells (`node-pty`)** — Full Linux PTY sessions over WebSockets with automatic terminal resize, 30-second keepalive heartbeats, and clean reconnect handling.
- **Collapsible Telemetry Sidebar** — DigitalOcean-inspired sidebar (`Alt+B` or `Ctrl+Shift+B`) showing live CPU, RAM, disk, and load average metrics alongside host OS and network details.
- **Decluttered Dark Console Top Bar** — Clean dark charcoal chrome (`#1b2028`) with a sidebar toggle, drag-to-reorder session tabs, compact latency status pill, **Layouts** menu, a unified **More (`⋯`)** tools menu (Search, Paste, Copy, Jump to Bottom, Clear, Fullscreen, and tappable 3×2 Control Keys), and a right-aligned **Terminal / Files / Diffs / Split** workspace switcher.
- **Quick Service Switcher (Flame UI)** — Optional collapsible **Services** card in the left telemetry sidebar wired to a Flame UI instance (`FLAME_API_URL`), showing pinned homelab services with live online/degraded/offline health dots, latency tooltips, `Current` host badge, automatic background refresh, and a direct link to the Flame dashboard.
- **Tmux-Style Multi-Pane Terminal Splits & Drag-and-Drop** — Arbitrarily nest horizontal and vertical terminal splits (up to **8 live panes**), apply 6 one-click layout presets (`Single`, `2 Columns`, `2 Rows`, `3 Columns`, `Main + Stack`, `2×2 Grid`), drag any session tab, sidebar item, or pane header onto any pane's **Left / Right / Top / Bottom / Center** drop zone, resize any divider (`15%–85%`, double-click to reset `50/50`), equalize splits proportionally, zoom/unzoom any pane non-destructively, persist layouts in `localStorage`, and drive everything with keyboard shortcuts (`Alt+Shift+D/S/Z/E`, `Alt+Arrow*`).
- **Files & Diffs Explorer (`git` & `jj`)** — Browse host directories with breadcrumbs, filename filtering, hidden-file toggling, syntax-highlighted inline code editing with pre-save format verification, syntax linting (JSON, JS/TS/TSX, Bash, Python, TOML, YAML, XML/SVG, CSS), pre-save diff preview, and conflict detection, rendered Markdown preview, sandboxed Image/SVG preview, **native HTML5 audio & video media playback** (HTTP `206 Partial Content` Range streaming, `0.5×–2×` playback speed, one-click download), and live `tail -f` log streaming; traverse working-tree changes or commit history across `git` and Jujutsu (`jj`) repos in Unified or Side-by-Side diff modes with interactive stage/unstage/hunk/discard/branch/commit/pull/push actions and keyboard shortcuts.
- **Resizable Terminal + Files/Diffs Split Pane** — Keep a live interactive shell on the left and the Files or Diffs explorer on the right with a draggable divider (`25%–75%`) and instant one-click expand/close.
- **URL-Stateful Navigation** — Keeps your active workspace state (`?view`, `?split`, `?session`, `?path`, `?file`, `?ref`, `?diff`) synced to the browser URL via `history.replaceState` with `popstate` support so page reloads and bookmarked/shared links restore your exact view, file, or diff while preserving auth/invite parameters.
- **Mobile Experience & Docked Touch Keybar** — Compact responsive top bar, a docked two-row **Touch Keybar** (enabled by default on mobile `< 768px`, collapsible to a subtle `Keys` pill, and toggleable on any device from the **More (`⋯`)** menu) featuring focus-preserving `Esc`, `Tab`, `⇧Tab`, `^C`, press-and-hold auto-repeat **Arrow keys (`←`/`↓`/`↑`/`→`)**, `↵ LF` newline, and an **`agy`** quick strip (`Alt+S`, `^O`, `^R`, `^L`, `^D`, `^Z`, `/swarm`, `/plan`, `/compact`, `/model`, `/artifact`), plus a floating **Bottom** jump-to-bottom pill whenever you scroll up.
- **MongoDB Session Persistence** — Persists terminal sessions (names, working directories, scrollback history, tab order, and exited status) to MongoDB so sessions automatically restore across server restarts, with graceful in-memory fallback when MongoDB is unavailable.
- **128 KB Scrollback Persistence** — Server-side ring buffer replays up to 128 KB of recent terminal output across browser reloads, reconnects, and server restarts.
- **Terminal Themes & Font Sizing** — Customize color themes and adjust font size directly in the UI.
- **In-Terminal Search** — Search live scrollback output inside any terminal pane (`Ctrl+Shift+F`).
- **Transcript `.txt` Export** — Download ANSI-stripped plain-text transcripts of any session.
- **Passkey Authentication & Unified Users & Passkeys Modal (WebAuthn / FIDO2)** — Mandatory passkey sign-in enabled by default with signed `HttpOnly` session cookies (`wt_session`), a unified single-pane **Users & Passkeys** modal, role-based multi-user accounts (`admin` vs. Docker-sandboxed `member`), direct passkey-to-sandbox registration, shareable friend invite links & codes, and CLI lockout recovery.
- **Isolated Docker OS Sandbox for Members** — Non-admin `member` accounts run inside hardened, resource-limited Docker containers (`--cap-drop=ALL`, `no-new-privileges`, memory/CPU/PID limits) with optional `:ro` host CA certificates (`SANDBOX_CA_CERT_FILE`) and `:ro` `agy` binary sharing (`SANDBOX_AGY_BIN`), private MongoDB-backed sessions, a workspace-jailed Files explorer, automatic container shutdown on passkey revocation/reset/reconciliation, and zero access to host telemetry, Flame services, or host-side `git`/`jj` execution.
- **Optional Automation Token Auth** — Also supports a shared bearer or query token (`TERMINAL_GUI_TOKEN`) for scripts and automated tooling.

## Screenshots & Usage Guide

### 1. Terminal Console & Live Telemetry

The main **Terminal** workspace pairs live `xterm.js` shells with a collapsible DigitalOcean-inspired host telemetry sidebar (toggle anytime with `Alt+B` or `Ctrl+Shift+B` without colliding with `tmux`'s `Ctrl+B`). Drag session tabs in the top bar or sidebar to reorder them, switch themes or font sizes from the sidebar footer, search scrollback with `Ctrl+Shift+F`, and export clean `.txt` transcripts.

![Terminal Console with telemetry sidebar and session tabs](./docs/screenshots/terminal-console.png)

### 2. Quick Service Switcher (Flame UI)

When `FLAME_API_URL` is configured, a collapsible **Services** card appears directly inside the left telemetry sidebar below Active Sessions. It lists your pinned Flame UI homelab apps with live `online`/`degraded`/`offline` status dots, latency tooltips, a **Current** badge on the active host, manual & automatic background refresh, and an external link icon to open the Flame dashboard.

![Telemetry sidebar with inline Flame Services card and live health indicators](./docs/screenshots/service-switcher.png)

### 3. Tmux-Style Multi-Pane Splits & Drag-and-Drop

Split your terminal workspace recursively into up to **8 live nested panes** with full `localStorage` layout persistence:

- **One-click Layout Presets & Pane Actions**: Open the **Layouts** menu in the top bar to switch between **Single Pane**, **2 Columns**, **2 Rows**, **3 Columns**, **Main + Stack (`1 | 2/3`)**, and **2×2 Grid**, run **Equalize Splits** for proportional sizing, or toggle **Zoom Pane** (non-destructively maximizes the focused pane while keeping your split tree intact).
- **Per-Pane Headers & Drag-and-Drop**: Every pane header displays its index (`#1`, `#2`, `#3`…), quick **Split Right**, **Split Down**, **Zoom/Unzoom**, and **Close** buttons, plus a draggable grip handle. Drag any session tab, sidebar item, or pane header onto any pane's **Left / Right / Top / Bottom** edge to split that pane, or onto its **Center** to **Open Here** or **Swap Panes**.
- **Resizable Dividers & Keyboard Shortcuts**: Drag any horizontal or vertical divider (`15%–85%`, double-click to reset `50/50`, or use arrows/`Home`/`0`), and navigate or split from the keyboard without colliding with `tmux`'s `Ctrl+B`:
  - `Alt+Shift+D` — Split focused pane right
  - `Alt+Shift+S` — Split focused pane down
  - `Alt+Shift+Z` — Zoom / unzoom focused pane
  - `Alt+Shift+E` — Equalize all split ratios proportionally
  - `Alt+ArrowLeft / Right / Up / Down` — Move focus spatially across panes

![Tmux-style 3-pane Main + Stack nested terminal split layout](./docs/screenshots/drag-drop-terminal-split.png)

### 4. Files Explorer & Syntax-Highlighted Viewer

Click **Files** in the top-right workspace switcher to inspect directories and source files on the host. Use the editable path bar, clickable breadcrumbs, or **Sync CWD** to jump straight to your active shell's working directory. Filter filenames live, toggle hidden dotfiles, view syntax-highlighted source with line numbers and word-wrap, preview images and sandboxed SVGs (`Fit` / `100%`), copy file paths/contents, or click **Open Diffs** when a `git`/`jj` repository is detected.

![Files Explorer browsing repository directories and syntax-highlighted code](./docs/screenshots/files-explorer.png)

### 5. Inline Code Editor, Pre-Save Linting & Diff Preview

Click **Edit** on any text file to make quick fixes directly in the browser with live syntax highlighting, a synchronized line-number gutter, `Tab` indentation, and `Ctrl+S` / `Cmd+S` atomic saving protected by optimistic-concurrency (`409`) conflict detection. Every save automatically verifies the text format allowlist and runs syntax linting for **JSON, JS/TS/TSX, Bash, Python, TOML, YAML, XML/SVG, and CSS** before writing to disk—you can also click **Lint** on demand, click any reported error (`Line X:Y`) to jump straight to that line, click **Preview Diff** to inspect `+`/`-` hunks before saving, or **Revert** to discard unsaved edits.

![Inline Code Editor with live syntax highlighting and save controls](./docs/screenshots/inline-code-editor.png)

### 6. Markdown Preview

Opening any `.md`, `.mdx`, or `.markdown` file renders a clean dark-mode **Preview** by default — complete with formatted headings, tables, blockquotes, task lists, and syntax-highlighted fenced code blocks with one-click copy. Switch seamlessly between **Preview**, **Source**, and **Edit** from the file viewer header.

![Formatted Markdown Preview inside the Files Explorer](./docs/screenshots/markdown-preview.png)

### 7. Native Audio & Video Media Player

Opening `.mp4`, `.m4v`, `.webm`, `.mov`, `.ogv`, `.mp3`, `.wav`, `.ogg`, `.m4a`, `.flac`, `.aac`, or `.opus` files streams them directly via HTTP `206 Partial Content` Range requests inside a native HTML5 player. View resolution and duration metadata, adjust playback speed (`0.5×`–`2×`), scrub smoothly across the timeline, copy the file path, or click **Download** (`?download=1`).

![Native HTML5 video player streaming WebM with playback speed and download controls](./docs/screenshots/media-preview.png)

### 8. Live Log Tail (`tail -f`) Viewer

Opening `.log` files (or clicking **Tail** on any text file) activates incremental live streaming with automatic file-rotation detection. Severity levels (`ERROR`, `WARN`, `INFO`, `DEBUG`) are color-highlighted automatically, alongside live regex/text line filtering, **Pause / Resume**, **Auto-scroll**, line wrap, clear, and copy controls.

![Live Log Tail viewer with severity highlighting and filter bar](./docs/screenshots/log-tail-viewer.png)

### 9. Diffs Traversal (`git` & `jj`)

Switch to **Diffs** to review uncommitted working-tree edits or browse recent commits from the revision dropdown (`git` and Jujutsu `jj` repositories are auto-detected). Toggle between **Unified** and **Split** diff layouts, filter changed files, copy raw patches, or jump straight to **View Full File**. Navigate diffs quickly from the keyboard:

- `]` or `j` — Next diff hunk
- `[` or `k` — Previous diff hunk
- `n` / `p` — Next / previous changed file

![Diffs Explorer traversing commit hunks with unified diff view](./docs/screenshots/diffs-traversal.png)

### 10. Interactive Git / `jj` Staging, Hunks & Commits

In **Working Tree** mode, manage your repository without leaving the Diffs view: switch or create branches/bookmarks from the top bar, run **Pull** or **Push**, filter diffs by `All | Staged | Unstaged`, **Stage / Unstage / Discard** individual files or individual diff hunks (`Stage Hunk` / `Discard`), and write commit messages directly in the collapsible **Commit Changes** composer (`Ctrl+Enter` / `Cmd+Enter`).

![Interactive Git actions with branch switcher, commit composer, and hunk staging](./docs/screenshots/interactive-git-actions.png)

### 11. Terminal + Files/Diffs Split Pane

Click **Split** in the top-right workspace switcher (or inside the explorer header) to keep a live terminal on the left while browsing files or inspecting diffs on the right. Drag the center divider to resize the split (`25%–75%`, persisted across reloads), double-click the divider to reset to `50/50`, or use the expand/close controls to return to a full-width view.

![Side-by-side Split Pane with live Terminal and Diffs Explorer](./docs/screenshots/split-terminal-explorer.png)

### 12. Unified Users & Passkeys Management

Admins manage all accounts, sandboxes, passkeys, and invites from the single-pane **Users & Passkeys** modal in the sidebar footer. Inspect Docker sandbox readiness and live per-user container status (`Restart`, `Disable`, `Delete`), revoke or reassign passkeys (`Move to Sandboxed User`), directly register a passkey on the current device as either a **New Sandboxed OS User** or **My Admin Account**, and generate single-use **Invite Links & Codes** for friends or additional devices.

![Unified Users and Passkeys modal showing Docker sandbox, accounts, and registration](./docs/screenshots/users-passkeys-modal.png)

### 13. Sandboxed Member Workspace

When a `member` user signs in, their sidebar displays a focused **Sandboxed Container** card (`@username`, live status badge, `/workspace` root) and a personal **Passkeys** button—with zero host telemetry, zero Flame services, and strict workspace path jailing. Their terminal sessions run directly inside their isolated Docker container.

![Sandboxed member view showing isolated container sidebar and workspace terminal](./docs/screenshots/sandboxed-member-view.png)

### 14. Mobile Experience & Docked Touch Keybar

On phones and narrow viewports, the decluttered top bar keeps session switching and workspace tabs compact while a docked two-row **Touch Keybar** sits directly below the terminal without stealing virtual keyboard focus:

- **Row 1 (Core TUI & Arrows)** — `Esc`, `Tab`, `⇧Tab` (Shift+Tab for `agy` mode cycling), `^C`, press-and-hold auto-repeat **Arrow keys** (`←`, `↓`, `↑`, `→`), and `↵ LF` (insert newline without submitting).
- **Row 2 (`agy` Quick Strip)** — `Alt+S` (Swarm Board), `^O`, `^R`, `^L`, `^D`, `^Z`, plus one-tap slash-command inserts (`/swarm`, `/plan`, `/compact`, `/model`, `/artifact`) and a collapse chevron (collapses to a subtle bottom-left `Keys` pill; toggleable on any device via **More (`⋯`) → Touch Keybar**).
- **Jump to Bottom & Quick Tools** — Scrolling up through terminal output reveals a floating **Bottom** pill cleanly above the keybar, and the **More (`⋯`)** menu provides Search, Paste, Copy, Clear, and Control Keys.

<img src="./docs/screenshots/mobile-view.png" alt="Mobile terminal view with docked Arrows and agy Touch Keybar and floating Bottom pill" width="390" />

### URL-Stateful Navigation

Web-Terminal keeps active workspace state synchronized with the URL query string (via `history.replaceState` with `popstate` support) so reloads, browser back/forward navigation, and shared deep links reopen your exact context:

| Parameter | Values | Purpose |
| --- | --- | --- |
| `view` | `terminal` *(default, omitted)*, `files`, `diffs` | Active workspace mode |
| `split` | `1` | Keeps Terminal + Files/Diffs Split Pane active |
| `session` | `<sessionId>` | Active terminal session ID |
| `path` | `<directory>` | Active Files/Diffs directory path (clamped to `/workspace` for members) |
| `file` | `<path>` | Selected file in Files Explorer or active changed file in Diffs |
| `ref` | `<commit>` | Selected commit revision in Diffs mode |
| `diff` | `split` *(omitted for `unified`)* | Side-by-side vs. unified diff layout |

Auth and invite query parameters (`?token=`, `?invite=`) and URL hashes are preserved untouched, and workspace parameters are cleared automatically on sign-out.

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

## Multi-User & Docker Sandbox

Web-Terminal supports multiple passkey-authenticated user accounts with strict role-based isolation so you can safely share terminal workspaces with friends or teammates without exposing your host machine.

### Roles & Isolation

- **`admin`** — Full host interactive shell access, live host telemetry sidebar, Flame Quick Service Switcher, unrestricted Files & Diffs Explorer (including host `git`/`jj` actions), and the unified **Users & Passkeys** modal.
- **`member`** — Runs inside an isolated per-user Docker container (`--cap-drop=ALL`, `no-new-privileges:true`, CPU/RAM/PID limits) mounted exclusively to their private workspace directory (`<SANDBOX_WORKSPACES_DIR>/<username>` -> `/workspace`). Members get private session lists/WebSockets, a workspace-jailed Files explorer (symlink escapes blocked), and **zero** access to host telemetry, Flame services, `/api/admin/*`, or host-side `git`/`jj` execution (members use `git` inside their container terminal). If Docker is unavailable, member session creation fails closed with `503`.
- **Sandboxed `agy` Sharing (`SANDBOX_AGY_BIN`)** — When `agy` is installed on the host (auto-detected from `~/.local/bin/agy` or `/usr/local/bin/agy`, or set explicitly via `SANDBOX_AGY_BIN`; set `false`/`none` to disable), Web-Terminal bind-mounts **only the single `agy` binary read-only** at `/usr/local/bin/agy:ro` inside each member container. Host `~/.gemini`, `~/.config`, and credentials are **never** mounted (`HOME=/workspace`), so `agy` and any commands it runs remain strictly confined to that friend's `/workspace` inside the container.
- **Host Root CA Bundle (`SANDBOX_CA_CERT_FILE`)** — Auto-detects the host's trusted root CA bundle (`/etc/ssl/certs/ca-certificates.crt` or `/etc/pki/tls/certs/ca-bundle.crt`, overrideable via `SANDBOX_CA_CERT_FILE`, `false`/`none` to disable) and mounts it read-only inside member sandboxes (`SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`) so TLS tools like `curl`, `git`, `node`, `python`, and `agy` work reliably out of the box.
- **Automatic Sandbox Container Lifecycle & Cleanup** — Whenever a member's last passkey is revoked, an account is disabled/deleted, a role is changed, `npm run auth:reset` is executed, or the server reconciles orphaned `wt-sandbox-*` containers at startup, Web-Terminal automatically terminates active PTY sessions and stops/removes the corresponding Docker container cleanly while preserving workspace files unless deleted.

### Unified Users & Passkeys Modal (Direct Registration & Invites)

Admins can open the unified **Users & Passkeys** modal from the sidebar footer to manage accounts, sandboxes, passkeys, and invites in one place:

- **Direct Passkey-to-Sandbox Registration**: Under **Register Passkey (This Device)**, choose **New Sandboxed OS User** to create a brand-new Docker-sandboxed member account with a passkey on the spot (staying signed in as Admin), or choose **My Admin Account** to enroll another admin passkey.
- **Move Passkey to Sandboxed User**: Click **Move to Sandboxed User** next to any non-primary admin passkey to spin it off into its own isolated `member` account without needing the CLI.
- **Shareable Invite Links & Codes**: Create a friend invite (`member` or `admin`) or a personal device invite. Each invite provides **both**:
  - **Shareable Invite Link** — `https://terminal.example.com/invite/XXXX-XXXX-XXXX-XXXX` (or `/?invite=XXXX-XXXX-XXXX-XXXX`), which automatically previews the target account & role and pre-fills the registration form when opened.
  - **Manual Invite Code** — `XXXX-XXXX-XXXX-XXXX`, which can be entered manually on the sign-in screen under **Have an invite code? Register this device**.

Admins can also disable/enable accounts, change roles, restart a member's sandbox container, revoke any user's passkeys, or revoke pending invites from the same modal.

### Migrating an Existing Passkey to a New User

If a friend previously registered a passkey on a single-user installation, reassign that passkey to its own isolated `member` account via the CLI:

```bash
# 1. Inspect existing passkey IDs
npm run auth:status

# 2. Assign the passkey to a new member account
node server/authCli.js assign-passkey <passkeyId> <username> --role member --display-name "<Name>"
```

### One-Time Host Docker Setup

To enable Docker sandboxing for `member` accounts on a native Linux installation:

1. Grant the host user running `terminal-gui.service` access to the Docker socket and refresh the group membership (log out/in or reboot), then restart the service:

   ```bash
   sudo usermod -aG docker "$USER"
   # After refreshing your session/groups:
   systemctl --user restart terminal-gui.service
   ```

2. *(Optional)* Build the included developer-ready sandbox image (pre-installed with `bash`, `git`, `curl`, `nano`, `vim`, `python3`, `ripgrep`, `jq`, and common CLI tools) instead of using the default `ubuntu:24.04` image:

   ```bash
   docker build -f deploy/Dockerfile.sandbox -t web-terminal-sandbox:latest deploy/
   ```

   Then set `SANDBOX_IMAGE=web-terminal-sandbox:latest` in your environment or `~/.config/systemd/user/terminal-gui.service`.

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
| `DATA_DIR` | `./data` | Directory where `auth.json` and `.setup-code` are stored |
| `AUTH_REQUIRED` | `true` | Require Passkey (WebAuthn) authentication for `/api/*` and `/ws/*` (set to `false` to disable) |
| `AUTH_RP_ID` | *(derived from request host)* | Override WebAuthn Relying Party ID (domain name, e.g. `terminal.example.com`) |
| `AUTH_ORIGIN` | *(derived from `X-Forwarded-Proto` + host)* | Override expected WebAuthn origin URL (e.g. `https://terminal.example.com`) |
| `AUTH_SETUP_TOKEN` | *(auto-generated)* | Optional fixed initial bootstrap setup code (used only when zero passkeys are registered) |
| `AUTH_SESSION_DAYS` | `7` | Signed `wt_session` cookie lifetime in days |
| `TERMINAL_GUI_TOKEN` | *(disabled)* | Optional shared auth token accepted via `Authorization: Bearer <token>` or `?token=<token>` for scripts/automation |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017` | MongoDB connection URI for persistent terminal sessions (`false`/`none` to disable and use in-memory only) |
| `MONGODB_DB` | `web_terminal` | MongoDB database name used to store persisted terminal sessions (`sessions` collection) |
| `FLAME_API_URL` | *(disabled)* | Optional Flame UI base URL (e.g. `http://127.0.0.1:5005`) to enable the sidebar Services card |
| `FLAME_DASHBOARD_URL` | *(unset)* | Optional public Flame UI URL (e.g. `https://start.example.com`) linked in the sidebar Services card header |
| `SANDBOX_IMAGE` | `ubuntu:24.04` | Docker image used for isolated `member` terminal sandboxes (e.g. `web-terminal-sandbox:latest` built from `deploy/Dockerfile.sandbox`) |
| `SANDBOX_WORKSPACES_DIR` | `<DATA_DIR>/workspaces` | Host directory where per-user member workspaces (`<username>/`) are stored and bind-mounted to `/workspace` |
| `SANDBOX_MEMORY` | `2g` | Docker memory limit (`--memory`) per member sandbox container |
| `SANDBOX_CPUS` | `1` | Docker CPU quota (`--cpus`) per member sandbox container |
| `SANDBOX_PIDS_LIMIT` | `256` | Maximum process/thread limit (`--pids-limit`) per member sandbox container |
| `SANDBOX_AGY_BIN` | *(auto-detect `~/.local/bin/agy`)* | Host `agy` binary bind-mounted read-only at `/usr/local/bin/agy:ro` inside member sandboxes (`false`/`none` to disable; host `~/.gemini` is never mounted) |
| `SANDBOX_CA_CERT_FILE` | *(auto-detect system CA bundle)* | Host root CA bundle (e.g. `/etc/ssl/certs/ca-certificates.crt`) bind-mounted read-only into member sandboxes for outbound TLS (`false`/`none` to disable) |
| `SHELL` | System `$SHELL` (fallback `/bin/bash`, `/bin/sh`) | Default shell executable spawned for new PTY sessions |

## Security Note

Web-Terminal provides **direct interactive shell access** to the host (when run natively) or container (when run in Docker).

- Keep `AUTH_REQUIRED=true` (the default) whenever Web-Terminal is reachable beyond `localhost`.
- Always terminate TLS through an HTTPS reverse proxy (e.g. Caddy, Nginx, or Traefik) on a domain name so WebAuthn passkeys and `Secure` session cookies are enforced end-to-end.
- Revoking a passkey in the **Passkeys** modal (or running `npm run auth:reset`) immediately invalidates all active session cookies issued for that passkey.
- When running behind a local reverse proxy on the same machine, consider setting `HOST=127.0.0.1` so port `3080` is not directly reachable on external interfaces.

## API Overview

- `GET /api/health` — Public server health and uptime
- `GET /api/auth/status` — Public auth status, multi-user flag, RP ID/origin info, and passkey presence
- `GET /api/auth/invite-preview` — Public preview of a pending invite code/link (`?code=...`) returning target username, role, and expiry
- `POST /api/auth/register/options` & `POST /api/auth/register/verify` — WebAuthn passkey registration (requires setup/invite code or active session)
- `POST /api/auth/login/options` & `POST /api/auth/login/verify` — WebAuthn passkey authentication
- `POST /api/auth/logout` — Clear session cookie
- `GET /api/auth/passkeys` & `DELETE /api/auth/passkeys/:id` — List or revoke your registered passkeys (protected)
- `POST /api/auth/invite` — Generate a 15-minute single-use device invite code & link for your account (protected)
- `GET /api/admin/users` — List all users, passkey counts, sandbox container status, and active invites (admin only)
- `POST /api/admin/invites` & `DELETE /api/admin/invites/:id` — Create or revoke single-use user invite codes & shareable invite links (admin only)
- `PATCH /api/admin/users/:id` & `DELETE /api/admin/users/:id` — Update a user's role or disabled state (immediately terminates live sessions & stops sandbox on disable or role change) or delete a user account (admin only)
- `POST /api/admin/users/:id/sandbox/restart` — Restart a member's isolated Docker sandbox container (admin only)
- `POST /api/admin/passkeys/:id/assign` — Reassign an existing passkey to a new or existing sandboxed user account (admin only)
- `DELETE /api/admin/passkeys/:id` — Revoke any user's passkey, automatically terminating sessions and stopping the member sandbox if no passkeys remain (admin only)
- `GET /api/system` — Host OS, IP addresses, CPU, memory, disk, and load metrics (protected)
- `GET /api/services` — Discover homelab services & live health status from Flame UI when `FLAME_API_URL` is configured (`?refresh=1` to bypass cache) (protected)
- `GET /api/sessions` — List active and exited PTY sessions (protected)
- `POST /api/sessions` — Create a new shell or `tmux`-attached PTY session (protected)
- `PUT /api/sessions/reorder` — Persist custom session tab order (protected)
- `PATCH /api/sessions/:id` — Rename a session (protected)
- `DELETE /api/sessions/:id` — Terminate PTY and remove session (protected)
- `GET /api/sessions/:id/transcript` — Download ANSI-stripped session scrollback `.txt` (protected)
- `GET /api/tmux` — Discover existing `tmux` sessions (protected)
- `GET /api/files/list` — List directory contents, parent path, and VCS repo metadata (`?path=...&showHidden=true`) (protected)
- `GET /api/files/read` — Read text file contents with language hint, `mtimeMs`, binary detection, and size limit (`?path=...&maxBytes=...`) (protected)
- `POST /api/files/lint` — Verify file format allowlist and run syntax linting (JSON, JS/TS/TSX, Bash, Python, TOML, YAML, XML/SVG, CSS) on candidate content (protected)
- `PUT /api/files/write` — Validate format & syntax (returns `400` on disallowed format, `422` on lint failure unless `skipLint: true`), then atomically save with optional `expectedMtimeMs` optimistic-concurrency (`409`) check (protected)
- `POST /api/files/preview-diff` — Compute structured unified diff preview for unsaved edits before saving (protected)
- `GET /api/files/raw` — Stream image/SVG previews (with `nosniff` and strict SVG `Content-Security-Policy` sandboxing) and audio/video files with HTTP `206 Partial Content` Range seeking (`?path=...&download=1` for attachment download) (protected)
- `GET /api/files/tail` — Incremental `tail -f` log reader with byte offset tracking and rotation/truncation reset (`?path=...&offset=...&lines=...`) (protected)
- `GET /api/diffs/summary` — Detect `git`/`jj` repository, list recent commits, and summarize changed files for working tree or a revision (`?path=...&ref=...&limit=...`) (protected)
- `GET /api/diffs/file` — Fetch parsed diff hunks and raw unified diff for a repo-relative file (`?path=...&file=...&ref=...&context=3&scope=all|staged|unstaged`) (protected)
- `GET /api/vcs/branches` & `POST /api/vcs/{stage,unstage,hunk,discard,branch,commit,pull,push}` — Interactive `git` / `jj` repository actions (protected)
- `WS /ws/terminal/:id` — Interactive JSON WebSocket PTY bridge (protected; rejects unauthenticated upgrades with `401`)
