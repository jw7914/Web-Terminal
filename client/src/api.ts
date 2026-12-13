import type {
  CreateSessionInput,
  CreateSnippetInput,
  SessionInfo,
  Snippet,
  SystemInfo,
  TmuxResponse,
} from './types';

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = getAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      message = data.error || data.message || message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const api = {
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
    const data = await request<{ session: SessionInfo }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
    return data.session;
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

  getTmux: (): Promise<TmuxResponse> => request<TmuxResponse>('/api/tmux'),

  getSnippets: async (): Promise<Snippet[]> => {
    const data = await request<{ snippets: Snippet[] }>('/api/snippets');
    return data.snippets ?? [];
  },

  createSnippet: async (input: CreateSnippetInput): Promise<Snippet> => {
    const data = await request<{ snippet: Snippet }>('/api/snippets', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return data.snippet;
  },

  deleteSnippet: async (id: string): Promise<{ ok: boolean }> => {
    return request<{ ok: boolean }>(`/api/snippets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  getTerminalWsUrl: (sessionId: string): string => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const token = getAuthToken();
    const qs = token ? `?token=${encodeURIComponent(token)}` : '';
    return `${protocol}//${host}/ws/terminal/${encodeURIComponent(sessionId)}${qs}`;
  },
};
