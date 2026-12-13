import React, { useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  HardDrive,
  MemoryStick,
  Activity,
  PanelLeft,
  Server,
  Clock,
} from 'lucide-react';
import type { SystemInfo } from '../types';
import { copyTextToClipboard, formatBytes, formatUptime } from '../utils/format';

interface TelemetryHeaderProps {
  system: SystemInfo | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
}

function barColor(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 75) return 'bg-amber-500';
  return 'bg-[#0069ff]';
}

export const TelemetryHeader: React.FC<TelemetryHeaderProps> = ({
  system,
  sidebarOpen,
  onToggleSidebar,
}) => {
  const [copiedIp, setCopiedIp] = useState(false);

  const cpuPct = Math.min(100, Math.max(0, Math.round(system?.cpuPercent ?? 0)));
  const memPct =
    system && system.memTotalBytes > 0
      ? Math.min(100, Math.round((system.memUsedBytes / system.memTotalBytes) * 100))
      : 0;
  const diskPct =
    system && system.diskTotalBytes > 0
      ? Math.min(100, Math.round((system.diskUsedBytes / system.diskTotalBytes) * 100))
      : 0;
  const loadStr =
    system && Array.isArray(system.loadAvg) && system.loadAvg.length > 0
      ? system.loadAvg.map((v) => Number(v).toFixed(2)).join(' / ')
      : '—';

  const displayIp = system?.tailscaleIp || system?.localIps?.[0] || null;

  const handleCopyIp = async () => {
    if (!displayIp) return;
    const ok = await copyTextToClipboard(displayIp);
    if (ok) {
      setCopiedIp(true);
      setTimeout(() => setCopiedIp(false), 1800);
    }
  };

  return (
    <header className="shrink-0 bg-white border-b border-[#e5e8ed] px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        {/* Left: Droplet identity */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            className="p-1.5 rounded-md text-[#5b6987] hover:text-[#031b4e] hover:bg-[#f5f7fb] border border-transparent hover:border-[#e5e8ed] transition-colors shrink-0"
            aria-label="Toggle sidebar"
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <div className="w-9 h-9 rounded-lg bg-[#0069ff]/10 border border-[#0069ff]/20 flex items-center justify-center shrink-0">
            <Server className="w-4 h-4 text-[#0069ff]" />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-[15px] font-semibold text-[#031b4e] truncate leading-tight">
                {system?.hostname ?? 'Connecting host...'}
              </h1>
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#15cd72]/12 text-[#0b7a42] border border-[#15cd72]/30">
                <span className="w-1.5 h-1.5 rounded-full bg-[#15cd72]" />
                Online
              </span>
              {displayIp && (
                <button
                  type="button"
                  onClick={handleCopyIp}
                  title="Click to copy IP address"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-medium bg-[#f5f7fb] hover:bg-[#eaf0fb] text-[#031b4e] border border-[#e5e8ed] transition-colors"
                >
                  <span>{displayIp}</span>
                  {copiedIp ? (
                    <Check className="w-3 h-3 text-[#15cd72]" />
                  ) : (
                    <Copy className="w-3 h-3 text-[#5b6987]" />
                  )}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 text-[12px] text-[#5b6987] mt-0.5 flex-wrap">
              {system && (
                <>
                  <span className="font-mono text-[#031b4e]/80">
                    {system.user}@{system.hostname}
                  </span>
                  <span className="text-[#cbd5e1]">•</span>
                  <span className="truncate max-w-[260px]" title={`${system.distro} (${system.kernel})`}>
                    {system.distro || system.platform}
                  </span>
                  <span className="text-[#cbd5e1]">•</span>
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    <Clock className="w-3 h-3 text-[#5b6987]" />
                    Up {formatUptime(system.uptimeSeconds)}
                  </span>
                </>
              )}
              {!system && <span>Loading host telemetry...</span>}
            </div>
          </div>
        </div>

        {/* Right: Live telemetry strip */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* CPU */}
          <div className="flex flex-col min-w-[110px] px-2.5 py-1.5 rounded-md bg-[#f5f7fb] border border-[#e5e8ed]">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-[#5b6987]">
                <Cpu className="w-3 h-3 text-[#0069ff]" />
                CPU
              </span>
              <span className="font-mono font-semibold text-[#031b4e]">
                {cpuPct}%
                {system?.cpuCores ? (
                  <span className="font-normal text-[#5b6987] ml-1">({system.cpuCores}c)</span>
                ) : null}
              </span>
            </div>
            <div className="w-full h-1.5 bg-[#e5e8ed] rounded-full overflow-hidden mt-1.5">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor(cpuPct)}`}
                style={{ width: `${cpuPct}%` }}
              />
            </div>
          </div>

          {/* RAM */}
          <div className="flex flex-col min-w-[146px] px-2.5 py-1.5 rounded-md bg-[#f5f7fb] border border-[#e5e8ed]">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-[#5b6987]">
                <MemoryStick className="w-3 h-3 text-[#0069ff]" />
                RAM
              </span>
              <span className="font-mono font-semibold text-[#031b4e] whitespace-nowrap">
                {system ? `${formatBytes(system.memUsedBytes)} / ${formatBytes(system.memTotalBytes)}` : '—'}
              </span>
            </div>
            <div className="w-full h-1.5 bg-[#e5e8ed] rounded-full overflow-hidden mt-1.5">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor(memPct)}`}
                style={{ width: `${memPct}%` }}
              />
            </div>
          </div>

          {/* Disk */}
          <div className="flex flex-col min-w-[146px] px-2.5 py-1.5 rounded-md bg-[#f5f7fb] border border-[#e5e8ed]">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-[#5b6987]">
                <HardDrive className="w-3 h-3 text-[#0069ff]" />
                Disk
                {system?.diskMount && (
                  <span className="font-mono text-[10px] text-[#5b6987]/80">{system.diskMount}</span>
                )}
              </span>
              <span className="font-mono font-semibold text-[#031b4e] whitespace-nowrap">
                {system ? `${formatBytes(system.diskUsedBytes)} / ${formatBytes(system.diskTotalBytes)}` : '—'}
              </span>
            </div>
            <div className="w-full h-1.5 bg-[#e5e8ed] rounded-full overflow-hidden mt-1.5">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor(diskPct)}`}
                style={{ width: `${diskPct}%` }}
              />
            </div>
          </div>

          {/* Load Avg */}
          <div className="flex flex-col min-w-[126px] px-2.5 py-1.5 rounded-md bg-[#f5f7fb] border border-[#e5e8ed]">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-[#5b6987]">
                <Activity className="w-3 h-3 text-[#0069ff]" />
                Load Avg
              </span>
            </div>
            <div className="font-mono text-[11px] font-semibold text-[#031b4e] mt-1 whitespace-nowrap">
              {loadStr}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};
