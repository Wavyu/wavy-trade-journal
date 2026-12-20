import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  CalendarDays,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  Settings,
  Settings2,
  ShieldAlert,
} from 'lucide-react';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import { formatMoney } from '../lib/strategy';
import type { DesktopUpdateState } from '../types/desktop';
import type { PortfolioSummary } from '../types/trading';

export type AppTab = 'active' | 'calendar' | 'journal' | 'analytics';

interface PortfolioBarProps {
  portfolio: PortfolioSummary | null;
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  onNewTrade: () => void;
  onOpenPortfolioModal: () => void;
  onOpenSettingsModal: () => void;
  updateState?: DesktopUpdateState | null;
  onInstallUpdate?: () => void;
}

export function PortfolioBar({
  portfolio,
  activeTab,
  onTabChange,
  onNewTrade,
  onOpenPortfolioModal,
  onOpenSettingsModal,
  updateState,
  onInstallUpdate,
}: PortfolioBarProps) {
  const m = portfolio?.metrics;
  const [isDevInstance, setIsDevInstance] = useState(false);

  useEffect(() => {
    window.apexDesktop
      ?.getWindowMeta?.()
      .then((meta) => {
        if (meta?.isDevInstance) setIsDevInstance(true);
      })
      .catch(() => {});
  }, []);

  return (
    <header className="glass-header app-drag-region sticky top-0 z-30">
      <div className="desktop-titlebar-inset mx-auto flex h-14 max-w-[1360px] flex-nowrap items-center justify-between gap-2 px-4 sm:px-6 xl:gap-3">
        {/* Brand */}
        <div className="flex shrink-0 select-none items-center gap-2.5 whitespace-nowrap">
          <div className="flex h-7 items-center justify-center rounded-lg border border-[#30D158]/30 bg-white/[0.06] px-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
            <span className="text-[11px] font-bold tracking-wider text-[#F5F5F7]">
              WT<span className="text-[#30D158]">J</span>
            </span>
          </div>
          {isDevInstance && (
            <span className="rounded border border-[#E5B84B]/40 bg-[#E5B84B]/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-[#E5B84B]">
              DEV
            </span>
          )}
          <div className="flex items-baseline gap-2">
            <h1 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">Wavy Trade Journal</h1>
            <span className="hidden text-xs text-[#8E8E93] xl:inline">4H · 1D</span>
          </div>
        </div>

        {/* macOS Frosted Segmented Control */}
        <nav className="app-no-drag flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
          <button
            type="button"
            onClick={() => onTabChange('active')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all xl:px-3 ${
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
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all xl:px-3 ${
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
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all xl:px-3 ${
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
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-all xl:px-3 ${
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
        <div className="app-no-drag flex shrink-0 items-center gap-2 whitespace-nowrap">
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
          {updateState?.status === 'available' && updateState.manualDownloadUrl && onInstallUpdate && (
            <button
              type="button"
              onClick={onInstallUpdate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#30D158]/40 bg-[#30D158]/15 px-3 py-1.5 text-xs font-medium text-[#30D158] transition-colors hover:bg-[#30D158]/25"
              title="Open GitHub Releases to download the latest macOS update"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Update {updateState.version ? `v${updateState.version} ` : ''}Available</span>
            </button>
          )}
          {updateState?.status === 'downloading' && (
            <span className="hidden items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-[#A1A1AA] tabular-nums sm:inline-flex">
              <RefreshCw className="h-3 w-3 animate-spin" />
              Updating {Math.round(updateState.percent || 0)}%
            </span>
          )}
          <PrivacyBlurMenu />
          <button
            type="button"
            onClick={onOpenSettingsModal}
            aria-label="Open Settings"
            title="Settings (Theme, Background, IBKR & Backups)"
            className="btn-pro-ghost px-2 py-1.5 text-xs"
          >
            <Settings className="h-3.5 w-3.5 text-[#A1A1AA]" />
          </button>
          <button
            type="button"
            onClick={onOpenPortfolioModal}
            className="btn-pro-ghost px-3 py-1.5 text-xs"
          >
            <Settings2 className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span className="hidden lg:inline">Portfolio &amp; ETFs</span>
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

function PrivacyBlurMenu() {
  const { blurPortfolio, blurPnl, toggleBlurPortfolio, toggleBlurPnl } = usePrivacy();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const anyBlurred = blurPortfolio || blurPnl;
  const activeSummary =
    blurPortfolio && blurPnl
      ? 'Blurred: Portfolio & P&L'
      : blurPortfolio
      ? 'Blurred: Portfolio Balances'
      : blurPnl
      ? 'Blurred: P&L Amounts'
      : 'Privacy Blur';

  useEffect(() => {
    if (!open) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={activeSummary}
        title={activeSummary}
        className={`btn-pro-ghost px-2 py-1.5 text-xs ${
          anyBlurred || open ? '!border-white/[0.2] !bg-white/[0.11] text-[#F5F5F7]' : ''
        }`}
      >
        {anyBlurred ? (
          <EyeOff className="h-3.5 w-3.5 text-[#F5F5F7]" />
        ) : (
          <Eye className="h-3.5 w-3.5 text-[#A1A1AA]" />
        )}
        {anyBlurred && (
          <span className="h-1.5 w-1.5 rounded-full bg-[#30D158]" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div
          role="menu"
          className="glass-modal absolute right-0 top-full z-50 mt-2 w-64 rounded-xl p-2"
        >
          <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
            Privacy Blur
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={blurPortfolio}
            onClick={toggleBlurPortfolio}
            className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.06]"
          >
            <div>
              <div className="text-xs font-medium text-[#F5F5F7]">Portfolio Balances</div>
              <div className="text-[11px] text-[#8E8E93]">Capital, pools, ETFs &amp; cash</div>
            </div>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                blurPortfolio ? 'bg-[#30D158]' : 'bg-white/[0.14]'
              }`}
            >
              <span
                className={`h-3 w-3 rounded-full bg-white shadow transition-transform ${
                  blurPortfolio ? 'translate-x-3' : 'translate-x-0'
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={blurPnl}
            onClick={toggleBlurPnl}
            className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.06]"
          >
            <div>
              <div className="text-xs font-medium text-[#F5F5F7]">P&amp;L Amounts</div>
              <div className="text-[11px] text-[#8E8E93]">Realized &amp; unrealized P&amp;L</div>
            </div>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                blurPnl ? 'bg-[#30D158]' : 'bg-white/[0.14]'
              }`}
            >
              <span
                className={`h-3 w-3 rounded-full bg-white shadow transition-transform ${
                  blurPnl ? 'translate-x-3' : 'translate-x-0'
                }`}
              />
            </span>
          </button>
        </div>
      )}
    </div>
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
  const { blurPortfolio } = usePrivacy();
  const heroBlurClass = getBlurClass(blurPortfolio, 'hero');
  const subBlurClass = getBlurClass(blurPortfolio, 'sm');

  const m = portfolio?.metrics;
  const etfs = portfolio?.etfs || [];
  const baseCurrency = m?.baseCurrency || portfolio?.config.base_currency || 'USD';

  const totalCap = m?.totalCapital ?? 0;
  const swingDeployed = m?.swingDeployedUsd ?? 0;
  const swingTarget = m?.swingTargetUsd ?? 0;
  const swingAvail = m?.swingAvailableUsd ?? 0;
  const etfActual = m?.etfActualUsd ?? 0;
  const etfTarget = m?.etfTargetUsd ?? 0;
  const cashActual = m?.cashActualUsd ?? 0;
  const cashTarget = m?.cashTargetUsd ?? 0;
  const swingPoolUsedPct =
    m?.swingPoolUsedPct ?? (swingTarget > 0 ? Number(((swingDeployed / swingTarget) * 100).toFixed(1)) : 0);

  const swingBarPct = totalCap > 0 ? Math.min(100, Math.max(0, (swingDeployed / totalCap) * 100)) : 0;
  const etfBarPct = totalCap > 0 ? Math.min(100 - swingBarPct, Math.max(0, (etfActual / totalCap) * 100)) : 0;
  const cashBarPct = Math.max(0, 100 - swingBarPct - etfBarPct);

  const hasOversized = (m?.oversizedPositions.length || 0) > 0;
  const hasCorrelation = (m?.correlationConflicts.length || 0) > 0;
  const hasOpenRiskExceeded = Boolean(m?.openRiskExceeded);
  const cashBelowReserve = cashTarget > 0 && cashActual < cashTarget * 0.9;

  return (
    <section className="space-y-2.5">
      <div className="glass-panel grid grid-cols-1 divide-y divide-white/[0.08] rounded-xl lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        {/* 1. Total Capital */}
        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-[#8E8E93]">Total Capital</span>
              <span className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.2 text-[9px] font-medium text-[#A1A1AA]">
                {baseCurrency}
              </span>
            </div>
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
            <span className={heroBlurClass}>{formatMoney(totalCap, baseCurrency)}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-[#636366] tabular-nums">
            <span>{m?.swingTargetPct ?? 55} / {m?.etfTargetPct ?? 30} / {m?.cashTargetPct ?? 15} Kelly Split</span>
            {m && ((m.activeCount ?? 0) > 0 || etfActual > 0) && (
              <span className="text-[#8E8E93]">· Beta {Number(m.totalPortfolioBeta ?? 0).toFixed(2)}x</span>
            )}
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
            <span className="text-[#636366] tabular-nums">{swingPoolUsedPct}% of pool used</span>
          </div>
          <div
            className={`mt-1 text-xl font-semibold tracking-tight tabular-nums ${
              swingAvail >= 0 ? 'text-[#F5F5F7]' : 'text-[#FF453A]'
            }`}
          >
            <span className={heroBlurClass}>{formatMoney(swingAvail, baseCurrency)}</span>
          </div>
          <div className="mt-1 text-[11px] text-[#8E8E93] tabular-nums">
            <span className={subBlurClass}>{formatMoney(swingDeployed, baseCurrency)}</span> deployed of{' '}
            <span className={subBlurClass}>{formatMoney(swingTarget, baseCurrency)}</span>
          </div>
          {m && m.activeCount > 0 && (
            <div className="mt-1 text-[10px] text-[#8E8E93] tabular-nums">
              Swing Beta <span className="text-[#D4D4D8]">{Number(m.weightedSwingBeta ?? 0).toFixed(2)}x</span> · Open Risk{' '}
              <span className={hasOpenRiskExceeded ? 'font-medium text-[#E5B84B]' : 'text-[#D4D4D8]'}>
                <span className={subBlurClass}>{formatMoney(m.totalOpenRiskUsd ?? 0, baseCurrency, false, 0)}</span> ({m.totalOpenRiskPct ?? 0}%)
              </span>
            </div>
          )}
        </div>

        {/* 3. Core ETFs */}
        <div className="px-5 py-4">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#8E8E93]">Core ETFs ({m?.etfTargetPct ?? 30}%)</span>
            <span className="text-[#636366] tabular-nums">
              Target <span className={subBlurClass}>{formatMoney(etfTarget, baseCurrency)}</span>
            </span>
          </div>
          <div className="mt-1 text-xl font-semibold tracking-tight text-[#F5F5F7] tabular-nums">
            <span className={heroBlurClass}>{formatMoney(etfActual, baseCurrency)}</span>
          </div>
          <div className="mt-0.5 truncate py-0.5 text-[11px] text-[#8E8E93] tabular-nums">
            {etfs.length > 0
              ? etfs.map((e, idx) => (
                  <span key={e.id ?? `${e.ticker}-${idx}`}>
                    {idx > 0 && ' · '}
                    {e.ticker}{' '}
                    <span className={subBlurClass}>
                      {formatMoney(Number(e.value_usd), e.currency || baseCurrency, false, 0)}
                    </span>
                  </span>
                ))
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
            <span className={heroBlurClass}>{formatMoney(cashActual, baseCurrency)}</span>
          </div>
          <div className="mt-1 text-[11px] text-[#8E8E93] tabular-nums">
            Target reserve <span className={subBlurClass}>{formatMoney(cashTarget, baseCurrency)}</span>
          </div>
        </div>
      </div>

      {/* Risk & Correlation Guardrail Alerts */}
      {(hasOversized || hasCorrelation || hasOpenRiskExceeded || cashBelowReserve) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {hasOpenRiskExceeded && m && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5B84B]/35 bg-[#E5B84B]/[0.08] px-3 py-1.5 text-[#E5B84B]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                Combined Open Stop Risk ({m.totalOpenRiskPct}%) exceeds {m.maxOpenRiskPct}% swing pool cap (
                <span className={subBlurClass}>{formatMoney(m.totalOpenRiskUsd ?? 0, baseCurrency, false, 0)}</span> at risk across {m.activeCount} trades · Swing Beta {Number(m.weightedSwingBeta ?? 0).toFixed(2)}x)
              </span>
            </div>
          )}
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
                Black Swan Cash Reserve below {m?.cashTargetPct ?? 15}% buffer ·{' '}
                <span className={subBlurClass}>{formatMoney(cashActual, baseCurrency)}</span> vs{' '}
                <span className={subBlurClass}>{formatMoney(cashTarget, baseCurrency)}</span>
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
