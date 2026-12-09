import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  CalendarDays,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
} from 'lucide-react';
import { formatUsd } from '../lib/strategy';
import type { DesktopUpdateState } from '../types/desktop';
import type { PortfolioSummary } from '../types/trading';

export type AppTab = 'active' | 'calendar' | 'journal' | 'analytics';

interface PortfolioBarProps {
  portfolio: PortfolioSummary | null;
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  onNewTrade: () => void;
  onOpenPortfolioModal: () => void;
  updateState?: DesktopUpdateState | null;
  onInstallUpdate?: () => void;
}

export function PortfolioBar({
  portfolio,
  activeTab,
  onTabChange,
  onNewTrade,
  onOpenPortfolioModal,
  updateState,
  onInstallUpdate,
}: PortfolioBarProps) {
  const m = portfolio?.metrics;

  return (
    <header className="glass-header sticky top-0 z-30">
      <div className="mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-3 px-4 sm:px-6">
        {/* Brand */}
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 items-center justify-center rounded-lg border border-[#30D158]/30 bg-white/[0.06] px-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
            <span className="text-[11px] font-bold tracking-wider text-[#F5F5F7]">
              WT<span className="text-[#30D158]">J</span>
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <h1 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">Wavy Trade Journal</h1>
            <span className="hidden text-xs text-[#8E8E93] sm:inline">4H · 1D</span>
          </div>
        </div>

        {/* macOS Frosted Segmented Control */}
        <nav className="flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
          <button
            type="button"
            onClick={() => onTabChange('active')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all ${
              activeTab === 'active'
                ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-[#8E8E93] hover:text-[#F5F5F7]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Active Trades</span>
            {m && (
              <span className="text-[11px] text-[#A1A1AA] tabular-nums">{m.activeCount}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => onTabChange('calendar')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all ${
              activeTab === 'calendar'
                ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-[#8E8E93] hover:text-[#F5F5F7]'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5" />
            <span>Calendar</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('journal')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all ${
              activeTab === 'journal'
                ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-[#8E8E93] hover:text-[#F5F5F7]'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Trade Journal</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('analytics')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all ${
              activeTab === 'analytics'
                ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                : 'text-[#8E8E93] hover:text-[#F5F5F7]'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Analytics</span>
          </button>
        </nav>

        {/* Actions */}
        <div className="flex items-center gap-2">
          {updateState?.status === 'downloaded' && onInstallUpdate && (
            <button
              type="button"
              onClick={onInstallUpdate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#30D158]/40 bg-[#30D158]/15 px-3 py-1.5 text-xs font-medium text-[#30D158] transition-colors hover:bg-[#30D158]/25"
              title="Install downloaded update and restart Wavy Trade Journal"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Update {updateState.version ? `v${updateState.version} ` : ''}Ready · Restart</span>
            </button>
          )}
          {updateState?.status === 'downloading' && (
            <span className="hidden items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-[#A1A1AA] tabular-nums sm:inline-flex">
              <RefreshCw className="h-3 w-3 animate-spin" />
              Updating {Math.round(updateState.percent || 0)}%
            </span>
          )}
          <button
            type="button"
            onClick={onOpenPortfolioModal}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
          >
            <Settings2 className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span className="hidden sm:inline">Portfolio &amp; ETFs</span>
          </button>
          <button
            type="button"
            onClick={onNewTrade}
            className="btn-pro-primary px-3 py-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5 stroke-[2.25]" />
            <span>New Trade</span>
          </button>
        </div>
      </div>
    </header>
  );
}

export function PortfolioOverviewStrip({
  portfolio,
  ibkrConfigured,
  syncingIbkr,
  onQuickIbkrSync,
}: {
  portfolio: PortfolioSummary | null;
  ibkrConfigured?: boolean;
  syncingIbkr?: boolean;
  onQuickIbkrSync?: () => void;
}) {
  const m = portfolio?.metrics;
  const etfs = portfolio?.etfs || [];

  const totalCap = m?.totalCapital || 50000;
  const swingDeployed = m?.swingDeployedUsd || 0;
  const swingTarget = m?.swingTargetUsd || 27500;
  const swingAvail = m?.swingAvailableUsd || 27500;
  const etfActual = m?.etfActualUsd || 0;
  const etfTarget = m?.etfTargetUsd || 15000;
  const cashActual = m?.cashActualUsd || 0;
  const cashTarget = m?.cashTargetUsd || 7500;

  const swingBarPct = Math.min(100, Math.max(0, (swingDeployed / totalCap) * 100));
  const etfBarPct = Math.min(100 - swingBarPct, Math.max(0, (etfActual / totalCap) * 100));
  const cashBarPct = Math.max(0, 100 - swingBarPct - etfBarPct);

  const hasOversized = (m?.oversizedPositions.length || 0) > 0;
  const hasCorrelation = (m?.correlationConflicts.length || 0) > 0;
  const cashBelowReserve = cashActual < cashTarget * 0.9;

  return (
    <section className="space-y-2.5">
      <div className="glass-panel grid grid-cols-1 divide-y divide-white/[0.08] rounded-xl lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        {/* 1. Total Capital */}
        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#8E8E93]">Total Capital</span>
            {ibkrConfigured && onQuickIbkrSync && (
              <button
                type="button"
                onClick={onQuickIbkrSync}
                disabled={syncingIbkr}
                className="btn-pro-ghost px-2 py-0.5 text-[10px]"
                title="Sync NAV, Core ETFs & trades from IBKR Flex (read-only)"
              >
                <RefreshCw className={`h-2.5 w-2.5 ${syncingIbkr ? 'animate-spin' : ''}`} />
                {syncingIbkr ? 'Syncing...' : 'Sync IBKR'}
              </button>
            )}
          </div>
          <div className="mt-1 text-xl font-semibold tracking-tight text-[#F5F5F7] tabular-nums">
            {formatUsd(totalCap)}
          </div>
          <div className="mt-1 text-[11px] text-[#636366] tabular-nums">
            {m?.swingTargetPct ?? 55} / {m?.etfTargetPct ?? 30} / {m?.cashTargetPct ?? 15} Kelly Split
          </div>
          <div className="mt-2.5 flex h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div className="bg-[#30D158]" style={{ width: `${swingBarPct}%` }} title="Deployed Swings" />
            <div className="bg-[#A1A1AA]" style={{ width: `${etfBarPct}%` }} title="Core ETFs" />
            <div className="bg-[#3F3F46]" style={{ width: `${cashBarPct}%` }} title="Cash Reserve" />
          </div>
        </div>

        {/* 2. Swing Pool */}
        <div className="px-5 py-4">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#8E8E93]">Swing Pool ({m?.swingTargetPct ?? 55}%)</span>
            <span className="text-[#636366] tabular-nums">{m?.swingActualPct ?? 0}% used</span>
          </div>
          <div
            className={`mt-1 text-xl font-semibold tracking-tight tabular-nums ${
              swingAvail >= 0 ? 'text-[#F5F5F7]' : 'text-[#FF453A]'
            }`}
          >
            {formatUsd(swingAvail)}
          </div>
          <div className="mt-1 text-[11px] text-[#8E8E93] tabular-nums">
            {formatUsd(swingDeployed)} deployed of {formatUsd(swingTarget)}
          </div>
        </div>

        {/* 3. Core ETFs */}
        <div className="px-5 py-4">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#8E8E93]">Core ETFs ({m?.etfTargetPct ?? 30}%)</span>
            <span className="text-[#636366] tabular-nums">Target {formatUsd(etfTarget)}</span>
          </div>
          <div className="mt-1 text-xl font-semibold tracking-tight text-[#F5F5F7] tabular-nums">
            {formatUsd(etfActual)}
          </div>
          <div className="mt-1 truncate text-[11px] text-[#8E8E93] tabular-nums">
            {etfs.length > 0
              ? etfs.map((e) => `${e.ticker} $${Number(e.value_usd).toLocaleString()}`).join(' · ')
              : 'No ETFs configured'}
          </div>
        </div>

        {/* 4. Cash Reserve */}
        <div className="px-5 py-4">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#8E8E93]">Cash Reserve ({m?.cashTargetPct ?? 15}%)</span>
            <span className="text-[#636366] tabular-nums">{m?.cashActualPct ?? 0}% liquid</span>
          </div>
          <div
            className={`mt-1 text-xl font-semibold tracking-tight tabular-nums ${
              cashBelowReserve ? 'text-[#FF453A]' : 'text-[#F5F5F7]'
            }`}
          >
            {formatUsd(cashActual)}
          </div>
          <div className="mt-1 text-[11px] text-[#8E8E93] tabular-nums">
            Target reserve {formatUsd(cashTarget)}
          </div>
        </div>
      </div>

      {/* Risk & Correlation Guardrail Alerts */}
      {(hasOversized || hasCorrelation || cashBelowReserve) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {m?.oversizedPositions.map((op) => (
            <div
              key={op.id}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5B84B]/30 bg-[#E5B84B]/[0.07] px-3 py-1.5 text-[#E5B84B]"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                <strong>{op.ticker}</strong> oversized for Beta {op.beta_1y.toFixed(2)}: {op.pctOfSwingPool}% of swing pool (max {op.maxAllowedPct}%)
              </span>
            </div>
          ))}
          {m?.correlationConflicts.map((cc, i) => (
            <div
              key={`${cc.type}-${cc.label}-${i}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/[0.07] px-3 py-1.5 text-[#FF6961]"
            >
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>
                Correlation Alert ({cc.type}: <strong>{cc.label}</strong>): {cc.tickers.join(' + ')}
              </span>
            </div>
          ))}
          {cashBelowReserve && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/[0.07] px-3 py-1.5 text-[#FF6961]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                Black Swan Cash Reserve below 15% buffer ({formatUsd(cashActual)} vs {formatUsd(cashTarget)})
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
