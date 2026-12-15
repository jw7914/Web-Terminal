import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import type {
  AdminUserRecord,
  AdminUsersResponse,
  AssignPasskeyInput,
  AuthStatus,
  CreatedUserInvite,
  CreateSessionInput,
  CreateUserInviteInput,
  CurrentUserInfo,
  DiffScope,
  DiffSummaryResponse,
  FileDiffResponse,
  FileLintResult,
  FileListResponse,
  FileReadResponse,
  FileTailResponse,
  FileWriteResponse,
  InviteCodeResponse,
  InvitePreviewResponse,
  PasskeyInfo,
  RegisterNewUserInput,
  ServicesResponse,
  SessionInfo,
  SystemInfo,
  UnsavedDiffPreviewResponse,
  UpdateAdminUserInput,
  VcsActionResponse,
  VcsBranchesResponse,
  VcsHunkMode,
} from './types';

export class ApiError extends Error {
  status: number;
  currentMtimeMs?: number;
  isBinary?: boolean;
  lint?: FileLintResult;

  constructor(
    message: string,
    status: number,
    extra?: { currentMtimeMs?: number; isBinary?: boolean; lint?: FileLintResult }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (extra?.currentMtimeMs !== undefined) {
      this.currentMtimeMs = extra.currentMtimeMs;
    }
    if (extra?.isBinary !== undefined) {
      this.isBinary = extra.isBinary;
    }
    if (extra?.lint !== undefined) {
      this.lint = extra.lint;
    }
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function getAuthToken(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      localStorage.setItem('termocean_token', urlToken);
      return urlToken;
    }
    return localStorage.getItem('termocean_token');
  } catch {
    return null;
  }
}

interface RequestOptions {
  suppressUnauthorized?: boolean;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  opts?: RequestOptions
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = getAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let extra: { currentMtimeMs?: number; isBinary?: boolean; lint?: FileLintResult } | undefined;
    try {
      const data = (await res.json()) as {
        error?: string;
        message?: string;
        currentMtimeMs?: number;
        isBinary?: boolean;
        lint?: FileLintResult;
      };
      message = data.error || data.message || message;
      if (
        data.currentMtimeMs !== undefined ||
        data.isBinary !== undefined ||
        data.lint !== undefined
      ) {
        extra = {
          currentMtimeMs: data.currentMtimeMs,
          isBinary: data.isBinary,
          lint: data.lint,
        };
      }
    } catch {
      // ignore non-json error body
    }

    if (res.status === 401 && !opts?.suppressUnauthorized) {
      unauthorizedHandler?.();
    }

    throw new ApiError(message, res.status, extra);
  }
  return (await res.json()) as T;
}

