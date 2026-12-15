export type UserRole = 'admin' | 'member';

export type SandboxContainerStatus = 'running' | 'exited' | 'missing' | 'unavailable';

export interface CurrentUserInfo {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
}

export interface AdminUserPasskeySummary {
  id: string;
  name: string;
  createdAt: string | number;
  lastUsedAt: string | number | null;
}

export interface AdminUserRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  disabled: boolean;
  passkeyCount: number;
  passkeys?: AdminUserPasskeySummary[];
  sessionCount: number;
  containerStatus: SandboxContainerStatus | null;
  workspaceDir: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface RegisterNewUserInput {
  username: string;
  displayName?: string;
  role?: UserRole;
}

export interface AssignPasskeyInput {
  username: string;
  displayName?: string;
  role?: UserRole;
}

export interface AdminInviteRecord {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
  expiresAt: string;
}

export interface DockerSandboxInfo {
  available: boolean;
  version: string | null;
  image: string;
  error: string | null;
  setupHint?: string;
}

export interface AdminUsersResponse {
  users: AdminUserRecord[];
  invites: AdminInviteRecord[];
  docker: DockerSandboxInfo;
}

export interface CreatedUserInvite {
  invite: AdminInviteRecord;
  code: string;
  inviteUrl?: string;
}

export interface CreateUserInviteInput {
  username: string;
  displayName?: string;
  role?: UserRole;
  expiresInHours?: number;
}

export interface UpdateAdminUserInput {
  disabled?: boolean;
  displayName?: string;
  role?: UserRole;
}

export interface SystemInfo {
  mode?: 'host' | 'sandbox';
  hostname: string;
  user: string;
  cwd: string;
  workspaceRoot?: string;
  containerStatus?: SandboxContainerStatus;
  dockerAvailable?: boolean;
  platform?: string;
  distro?: string;
  kernel?: string;
  arch?: string;
  tailscaleIp?: string | null;
  localIps?: string[];
  uptimeSeconds?: number;
  cpuPercent?: number;
  cpuCores?: number;
  loadAvg?: [number, number, number] | number[];
  memTotalBytes?: number;
  memUsedBytes?: number;
  diskTotalBytes?: number;
  diskUsedBytes?: number;
  diskMount?: string;
  shell?: string;
}

export interface SessionInfo {
  id: string;
  name: string;
  shell: string;
  cwd: string;
  pid: number | null;
  cols: number;
  rows: number;
  createdAt: string | number;
  lastActivityAt: string | number;
  status: 'running' | 'exited';
  exitCode: number | null;
  attachedClients: number;
  tmuxSession?: string | null;
  order?: number;
}

export type WsServerMessage =
  | { type: 'ready'; session: SessionInfo }
  | { type: 'history'; data: string }
  | { type: 'output'; data: string }
  | { type: 'resized'; cols: number; rows: number }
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
  tmuxSession?: string;
  cols?: number;
  rows?: number;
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
  currentUser?: CurrentUserInfo | null;
  multiUser?: boolean;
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
  inviteUrl?: string;
  expiresAt: string | number;
}

export interface InvitePreviewResponse {
  valid: boolean;
  type?: 'user' | 'device' | 'setup' | string;
  username?: string | null;
  displayName?: string | null;
  role?: UserRole | null;
  expiresAt?: string | number | null;
}

// Files & Diffs Explorer types
export type WorkspaceView = 'terminal' | 'files' | 'diffs';

export type VcsType = 'git' | 'jj' | null;

export type FileEntryType = 'dir' | 'file' | 'symlink';

export interface FileEntry {
  name: string;
  path: string;
  type: FileEntryType;
  size: number;
  mtime: string | number;
  isHidden: boolean;
  ext: string;
}

export interface FileListResponse {
  path: string;
  parentPath: string | null;
  isRepo: boolean;
  repoRoot: string | null;
  vcs: VcsType;
  entries: FileEntry[];
}

export interface FileReadResponse {
  path: string;
  name: string;
  size: number;
  mtime: string | number;
  mtimeMs?: number;
  ext: string;
  language: string;
  isBinary: boolean;
  truncated: boolean;
  lineCount: number;
  content: string;
}

export interface FileWriteResponse {
  path: string;
  size: number;
  mtime: string | number;
  mtimeMs: number;
  lineCount: number;
  lint?: import('./components/files/featureTypes').FileLintResult;
}

export type DiffScope = 'all' | 'staged' | 'unstaged';

export type VcsHunkMode = 'stage' | 'unstage' | 'discard';

export interface VcsCapabilities {
  canStage: boolean;
  canDiscard: boolean;
  canBranch: boolean;
  canCommit: boolean;
  canPull: boolean;
  canPush: boolean;
}

export interface VcsBranchInfo {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  commit: string;
}

export interface VcsBranchesResponse {
  repoRoot: string | null;
  vcs: VcsType;
  hasJj?: boolean;
  isColocated?: boolean;
  current: string | null;
  branches: VcsBranchInfo[];
  capabilities: VcsCapabilities;
}

export interface VcsActionResponse {
  ok: boolean;
  repoRoot?: string | null;
  vcs?: VcsType;
  file?: string;
  staged?: boolean;
  mode?: VcsHunkMode;
  action?: string;
  branch?: string | null;
  created?: boolean;
  commit?: string | null;
  output?: string;
}

export type DiffFileStatus = 'M' | 'A' | 'D' | 'R' | '?' | 'U' | string;

export interface DiffFileSummary {
  path: string;
  oldPath?: string | null;
  status: DiffFileStatus;
  staged?: boolean;
  additions: number;
  deletions: number;
}

export interface DiffCommitInfo {
  id: string;
  shortId: string;
  message: string;
  author: string;
  date: string;
  isWorkingCopy?: boolean;
}

export interface DiffSummaryResponse {
  repoRoot: string | null;
  vcs: VcsType;
  branch: string | null;
  currentRef: string | null;
  mode: 'working' | 'commit';
  files: DiffFileSummary[];
  commits: DiffCommitInfo[];
}

export type DiffLineType = 'context' | 'add' | 'del' | 'meta';

export interface DiffHunkLine {
  type: DiffLineType;
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffHunkLine[];
}

export interface FileDiffResponse {
  repoRoot: string | null;
  vcs: VcsType;
  file: string;
  ref: string | null;
  status: DiffFileStatus;
  isBinary: boolean;
  truncated: boolean;
  additions: number;
  deletions: number;
  rawDiff: string;
  hunks: DiffHunk[];
}

// Flame Quick Service Switcher types
export interface ServiceAppItem {
  id: string;
  name: string;
  url: string;
  description: string;
  icon: string;
  isPinned: boolean;
  orderId: number;
  status: 'online' | 'degraded' | 'offline' | null;
  latencyMs: number | null;
}

export interface ServicesResponse {
  enabled: boolean;
  reachable: boolean;
  dashboardUrl: string | null;
  fetchedAt: string | null;
  error?: string;
  apps: ServiceAppItem[];
}

export type {
  UnsavedDiffPreviewResponse,
  FileTailResponse,
  FileLintIssue,
  FileLintResult,
} from './components/files/featureTypes';
