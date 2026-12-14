import React, { useMemo, useState } from 'react';
import {
  LayoutGrid,
  RefreshCw,
  Search,
  X,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Home,
  Server,
  Sliders,
  Router,
  FileText,
  Workflow,
  ShieldCheck,
  Terminal,
  Database,
  Globe,
  Box,
  Activity,
  AlertCircle,
} from 'lucide-react';
import type { ServiceAppItem, ServicesResponse } from '../types';

interface ServiceSwitcherProps {
  services: ServicesResponse | null;
  loading: boolean;
  onRefresh: (force?: boolean) => void;
}

function parseSafeHttpUrl(rawUrl: string | null | undefined): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed;
    }
  } catch {
    // invalid URL
  }
  return null;
}

function getHostnameLabel(rawUrl: string): string {
  const parsed = parseSafeHttpUrl(rawUrl);
  return parsed ? parsed.host : rawUrl;
}

function isCurrentHost(rawUrl: string): boolean {
  if (typeof window === 'undefined') return false;
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed) return false;
  return parsed.host.toLowerCase() === window.location.host.toLowerCase();
}

function renderServiceIcon(iconName: string, className = 'w-3.5 h-3.5 shrink-0'): React.ReactNode {
  const key = (iconName || '').trim().toLowerCase();
  switch (key) {
    case 'home':
      return <Home className={className} />;
    case 'server':
      return <Server className={className} />;
    case 'sliders':
      return <Sliders className={className} />;
    case 'router':
      return <Router className={className} />;
    case 'file-text':
      return <FileText className={className} />;
    case 'workflow':
      return <Workflow className={className} />;
    case 'shield-check':
      return <ShieldCheck className={className} />;
    case 'terminal':
      return <Terminal className={className} />;
    case 'database':
      return <Database className={className} />;
    case 'box':
      return <Box className={className} />;
    case 'activity':
      return <Activity className={className} />;
    case 'globe':
    default:
      return <Globe className={className} />;
  }
}

function getStatusDotClass(status: ServiceAppItem['status']): string {
  switch (status) {
    case 'online':
      return 'bg-[#15cd72] shadow-[0_0_6px_rgba(21,205,114,0.65)]';
    case 'degraded':
      return 'bg-amber-400';
    case 'offline':
      return 'bg-red-400';
    default:
      return 'bg-slate-500';
  }
}

function getStatusTooltip(app: ServiceAppItem): string {
  if (!app.status) return 'Status unknown';
  if (app.latencyMs !== null && Number.isFinite(app.latencyMs)) {
    return `${app.status} • ${Math.round(app.latencyMs)}ms`;
  }
  return app.status;
}

