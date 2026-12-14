import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import type {
  AuthStatus,
  CreateSessionInput,
  DiffSummaryResponse,
  FileDiffResponse,
  FileListResponse,
  FileReadResponse,
  InviteCodeResponse,
  PasskeyInfo,
  SessionInfo,
  SystemInfo,
} from './types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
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
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      message = data.error || data.message || message;
    } catch {
      // ignore non-json error body
    }

    if (res.status === 401 && !opts?.suppressUnauthorized) {
      unauthorizedHandler?.();
    }

    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  // Passkey Authentication API
  getAuthStatus: (): Promise<AuthStatus> =>
    request<AuthStatus>('/api/auth/status', undefined, { suppressUnauthorized: true }),

  getRegisterOptions: (
    body: { setupCode?: string; name?: string },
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
  ): Promise<{ ok: boolean; passkey: PasskeyInfo }> =>
    request<{ ok: boolean; passkey: PasskeyInfo }>(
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
    context = 3
  ): Promise<FileDiffResponse> => {
    const params = new URLSearchParams({
      path: dirPath,
      file,
      context: String(context),
    });
    if (ref) {
      params.set('ref', ref);
    }
    return request<FileDiffResponse>(`/api/diffs/file?${params.toString()}`);
  },
};
