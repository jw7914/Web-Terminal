export interface SystemInfo {
  hostname: string;
  platform: string;
  distro: string;
  kernel: string;
  arch: string;
  tailscaleIp: string | null;
  localIps: string[];
  uptimeSeconds: number;
  cpuPercent: number;
  cpuCores: number;
  loadAvg: [number, number, number] | number[];
  memTotalBytes: number;
  memUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  diskMount: string;
  shell: string;
  user: string;
  cwd: string;
}

export interface SessionInfo {
  id: string;
  name: string;
  shell: string;
  cwd: string;
  pid: number;
  cols: number;
  rows: number;
  createdAt: string | number;
  lastActivityAt: string | number;
  status: 'running' | 'exited';
  exitCode: number | null;
  attachedClients: number;
  tmuxSession: string | null;
}

export interface TmuxSession {
  name: string;
  windows: number;
  attached: boolean;
  created: string;
}

export interface TmuxResponse {
  available: boolean;
  sessions: TmuxSession[];
}

export type WsServerMessage =
  | { type: 'ready'; session: SessionInfo }
  | { type: 'history'; data: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; exitCode: number | null; signal?: string | number | null }
  | { type: 'pong'; ts: number }
  | { type: 'error'; message: string };

export type WsClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'ping'; ts: number }
  | { type: 'clear' };

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'exited';

export interface PaneStatus {
  connectionState: ConnectionState;
  latencyMs: number | null;
  exitCode: number | null;
  cols: number;
  rows: number;
  errorMessage: string | null;
}

export type TerminalThemeId = 'do-dark' | 'tokyo-night' | 'solarized-dark' | 'high-contrast-light';

export interface CreateSessionInput {
  name?: string;
  cwd?: string;
  shell?: string;
  cols?: number;
  rows?: number;
  tmuxSession?: string;
}

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
  hasPasskeys: boolean;
  rpId: string;
  origin: string;
  isSecureOrigin: boolean;
  passkeyCount: number;
  currentPasskeyId?: string;
  currentPasskeyName?: string;
}

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string | number;
  lastUsedAt: string | number | null;
  deviceType?: string;
  backedUp?: boolean;
  transports?: string[];
}

export interface InviteCodeResponse {
  code: string;
  expiresAt: string | number;
}