export const ServiceSwitcher: React.FC<ServiceSwitcherProps> = ({
  services,
  loading,
  onRefresh,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState('');

  const validApps = useMemo(() => {
    return (services?.apps ?? []).filter((app) => parseSafeHttpUrl(app.url) !== null);
  }, [services?.apps]);

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return validApps;
    return validApps.filter((app) => {
      const host = getHostnameLabel(app.url).toLowerCase();
      return (
        app.name.toLowerCase().includes(q) ||
        (app.description || '').toLowerCase().includes(q) ||
        host.includes(q)
      );
    });
  }, [validApps, query]);

  const onlineCount = useMemo(
    () => validApps.filter((app) => app.status === 'online').length,
    [validApps]
  );

  const safeDashboardUrl = useMemo(
    () => parseSafeHttpUrl(services?.dashboardUrl)?.href ?? null,
    [services?.dashboardUrl]
  );

  // Only render when Flame service discovery is enabled on the backend
  if (!services?.enabled) {
    return null;
  }

  return (
    <section
      data-testid="sidebar-services"
      className="rounded-lg bg-[#02143a] border border-white/10 overflow-hidden"
    >
      {/* Card Header */}
      <div className="px-2.5 py-2 flex items-center justify-between gap-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          data-testid="sidebar-services-toggle"
          aria-expanded={expanded}
          className="flex items-center gap-1.5 min-w-0 flex-1 text-left group"
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-white shrink-0 transition-colors" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-white shrink-0 transition-colors" />
          )}
          <LayoutGrid className="w-3.5 h-3.5 text-[#3b9eff] shrink-0" />
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-200 truncate">
            Services
          </span>
          {services.reachable && validApps.length > 0 && (
            <span
              data-testid="service-switcher-online-count"
              className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[9.5px] font-mono font-medium bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/30 shrink-0"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
              {onlineCount}/{validApps.length}
            </span>
          )}
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onRefresh(true)}
            disabled={loading}
            data-testid="service-switcher-refresh"
            title="Refresh services status"
            aria-label="Refresh services status"
            className="p-1 rounded text-slate-400 hover:text-white hover:bg-white/10 disabled:opacity-45 transition-colors"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin text-[#3b9eff]' : ''}`} />
          </button>

          {safeDashboardUrl && (
            <a
              href={safeDashboardUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="service-switcher-dashboard-link"
              title="Open Flame Dashboard"
              aria-label="Open Flame Dashboard"
              className="p-1 rounded text-slate-400 hover:text-[#60a5fa] hover:bg-white/10 transition-colors"
            >
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>

      {/* Collapsible Body */}
      {expanded && (
        <div className="border-t border-white/10 px-1.5 py-1.5 space-y-1.5">
          {/* Optional Compact Filter when > 8 services */}
          {services.reachable && validApps.length > 8 && (
            <div className="px-1">
              <div className="relative">
                <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter services..."
                  data-testid="service-switcher-search"
                  aria-label="Filter homelab services"
                  className="w-full pl-6 pr-6 py-1 rounded bg-[#031b4e] border border-white/10 focus:border-[#0080ff] focus:outline-none text-[11px] text-white placeholder:text-slate-400 transition-colors"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear filter"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {!services.reachable ? (
            <div
              data-testid="service-switcher-unreachable"
              className="px-2 py-3 text-center space-y-2"
            >
              <div className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-amber-300">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Flame UI unreachable</span>
              </div>
              {services.error && (
                <p className="text-[10px] text-slate-400 break-words line-clamp-2">
                  {services.error}
                </p>
              )}
              <div>
                <button
                  type="button"
                  onClick={() => onRefresh(true)}
                  disabled={loading}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11px] font-semibold transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                  Retry
                </button>
              </div>
            </div>
          ) : validApps.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-slate-400">
              No services configured in Flame.
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-slate-400">
              No services match &ldquo;{query}&rdquo;.
            </div>
          ) : (
            <ul className="space-y-0.5">
              {filteredApps.map((app) => {
                const isCurrent = isCurrentHost(app.url);
                const hostLabel = getHostnameLabel(app.url);
                const tooltip = app.description?.trim()
                  ? `${app.name} — ${app.description.trim()} (${hostLabel})`
                  : `${app.name} (${hostLabel})`;
                const statusTitle = getStatusTooltip(app);

                const rowContent = (
                  <>
                    <span
                      className={`shrink-0 ${
                        isCurrent
                          ? 'text-[#60a5fa]'
                          : 'text-[#3b9eff] group-hover:text-[#60a5fa]'
                      }`}
                    >
                      {renderServiceIcon(app.icon, 'w-3.5 h-3.5')}
                    </span>

                    <span className="text-[12px] font-medium truncate flex-1 min-w-0">
                      {app.name}
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isCurrent && (
                        <span
                          data-testid="service-switcher-current-badge"
                          className="px-1.5 py-0 rounded-full text-[9px] font-semibold bg-[#0069ff]/30 text-blue-200 border border-[#0080ff]/45"
                        >
                          Current
                        </span>
                      )}
                      <span
                        title={statusTitle}
                        aria-label={statusTitle}
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${getStatusDotClass(
                          app.status
                        )}`}
                      />
                      {!isCurrent && (
                        <ExternalLink className="w-3 h-3 text-slate-400 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                      )}
                    </div>
                  </>
                );

                return (
                  <li key={app.id}>
                    {isCurrent ? (
                      <div
                        data-testid={`service-item-${app.id}`}
                        title={tooltip}
                        className="group w-full px-2 py-1.5 rounded-md flex items-center gap-2 bg-[#0069ff]/15 border border-[#0080ff]/35 text-white"
                      >
                        {rowContent}
                      </div>
                    ) : (
                      <a
                        href={app.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid={`service-item-${app.id}`}
                        title={tooltip}
                        className="group w-full px-2 py-1.5 rounded-md flex items-center gap-2 border border-transparent text-slate-200 hover:bg-white/[0.08] hover:text-white transition-colors"
                      >
                        {rowContent}
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};
