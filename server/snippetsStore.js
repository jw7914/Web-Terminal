import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_SNIPPETS = [
  {
    id: 'sys-overview',
    name: 'System Overview',
    command: 'uname -a && uptime && free -h && df -h /',
    category: 'System',
    description: 'Kernel, uptime, memory, and root disk usage summary',
    autoRun: true,
  },
  {
    id: 'ts-status',
    name: 'Tailscale Status',
    command: 'tailscale status',
    category: 'Tailscale',
    description: 'Show Tailscale mesh peers and connection status',
    autoRun: true,
  },
  {
    id: 'ts-ip',
    name: 'Tailscale IPv4',
    command: 'tailscale ip -4',
    category: 'Tailscale',
    description: 'Print this host Tailscale IPv4 address',
    autoRun: true,
  },
  {
    id: 'net-ports',
    name: 'Listening Ports',
    command: 'ss -tulnp',
    category: 'Network',
    description: 'List active TCP/UDP listening sockets and processes',
    autoRun: true,
  },
  {
    id: 'sys-top-cpu',
    name: 'Top CPU Processes',
    command: 'ps aux --sort=-%cpu | head -n 15',
    category: 'System',
    description: 'Show top 15 processes sorted by CPU usage',
    autoRun: true,
  },
  {
    id: 'docker-ps',
    name: 'Docker Containers',
    command: 'docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}"',
    category: 'Docker',
    description: 'List running Docker containers with status and ports',
    autoRun: true,
  },
  {
    id: 'sys-disk-dirs',
    name: 'Disk Usage (Current Dir)',
    command: 'du -h --max-depth=1 2>/dev/null | sort -hr | head -n 15',
    category: 'System',
    description: 'Largest subdirectories in current working directory',
    autoRun: true,
  },
  {
    id: 'sys-journal',
    name: 'Recent System Logs',
    command: 'journalctl -n 50 --no-pager',
    category: 'System',
    description: 'Insert command to inspect recent systemd journal logs',
    autoRun: false,
  },
];

export class SnippetsStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.snippets = [];
    this._loadOrSeed();
  }

  _ensureDir() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  _persist() {
    this._ensureDir();
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.snippets, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  _loadOrSeed() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.snippets = parsed;
          return;
        }
      }
    } catch {
      // fall back to default seed
    }
    this.snippets = DEFAULT_SNIPPETS.map((s) => ({ ...s }));
    this._persist();
  }

  list() {
    return this.snippets.map((s) => ({ ...s }));
  }

  create({ name, command, category, description, autoRun } = {}) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanCommand = typeof command === 'string' ? command.trim() : '';
    if (!cleanName || cleanName.length > 100) {
      throw Object.assign(new Error('Snippet name is required (1-100 chars)'), { statusCode: 400 });
    }
    if (!cleanCommand || cleanCommand.length > 4000) {
      throw Object.assign(new Error('Snippet command is required (1-4000 chars)'), { statusCode: 400 });
    }

    const snippet = {
      id: crypto.randomBytes(6).toString('hex'),
      name: cleanName,
      command: cleanCommand,
      category: typeof category === 'string' && category.trim() ? category.trim().slice(0, 40) : 'General',
      ...(typeof description === 'string' && description.trim()
        ? { description: description.trim().slice(0, 240) }
        : {}),
      autoRun: Boolean(autoRun),
    };

    this.snippets.push(snippet);
    this._persist();
    return { ...snippet };
  }

  remove(id) {
    const idx = this.snippets.findIndex((s) => s.id === id);
    if (idx === -1) return false;
    this.snippets.splice(idx, 1);
    this._persist();
    return true;
  }
}