export const api = {
  // Passkey Authentication API
  getAuthStatus: (): Promise<AuthStatus> =>
    request<AuthStatus>('/api/auth/status', undefined, { suppressUnauthorized: true }),

  getRegisterOptions: (
    body: { setupCode?: string; name?: string; newUser?: RegisterNewUserInput },
    opts?: RequestOptions
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }> =>
    request<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }>(
      '/api/auth/register/options',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      opts
    ),

  verifyRegistration: (
    body: { response: RegistrationResponseJSON; challengeId: string; name?: string },
    opts?: RequestOptions
  ): Promise<{
    ok: boolean;
    passkey: PasskeyInfo;
    user?: CurrentUserInfo;
    createdNewUser?: boolean;
  }> =>
    request<{
      ok: boolean;
      passkey: PasskeyInfo;
      user?: CurrentUserInfo;
      createdNewUser?: boolean;
    }>(
      '/api/auth/register/verify',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      opts
    ),

  getLoginOptions: (): Promise<{
    options: PublicKeyCredentialRequestOptionsJSON;
    challengeId: string;
  }> =>
    request<{
      options: PublicKeyCredentialRequestOptionsJSON;
      challengeId: string;
    }>(
      '/api/auth/login/options',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
      { suppressUnauthorized: true }
    ),

  verifyLogin: (body: {
    response: AuthenticationResponseJSON;
    challengeId: string;
  }): Promise<{ ok: boolean; passkey: PasskeyInfo }> =>
    request<{ ok: boolean; passkey: PasskeyInfo }>(
      '/api/auth/login/verify',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      { suppressUnauthorized: true }
    ),

  logout: (): Promise<{ ok: boolean }> =>
    request<{ ok: boolean }>(
      '/api/auth/logout',
      { method: 'POST', body: JSON.stringify({}) },
      { suppressUnauthorized: true }
    ),

  getPasskeys: async (): Promise<PasskeyInfo[]> => {
    const data = await request<{ passkeys: PasskeyInfo[] }>('/api/auth/passkeys');
    return data.passkeys ?? [];
  },

  deletePasskey: (id: string): Promise<{ ok: boolean }> =>
    request<{ ok: boolean }>(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  createInvite: (): Promise<InviteCodeResponse> =>
    request<InviteCodeResponse>('/api/auth/invite', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  previewInvite: (code: string): Promise<InvitePreviewResponse> => {
    const params = new URLSearchParams({ code });
    return request<InvitePreviewResponse>(
      `/api/auth/invite-preview?${params.toString()}`,
      undefined,
      { suppressUnauthorized: true }
    );
  },

  // Core Host & Session API
  getSystem: (): Promise<SystemInfo> => request<SystemInfo>('/api/system'),

  getSessions: async (): Promise<SessionInfo[]> => {
    const data = await request<{ sessions: SessionInfo[] }>('/api/sessions');
    return data.sessions ?? [];
  },

  createSession: async (input: CreateSessionInput = {}): Promise<SessionInfo> => {
    const data = await request<{ session: SessionInfo }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return data.session;
  },

  renameSession: async (id: string, name: string): Promise<SessionInfo> => {
    const data = await request<{ session: SessionInfo }>(
      `/api/sessions/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }
    );
    return data.session;
  },

  reorderSessions: async (ids: string[]): Promise<SessionInfo[]> => {
    const data = await request<{ sessions: SessionInfo[] }>('/api/sessions/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    });
    return data.sessions ?? [];
  },

  deleteSession: async (id: string): Promise<{ ok: boolean }> => {
    return request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getTranscriptUrl: (id: string): string => {
    const token = getAuthToken();
    const base = `/api/sessions/${encodeURIComponent(id)}/transcript`;
    return token ? `${base}?token=${encodeURIComponent(token)}` : base;
  },

  getTerminalWsUrl: (sessionId: string): string => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const token = getAuthToken();
    const qs = token ? `?token=${encodeURIComponent(token)}` : '';
    return `${protocol}//${host}/ws/terminal/${encodeURIComponent(sessionId)}${qs}`;
  },

  // Files & Diffs Explorer API
  listFiles: (dirPath?: string, showHidden = false): Promise<FileListResponse> => {
    const params = new URLSearchParams();
    if (dirPath) {
      params.set('path', dirPath);
    }
    params.set('showHidden', showHidden ? 'true' : 'false');
    return request<FileListResponse>(`/api/files/list?${params.toString()}`);
  },

  readFile: (filePath: string): Promise<FileReadResponse> => {
    const params = new URLSearchParams({ path: filePath });
    return request<FileReadResponse>(`/api/files/read?${params.toString()}`);
  },

  getDiffSummary: (dirPath?: string, ref?: string): Promise<DiffSummaryResponse> => {
    const params = new URLSearchParams();
    if (dirPath) {
      params.set('path', dirPath);
    }
    if (ref) {
      params.set('ref', ref);
    }
    const qs = params.toString();
    return request<DiffSummaryResponse>(qs ? `/api/diffs/summary?${qs}` : '/api/diffs/summary');
  },

  getFileDiff: (
    dirPath: string,
    file: string,
    ref?: string,
    context = 3,
    scope?: DiffScope
  ): Promise<FileDiffResponse> => {
    const params = new URLSearchParams({
      path: dirPath,
      file,
      context: String(context),
    });
    if (ref) {
      params.set('ref', ref);
    }
    if (scope && scope !== 'all') {
      params.set('scope', scope);
    }
    return request<FileDiffResponse>(`/api/diffs/file?${params.toString()}`);
  },

  lintFile: (filePath: string, content: string): Promise<FileLintResult> =>
    request<FileLintResult>('/api/files/lint', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content }),
    }),

  writeFile: (
    filePath: string,
    content: string,
    expectedMtimeMs?: number | null,
    skipLint = false
  ): Promise<FileWriteResponse> => {
    const body: {
      path: string;
      content: string;
      expectedMtimeMs?: number;
      skipLint?: boolean;
    } = {
      path: filePath,
      content,
    };
    if (expectedMtimeMs !== null && expectedMtimeMs !== undefined) {
      body.expectedMtimeMs = expectedMtimeMs;
    }
    if (skipLint) {
      body.skipLint = true;
    }
    return request<FileWriteResponse>('/api/files/write', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  previewFileDiff: (filePath: string, content: string): Promise<UnsavedDiffPreviewResponse> =>
    request<UnsavedDiffPreviewResponse>('/api/files/preview-diff', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content }),
    }),

  getRawFileUrl: (filePath: string, download = false): string => {
    const params = new URLSearchParams({ path: filePath });
    if (download) {
      params.set('download', '1');
    }
    const token = getAuthToken();
    if (token) {
      params.set('token', token);
    }
    return `/api/files/raw?${params.toString()}`;
  },

  tailFile: (
    filePath: string,
    offset: number | null = null,
    lines = 300
  ): Promise<FileTailResponse> => {
    const params = new URLSearchParams({ path: filePath, lines: String(lines) });
    if (offset !== null && Number.isFinite(offset)) {
      params.set('offset', String(offset));
    }
    return request<FileTailResponse>(`/api/files/tail?${params.toString()}`);
  },

  // Interactive VCS (Git / jj) Actions
  getVcsBranches: (dirPath?: string): Promise<VcsBranchesResponse> => {
    const params = new URLSearchParams();
    if (dirPath) {
      params.set('path', dirPath);
    }
    const qs = params.toString();
    return request<VcsBranchesResponse>(qs ? `/api/vcs/branches?${qs}` : '/api/vcs/branches');
  },

  stageFile: (dirPath: string, file: string): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/stage', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, file }),
    }),

  unstageFile: (dirPath: string, file: string): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/unstage', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, file }),
    }),

  applyHunkPatch: (
    dirPath: string,
    file: string,
    patch: string,
    mode: VcsHunkMode
  ): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/hunk', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, file, patch, mode }),
    }),

  discardFile: (dirPath: string, file: string): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/discard', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, file }),
    }),

  switchBranch: (dirPath: string, name: string, create = false): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/branch', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, name, create }),
    }),

  commitChanges: (
    dirPath: string,
    message: string,
    stageAll = false
  ): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/commit', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, message, stageAll }),
    }),

  pullRepo: (dirPath: string): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/pull', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath }),
    }),

  pushRepo: (dirPath: string, branch?: string): Promise<VcsActionResponse> =>
    request<VcsActionResponse>('/api/vcs/push', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath, ...(branch ? { branch } : {}) }),
    }),

  // Quick Service Switcher (Flame UI discovery)
  getServices: (refresh = false): Promise<ServicesResponse> =>
    request<ServicesResponse>(refresh ? '/api/services?refresh=1' : '/api/services'),

  // Multi-user Admin API
  getAdminUsers: (): Promise<AdminUsersResponse> =>
    request<AdminUsersResponse>('/api/admin/users'),

  createUserInvite: (input: CreateUserInviteInput): Promise<CreatedUserInvite> =>
    request<CreatedUserInvite>('/api/admin/invites', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  revokeUserInvite: (inviteId: string): Promise<{ ok: boolean }> =>
    request<{ ok: boolean }>(`/api/admin/invites/${encodeURIComponent(inviteId)}`, {
      method: 'DELETE',
    }),

  updateAdminUser: (
    userId: string,
    patch: UpdateAdminUserInput
  ): Promise<{ user: AdminUserRecord }> =>
    request<{ user: AdminUserRecord }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteAdminUser: (userId: string): Promise<{ ok: boolean }> =>
    request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    }),

  restartUserSandbox: (userId: string): Promise<{ ok: boolean; status: string }> =>
    request<{ ok: boolean; status: string }>(
      `/api/admin/users/${encodeURIComponent(userId)}/sandbox/restart`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  assignPasskeyToUser: (
    passkeyId: string,
    input: AssignPasskeyInput
  ): Promise<{ ok: boolean; user: CurrentUserInfo; passkey: PasskeyInfo }> =>
    request<{ ok: boolean; user: CurrentUserInfo; passkey: PasskeyInfo }>(
      `/api/admin/passkeys/${encodeURIComponent(passkeyId)}/assign`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    ),

  deleteAdminPasskey: (
    passkeyId: string
  ): Promise<{ ok: boolean; remainingPasskeysForUser: number; sandboxStopped: boolean }> =>
    request<{ ok: boolean; remainingPasskeysForUser: number; sandboxStopped: boolean }>(
      `/api/admin/passkeys/${encodeURIComponent(passkeyId)}`,
      {
        method: 'DELETE',
      }
    ),
};
