import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let cachedDistro = null;
let cachedTailscaleIp = null;
let tailscaleCheckedAt = 0;

function readDistro() {
  if (cachedDistro !== null) return cachedDistro;
  try {
    const content = fs.readFileSync('/etc/os-release', 'utf8');
    const match = content.match(/^PRETTY_NAME=(?:"([^"]+)"|(.+))$/m);
    cachedDistro = (match?.[1] || match?.[2] || '').trim() || `${os.type()} ${os.release()}`;
  } catch {
    cachedDistro = `${os.type()} ${os.release()}`;
  }
  return cachedDistro;
}

function isTailscaleCgnat(ip) {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function getInterfaceIps() {
  const nets = os.networkInterfaces();
  const localIps = [];
  let tailscaleIfaceIp = null;

  for (const [iface, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (iface.toLowerCase().includes('tailscale') || isTailscaleCgnat(addr.address)) {
        if (!tailscaleIfaceIp) tailscaleIfaceIp = addr.address;
      }
      if (!localIps.includes(addr.address)) {
        localIps.push(addr.address);
      }
    }
  }
  return { localIps, tailscaleIfaceIp };
}

async function resolveTailscaleIp(ifaceIp) {
  if (ifaceIp) {
    cachedTailscaleIp = ifaceIp;
    tailscaleCheckedAt = Date.now();
    return ifaceIp;
  }
  const now = Date.now();
  if (now - tailscaleCheckedAt < 60_000) {
    return cachedTailscaleIp;
  }
  tailscaleCheckedAt = now;
  try {
    const { stdout } = await execFileAsync('tailscale', ['ip', '-4'], { timeout: 1500 });
    const ip = stdout.trim().split(/\s+/)[0] || null;
    cachedTailscaleIp = ip;
  } catch {
    cachedTailscaleIp = null;
  }
  return cachedTailscaleIp;
}

// Smooth CPU usage tracker using os.cpus() tick deltas
function sampleCpuTotals() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

let prevCpu = sampleCpuTotals();
let prevCpuAt = Date.now();
let lastCpuPercent = 0;

function getCpuPercent() {
  const now = Date.now();
  if (now - prevCpuAt < 350) {
    return lastCpuPercent;
  }
  const curr = sampleCpuTotals();
  const deltaTotal = curr.total - prevCpu.total;
  const deltaIdle = curr.idle - prevCpu.idle;
  prevCpu = curr;
  prevCpuAt = now;
  if (deltaTotal > 0) {
    const busy = ((deltaTotal - deltaIdle) / deltaTotal) * 100;
    lastCpuPercent = Math.max(0, Math.min(100, Number(busy.toFixed(1))));
  }
  return lastCpuPercent;
}

function getMemoryStats() {
  try {
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
    const totalKb = Number(meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m)?.[1]);
    const availKb = Number(meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1]);
    if (Number.isFinite(totalKb) && Number.isFinite(availKb)) {
      const total = totalKb * 1024;
      const used = Math.max(0, (totalKb - availKb) * 1024);
      return { memTotalBytes: total, memUsedBytes: used };
    }
  } catch {
    // fallback
  }
  const total = os.totalmem();
  const used = Math.max(0, total - os.freemem());
  return { memTotalBytes: total, memUsedBytes: used };
}

function getDiskStats(mount = '/') {
  try {
    const stats = fs.statfsSync(mount);
    const total = stats.blocks * stats.bsize;
    const free = stats.bfree * stats.bsize;
    return {
      diskTotalBytes: total,
      diskUsedBytes: Math.max(0, total - free),
      diskMount: mount,
    };
  } catch {
    return {
      diskTotalBytes: 0,
      diskUsedBytes: 0,
      diskMount: mount,
    };
  }
}

export async function getSystemInfo() {
  const { localIps, tailscaleIfaceIp } = getInterfaceIps();
  const tailscaleIp = await resolveTailscaleIp(tailscaleIfaceIp);
  const { memTotalBytes, memUsedBytes } = getMemoryStats();
  const { diskTotalBytes, diskUsedBytes, diskMount } = getDiskStats('/');

  let username = process.env.USER || 'user';
  try {
    username = os.userInfo().username || username;
  } catch {
    // ignore
  }

  return {
    hostname: os.hostname(),
    platform: os.platform(),
    distro: readDistro(),
    kernel: os.release(),
    arch: os.arch(),
    tailscaleIp,
    localIps,
    uptimeSeconds: Math.floor(os.uptime()),
    cpuPercent: getCpuPercent(),
    cpuCores: os.cpus().length,
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    memTotalBytes,
    memUsedBytes,
    diskTotalBytes,
    diskUsedBytes,
    diskMount,
    shell: process.env.SHELL || '/bin/bash',
    user: username,
    cwd: os.homedir(),
  };
}

export async function getTmuxInfo() {
  const fmt = '#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}';
  try {
    const { stdout } = await execFileAsync('tmux', ['list-sessions', '-F', fmt], {
      timeout: 2000,
    });
    const sessions = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, windowsStr, attachedStr, createdStr] = line.split('\t');
        const createdSec = Number(createdStr);
        return {
          name,
          windows: Number.isFinite(Number(windowsStr)) ? Number(windowsStr) : 1,
          attached: Number(attachedStr) > 0,
          created: Number.isFinite(createdSec)
            ? new Date(createdSec * 1000).toISOString()
            : new Date().toISOString(),
        };
      });
    return { available: true, sessions };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { available: false, sessions: [] };
    }
    const stderr = String(err?.stderr || err?.message || '').toLowerCase();
    // tmux is installed, just no active server/sessions
    if (
      stderr.includes('no server running') ||
      stderr.includes('no sessions') ||
      stderr.includes('error connecting to') ||
      err?.code === 1
    ) {
      return { available: true, sessions: [] };
    }
    return { available: false, sessions: [] };
  }
}
