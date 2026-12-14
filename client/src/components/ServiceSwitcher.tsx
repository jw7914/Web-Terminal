import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  RefreshCw,
  Search,
  X,
  ExternalLink,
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

const STALE_AFTER_MS = 30_000;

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

function renderServiceIcon(iconName: string, className = 'w-4 h-4 shrink-0'): React.ReactNode {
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
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);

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

  // Close on click outside or Escape
  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Auto-focus search & refresh stale data when opening
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    if (!services) return;
    const fetchedMs = services.fetchedAt ? Date.parse(services.fetchedAt) : Number.NaN;
    const isStale =
      !services.reachable || !Number.isFinite(fetchedMs) || Date.now() - fetchedMs > STALE_AFTER_MS;
    if (isStale && !loading) {
      onRefresh(true);
    }
    // Only trigger on open transition
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep activeIndex in bounds when filtering
  useEffect(() => {
    if (activeIndex >= filteredApps.length) {
      setActiveIndex(filteredApps.length > 0 ? filteredApps.length - 1 : 0);
    }
  }, [filteredApps.length, activeIndex]);

  // Only render when Flame service discovery is enabled on the backend
  if (!services?.enabled) {
    return null;
  }

  const activateApp = (app: ServiceAppItem) => {
    if (isCurrentHost(app.url)) {
      setOpen(false);
      return;
    }
    const parsed = parseSafeHttpUrl(app.url);
    if (parsed) {
      window.open(parsed.href, '_blank', 'noopener,noreferrer');
    }
    setOpen(false);
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent) => {
    if (filteredApps.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = (activeIndex + 1) % filteredApps.length;
      setActiveIndex(next);
      itemRefs.current[next]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = (activeIndex - 1 + filteredApps.length) % filteredApps.length;
      setActiveIndex(prev);
      itemRefs.current[prev]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const target = filteredApps[activeIndex];
      if (target) {
        e.preventDefault();
        activateApp(target);
      }
    }
  };

  return (
    <div className="relative shrink-0" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="service-switcher-btn"
        title="Switch homelab service"
        aria-label="Switch homelab service"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`p-1.5 rounded-md transition-colors shrink-0 ${
          open
            ? 'bg-[#0069ff]/25 text-[#60a5fa] border border-[#0080ff]/45'
            : 'text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#262d38] border border-transparent'
        }`}
      >
        <LayoutGrid className="w-4 h-4" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Homelab services"
          data-testid="service-switcher-menu"
          onKeyDown={handleMenuKeyDown}
          className="absolute left-0 mt-1.5 w-80 max-w-[calc(100vw-1rem)] rounded-xl bg-[#161c26] border border-[#2d3540] shadow-2xl shadow-black/60 overflow-hidden z-40"
        >
          {/* Header */}
          <div className="px-3 py-2 bg-[#1b2028] border-b border-[#2d3540] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[12.5px] font-semibold text-[#f1f5f9]">Services</span>
              {services.reachable && validApps.length > 0 && (
                <span
                  data-testid="service-switcher-online-count"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium bg-[#15cd72]/15 text-[#4ade80] border border-[#15cd72]/30"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                  {onlineCount}/{validApps.length} online
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => onRefresh(true)}
              disabled={loading}
              data-testid="service-switcher-refresh"
              title="Refresh services status"
              aria-label="Refresh services status"
              className="p-1 rounded-md text-[#94a3b8] hover:text-[#e2e8f0] hover:bg-[#262d38] disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#3b9eff]' : ''}`} />
            </button>
          </div>

          {/* Search / Filter Input */}
          {services.reachable && validApps.length > 0 && (
            <div className="p-2 border-b border-[#242c38] bg-[#131822]">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  placeholder="Filter services..."
                  data-testid="service-switcher-search"
                  aria-label="Filter homelab services"
                  className="w-full pl-8 pr-6 py-1.5 rounded-md bg-[#0b1017] border border-[#262e3a] focus:border-[#0080ff] focus:outline-none text-[12px] text-[#e2e8f0] placeholder:text-[#64748b] transition-colors"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#64748b] hover:text-[#e2e8f0]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Service List or Unreachable / Empty State */}
          <div className="max-h-80 overflow-y-auto dark-scroll p-1.5">
            {!services.reachable ? (
              <div
                data-testid="service-switcher-unreachable"
                className="px-3 py-5 text-center space-y-2.5"
              >
                <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-400 flex items-center justify-center mx-auto">
                  <AlertCircle className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-[12.5px] font-medium text-[#f1f5f9]">Flame UI unreachable</p>
                  {services.error && (
                    <p className="text-[11px] text-[#94a3b8] mt-0.5 break-words line-clamp-2">
                      {services.error}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onRefresh(true)}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#0069ff] hover:bg-[#0080ff] text-white text-[11.5px] font-semibold transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                  Retry
                </button>
              </div>
            ) : validApps.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-[#64748b]">
                No services configured in Flame.
              </div>
            ) : filteredApps.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-[#64748b]">
                No services match &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <ul className="space-y-0.5">
                {filteredApps.map((app, idx) => {
                  const isCurrent = isCurrentHost(app.url);
                  const isHighlighted = idx === activeIndex;
                  const subtitle = app.description?.trim() || getHostnameLabel(app.url);
                  const statusTitle = getStatusTooltip(app);

                  const itemClasses = `group w-full px-2.5 py-2 rounded-lg flex items-center gap-2.5 text-left transition-colors border ${
                    isHighlighted
                      ? 'bg-[#222a38] border-[#0080ff]/45 text-[#f8fafc]'
                      : 'border-transparent text-[#cbd5e1] hover:bg-[#1e2634] hover:text-[#f8fafc]'
                  }`;

                  const innerContent = (
                    <>
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                          isCurrent
                            ? 'bg-[#0069ff]/20 border-[#0080ff]/45 text-[#60a5fa]'
                            : 'bg-[#0f1520] border-[#262e3a] text-[#3b9eff] group-hover:border-[#38465b]'
                        }`}
                      >
                        {renderServiceIcon(app.icon, 'w-4 h-4')}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[12.5px] font-medium text-[#f1f5f9] truncate">
                            {app.name}
                          </span>
                          {isCurrent && (
                            <span
                              data-testid="service-switcher-current-badge"
                              className="px-1.5 py-0 rounded-full text-[9.5px] font-semibold bg-[#0069ff]/25 text-[#93c5fd] border border-[#0080ff]/40 shrink-0"
                            >
                              Current
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[11px] text-[#94a3b8] truncate mt-0.5"
                          title={subtitle}
                        >
                          {subtitle}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          title={statusTitle}
                          aria-label={statusTitle}
                          className={`w-2 h-2 rounded-full ${getStatusDotClass(app.status)}`}
                        />
                        {!isCurrent && (
                          <ExternalLink className="w-3.5 h-3.5 text-[#64748b] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
                        )}
                      </div>
                    </>
                  );

                  return (
                    <li key={app.id}>
                      {isCurrent ? (
                        <button
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          role="menuitem"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => setOpen(false)}
                          data-testid={`service-item-${app.id}`}
                          className={itemClasses}
                        >
                          {innerContent}
                        </button>
                      ) : (
                        <a
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          href={app.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          role="menuitem"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => setOpen(false)}
                          data-testid={`service-item-${app.id}`}
                          className={itemClasses}
                        >
                          {innerContent}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Footer: Open Flame Dashboard */}
          {safeDashboardUrl && (
            <div className="px-2.5 py-2 bg-[#131822] border-t border-[#242c38]">
              <a
                href={safeDashboardUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
                data-testid="service-switcher-dashboard-link"
                className="w-full px-2.5 py-1.5 rounded-md flex items-center justify-between text-[11.5px] font-medium text-[#93c5fd] hover:text-white bg-[#1a2230] hover:bg-[#0069ff]/25 border border-[#263142] hover:border-[#0080ff]/45 transition-colors"
              >
                <span>Open Flame Dashboard</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
