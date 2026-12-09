import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './lib/api';
import type { DesktopUpdateState } from './types/desktop';
import type { IbkrConfigStatus, PortfolioSummary, Trade } from './types/trading';
import { PortfolioBar, PortfolioOverviewStrip, type AppTab } from './components/PortfolioBar';
import { EtfManagerModal } from './components/EtfManagerModal';
import { OnboardingModal } from './components/OnboardingModal';
import { NewTradeModal } from './components/NewTradeModal';
import { ActiveTradesView } from './components/ActiveTradesView';
import { CalendarView } from './components/CalendarView';
import { TradeJournalView } from './components/TradeJournalView';
import { AnalyticsView } from './components/AnalyticsView';
import { BuybackModal, CloseTradeModal, PartialExitModal } from './components/PartialAndExitModals';
import { ChartLightbox } from './components/ChartDropzone';
import { LuxuryBackdrop } from './components/LuxuryBackdrop';

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('active');
  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [ibkrConfig, setIbkrConfig] = useState<IbkrConfigStatus | null>(null);
  const [syncingIbkr, setSyncingIbkr] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [showPortfolioModal, setShowPortfolioModal] = useState(false);
  const [showTradeModal, setShowTradeModal] = useState(false);
  const [editingTrade, setEditingTrade] = useState<Trade | null>(null);
  const [prefillEntryDate, setPrefillEntryDate] = useState<string | null>(null);
  const [partialTrade, setPartialTrade] = useState<Trade | null>(null);
  const [buybackTrade, setBuybackTrade] = useState<Trade | null>(null);
  const [closingTrade, setClosingTrade] = useState<Trade | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setError(null);
      const [p, t, ibkr] = await Promise.all([
        api.getPortfolio(),
        api.getTrades(),
        api.getIbkrConfig().catch(() => null),
      ]);
      setPortfolio(p);
      setTrades(t);
      if (ibkr) setIbkrConfig(ibkr);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to local API');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleQuickIbkrSync = useCallback(async () => {
    setSyncingIbkr(true);
    try {
      setError(null);
      await api.syncIbkr({ dryRun: false });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'IBKR Flex sync failed');
    } finally {
      setSyncingIbkr(false);
    }
  }, [loadAll]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    const desktop = window.apexDesktop;
    if (!desktop?.isDesktop) return;
    desktop.getVersion().then(setAppVersion).catch(() => {});
    desktop.getUpdateState().then(setUpdateState).catch(() => {});
    return desktop.onUpdateState((next) => setUpdateState(next));
  }, []);

  const showOnboarding =
    !loading &&
    Boolean(portfolio) &&
    portfolio?.config.onboarding_completed === false &&
    trades.length === 0;

  const activeTrades = useMemo(
    () => trades.filter((t) => (t.status === 'OPEN' || t.status === 'PARTIAL') && !t.is_demo),
    [trades]
  );

  return (
    <div className="relative z-0 min-h-screen text-[#F5F5F7]">
      <LuxuryBackdrop />
      <PortfolioBar
        portfolio={portfolio}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onNewTrade={() => {
          setEditingTrade(null);
          setPrefillEntryDate(null);
          setShowTradeModal(true);
        }}
        onOpenPortfolioModal={() => setShowPortfolioModal(true)}
        updateState={updateState}
        onInstallUpdate={() => {
          void window.apexDesktop?.installUpdate();
        }}
      />

      <main className="mx-auto max-w-[1360px] space-y-6 px-4 py-6 sm:px-6">
        <PortfolioOverviewStrip
          portfolio={portfolio}
          ibkrConfigured={Boolean(ibkrConfig?.configured)}
          syncingIbkr={syncingIbkr}
          onQuickIbkrSync={handleQuickIbkrSync}
        />

        {error && (
          <div className="glass-panel rounded-xl border-[#FF453A]/40 bg-[#FF453A]/[0.08] px-4 py-3 text-xs text-[#FF6961]">
            {error} — Ensure the backend server is running (<code className="text-white">npm.cmd run dev</code>).
          </div>
        )}

        {loading ? (
          <div className="glass-panel rounded-xl p-12 text-center text-xs text-[#8E8E93]">
            Loading local SQLite trading journal...
          </div>
        ) : (
          <>
            {activeTab === 'active' && (
              <ActiveTradesView
                trades={trades}
                onRefresh={loadAll}
                onNewTrade={() => {
                  setEditingTrade(null);
                  setPrefillEntryDate(null);
                  setShowTradeModal(true);
                }}
                onEditTrade={(t) => {
                  setEditingTrade(t);
                  setPrefillEntryDate(null);
                  setShowTradeModal(true);
                }}
                onPartialExit={(t) => setPartialTrade(t)}
                onBuyback={(t) => setBuybackTrade(t)}
                onCloseTrade={(t) => setClosingTrade(t)}
                onPreviewChart={(src) => setLightboxSrc(src)}
              />
            )}

            {activeTab === 'calendar' && (
              <CalendarView
                trades={trades}
                portfolio={portfolio}
                disableHotkeys={
                  showTradeModal ||
                  showPortfolioModal ||
                  Boolean(partialTrade || buybackTrade || closingTrade || lightboxSrc)
                }
                onNewTradeOnDate={(iso) => {
                  setEditingTrade(null);
                  setPrefillEntryDate(iso);
                  setShowTradeModal(true);
                }}
                onEditTrade={(t) => {
                  setEditingTrade(t);
                  setPrefillEntryDate(null);
                  setShowTradeModal(true);
                }}
                onPartialExit={(t) => setPartialTrade(t)}
                onBuyback={(t) => setBuybackTrade(t)}
                onCloseTrade={(t) => setClosingTrade(t)}
                onPreviewChart={(src) => setLightboxSrc(src)}
              />
            )}

            {activeTab === 'journal' && (
              <TradeJournalView
                trades={trades}
                onRefresh={loadAll}
                onEditTrade={(t) => {
                  setEditingTrade(t);
                  setPrefillEntryDate(null);
                  setShowTradeModal(true);
                }}
                onPreviewChart={(src) => setLightboxSrc(src)}
              />
            )}

            {activeTab === 'analytics' && <AnalyticsView trades={trades} portfolio={portfolio} />}
          </>
        )}
      </main>

      {showPortfolioModal && portfolio && (
        <EtfManagerModal
          portfolio={portfolio}
          updateState={updateState}
          appVersion={appVersion}
          onClose={() => setShowPortfolioModal(false)}
          onUpdated={loadAll}
        />
      )}

      {showOnboarding && portfolio && (
        <OnboardingModal portfolio={portfolio} onCompleted={loadAll} />
      )}

      {showTradeModal && (
        <NewTradeModal
          portfolio={portfolio}
          activeTrades={activeTrades}
          editingTrade={editingTrade}
          initialEntryDate={prefillEntryDate}
          onClose={() => {
            setShowTradeModal(false);
            setEditingTrade(null);
            setPrefillEntryDate(null);
          }}
          onSaved={loadAll}
          onPreviewChart={(src) => setLightboxSrc(src)}
        />
      )}

      {partialTrade && (
        <PartialExitModal
          trade={partialTrade}
          onClose={() => setPartialTrade(null)}
          onDone={loadAll}
        />
      )}

      {buybackTrade && (
        <BuybackModal
          trade={buybackTrade}
          onClose={() => setBuybackTrade(null)}
          onDone={loadAll}
        />
      )}

      {closingTrade && (
        <CloseTradeModal
          trade={closingTrade}
          onClose={() => setClosingTrade(null)}
          onDone={loadAll}
          onPreviewChart={(src) => setLightboxSrc(src)}
        />
      )}

      <ChartLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </div>
  );
}

export default App;
