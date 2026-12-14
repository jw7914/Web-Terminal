const DEFAULT_CACHE_TTL_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 3_000;
const VALID_STATUSES = new Set(['online', 'degraded', 'offline']);

function isDisabledValue(value) {
  if (value === undefined || value === null) return true;
  const normalized = String(value).trim().toLowerCase();
  return (
    normalized === '' ||
    normalized === 'false' ||
    normalized === 'none' ||
    normalized === 'off' ||
    normalized === '0' ||
    normalized === 'disabled'
  );
}

export function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

function normalizeStatus(value) {
  if (typeof value !== 'string') return null;
  const lower = value.trim().toLowerCase();
  return VALID_STATUSES.has(lower) ? lower : null;
}

export class FlameServicesClient {
  constructor(options = {}) {
    const rawApiUrl = options.apiUrl ?? '';
    const rawDashboardUrl = options.dashboardUrl ?? '';

    const cleanApiUrl = isDisabledValue(rawApiUrl) ? null : sanitizeHttpUrl(String(rawApiUrl));
    this.apiUrl = cleanApiUrl ? cleanApiUrl.replace(/\/+$/, '') : null;
    this.enabled = Boolean(this.apiUrl);

    const cleanDashboardUrl = isDisabledValue(rawDashboardUrl)
      ? null
      : sanitizeHttpUrl(String(rawDashboardUrl));
    this.dashboardUrl = cleanDashboardUrl ? cleanDashboardUrl.replace(/\/+$/, '') : null;

    this.cacheTtlMs =
      Number.isFinite(Number(options.cacheTtlMs)) && Number(options.cacheTtlMs) >= 0
        ? Number(options.cacheTtlMs)
        : DEFAULT_CACHE_TTL_MS;
    this.timeoutMs =
      Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : DEFAULT_TIMEOUT_MS;

    this.cache = null;
  }

  async _fetchJson(endpointPath) {
    const url = `${this.apiUrl}${endpointPath}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Flame API ${endpointPath} returned HTTP ${res.status}`);
    }
    return res.json();
  }

  async getServices({ refresh = false } = {}) {
    if (!this.enabled) {
      return {
        enabled: false,
        reachable: false,
        dashboardUrl: null,
        fetchedAt: null,
        apps: [],
      };
    }

    if (!refresh && this.cache && Date.now() < this.cache.expiresAt) {
      return this.cache.payload;
    }

    const [appsResult, statusResult] = await Promise.allSettled([
      this._fetchJson('/api/apps'),
      this._fetchJson('/api/status'),
    ]);

    const fetchedAt = new Date().toISOString();

    if (appsResult.status === 'rejected') {
      const reason = appsResult.reason;
      const errorMessage =
        reason?.name === 'TimeoutError' || reason?.name === 'AbortError'
          ? `Flame API timed out after ${this.timeoutMs}ms`
          : reason?.message || 'Unable to reach Flame API';
      return {
        enabled: true,
        reachable: false,
        dashboardUrl: this.dashboardUrl,
        fetchedAt,
        error: errorMessage,
        apps: [],
      };
    }

    const rawAppsPayload = appsResult.value;
    const rawApps = Array.isArray(rawAppsPayload)
      ? rawAppsPayload
      : Array.isArray(rawAppsPayload?.apps)
        ? rawAppsPayload.apps
        : Array.isArray(rawAppsPayload?.data)
          ? rawAppsPayload.data
          : [];

    const statusesMap =
      statusResult.status === 'fulfilled' &&
      statusResult.value?.statuses &&
      typeof statusResult.value.statuses === 'object'
        ? statusResult.value.statuses
        : {};

    const normalized = [];
    for (const rawApp of rawApps) {
      if (!rawApp || typeof rawApp !== 'object') continue;
      const safeUrl = sanitizeHttpUrl(rawApp.url);
      if (!safeUrl) continue;

      const id = rawApp.id !== undefined && rawApp.id !== null ? String(rawApp.id).trim() : '';
      const name = typeof rawApp.name === 'string' ? rawApp.name.trim() : '';
      if (!id || !name) continue;

      const hasOrderId = typeof rawApp.orderId === 'number' && Number.isFinite(rawApp.orderId);
      const orderId = hasOrderId ? rawApp.orderId : 0;
      const sortOrder = hasOrderId ? rawApp.orderId : Number.MAX_SAFE_INTEGER;

      const st = statusesMap[id];
      const status = normalizeStatus(st?.status);
      const latencyMs =
        typeof st?.latencyMs === 'number' && Number.isFinite(st.latencyMs)
          ? Math.round(st.latencyMs)
          : null;

      normalized.push({
        sortOrder,
        item: {
          id,
          name,
          url: safeUrl,
          description: typeof rawApp.description === 'string' ? rawApp.description : '',
          icon: typeof rawApp.icon === 'string' ? rawApp.icon : '',
          isPinned: Boolean(rawApp.isPinned),
          orderId,
          status,
          latencyMs,
        },
      });
    }

    normalized.sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.item.name.localeCompare(b.item.name, undefined, { sensitivity: 'base' });
    });

    const payload = {
      enabled: true,
      reachable: true,
      dashboardUrl: this.dashboardUrl,
      fetchedAt,
      apps: normalized.map((entry) => entry.item),
    };

    if (this.cacheTtlMs > 0) {
      this.cache = {
        expiresAt: Date.now() + this.cacheTtlMs,
        payload,
      };
    }

    return payload;
  }
}
