import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './lib/api';
import { useTabCarousel } from './lib/useTabCarousel';
import type { DesktopUpdateState } from './types/desktop';
import type { IbkrConfigStatus, MonthlyNote, PortfolioSummary, Trade } from './types/trading';
import { PortfolioBar, PortfolioOverviewStrip, type AppTab } from './components/PortfolioBar';
import { EtfManagerModal } from './components/EtfManagerModal';
import { SettingsModal } from './components/SettingsModal';
import { OnboardingModal } from './components/OnboardingModal';
import { NewTradeModal } from './components/NewTradeModal';
import { MonthlyReviewModal } from './components/MonthlyReviewModal';
import { ActiveTradesView } from './components/ActiveTradesView';
import { CalendarView } from './components/CalendarView';
import { TradeJournalView } from './components/TradeJournalView';
import { AnalyticsView } from './components/AnalyticsView';
import { BuybackModal, CloseTradeModal, PartialExitModal } from './components/PartialAndExitModals';
import { ChartLightbox } from './components/ChartDropzone';
import { CsvImportModal } from './components/CsvImportModal';
import { VaudTaxModal } from './components/VaudTaxModal';
import { LuxuryBackdrop } from './components/LuxuryBackdrop';

const APP_TABS: AppTab[] = ['active', 'calendar', 'journal', 'analytics'];

export function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('active');
  const [showExamples, setShowExamples] = useState(false);
  const [showPaperTrades, setShowPaperTrades] = useState(false);
  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [monthlyNotes, setMonthlyNotes] = useState<MonthlyNote[]>([]);
  const [ibkrConfig, setIbkrConfig] = useState<IbkrConfigStatus | null>(null);
  const [syncingIbkr, setSyncingIbkr] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [showPortfolioModal, setShowPortfolioModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showCsvImportModal, setShowCsvImportModal] = useState(false);
  const [showVaudTaxModal, setShowVaudTaxModal] = useState(false);
  const [showMonthlyReview, setShowMonthlyReview] = useState(false);
  const [reviewInitialMonthKey, setReviewInitialMonthKey] = useState<string | null>(null);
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
      const [p, t, ibkr, notes] = await Promise.all([
        api.getPortfolio(),
        api.getTrades(),
        api.getIbkrConfig().catch(() => null),
        api.getMonthlyNotes().catch(() => [] as MonthlyNote[]),
      ]);
      setPortfolio(p);
      setTrades(t);
      setMonthlyNotes(notes);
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

  const isOverlayOpen =
    showTradeModal ||
    showPortfolioModal ||
    showSettingsModal ||
    showCsvImportModal ||
    showMonthlyReview ||
    showOnboarding ||
    Boolean(partialTrade || buybackTrade || closingTrade || lightboxSrc);

  const {
    carouselRef: tabCarouselRef,
    activeIndex: activeTabIndex,
    previewIndex: previewTabIndex,
    displayedTab,
    isDragging: isDraggingTabs,
    slideDirection: tabSlideDirection,
    clearSlideDirection: clearTabSlideDirection,
    navigateToTab,
    carouselHandlers: tabCarouselHandlers,
  } = useTabCarousel({
    tabs: APP_TABS,
    activeTab,
    onChangeTab: setActiveTab,
    disabled: loading || isOverlayOpen,
  });

  const activeTrades = useMemo(
    () => trades.filter((t) => (t.status === 'OPEN' || t.status === 'PARTIAL') && !t.is_demo && !t.is_paper),
    [trades]
  );

  const latestCarryForwardRule = useMemo(() => {
    const withRules = monthlyNotes
      .filter((n) => (n.rule_to_carry_forward || '').trim().length > 0)
      .sort((a, b) => b.month_key.localeCompare(a.month_key));
    if (withRules.length === 0) return null;
    return {
      monthKey: withRules[0].month_key,
      rule: withRules[0].rule_to_carry_forward.trim(),
    };
  }, [monthlyNotes]);

  const openMonthlyReview = useCallback((monthKey?: string | null) => {
    setReviewInitialMonthKey(monthKey ?? null);
    setShowMonthlyReview(true);
  }, []);

  return (
    <div className="relative z-0 min-h-screen text-[#F5F5F7]">
      <LuxuryBackdrop />
      <PortfolioBar
        portfolio={portfolio}
        activeTab={displayedTab}
        onTabChange={navigateToTab}
        onNewTrade={() => {
          setEditingTrade(null);
          setPrefillEntryDate(null);
          setShowTradeModal(true);
        }}
        onOpenPortfolioModal={() => setShowPortfolioModal(true)}
        onOpenSettingsModal={() => setShowSettingsModal(true)}
        updateState={updateState}
        onInstallUpdate={() => {
          void window.apexDesktop?.installUpdate();
        }}
      />

      <main className="py-6">
        <div className="mx-auto max-w-[1360px] space-y-6 px-4 sm:px-6">
          {portfolio ? (
            <PortfolioOverviewStrip
              portfolio={portfolio}
              ibkrConfigured={Boolean(ibkrConfig?.configured)}
              syncingIbkr={syncingIbkr}
              onQuickIbkrSync={handleQuickIbkrSync}
            />
          ) : loading ? (
            <div className="glass-panel grid grid-cols-1 divide-y divide-white/[0.08] rounded-xl lg:grid-cols-4 lg:divide-x lg:divide-y-0">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="space-y-2 px-5 py-4">
                  <div className="h-3 w-24 animate-pulse rounded bg-white/[0.06]" />
                  <div className="h-6 w-32 animate-pulse rounded bg-white/[0.08]" />
                  <div className="h-3 w-28 animate-pulse rounded bg-white/[0.05]" />
                </div>
              ))}
            </div>
          ) : null}

          {error && (
            <div className="glass-panel flex flex-wrap items-center justify-between gap-2 rounded-xl border-[#FF453A]/40 bg-[#FF453A]/[0.08] px-4 py-3 text-xs text-[#FF6961]">
              <span>
                {error}
                {/failed to fetch|connect|network|api/i.test(error) && !window.apexDesktop?.isDesktop && (
                  <>
                    {' '}
                    — Ensure the backend server is running (<code className="text-white">npm.cmd run dev</code>).
                  </>
                )}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="rounded-md border border-[#FF453A]/40 bg-[#FF453A]/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#FF453A]/25"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="rounded-md px-2 py-1 text-[11px] text-[#FF6961] hover:bg-white/10 hover:text-white"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </div>

        {loading ? (
          <div className="mx-auto mt-6 max-w-[1360px] px-4 sm:px-6">
            <div className="glass-panel rounded-xl p-12 text-center text-xs text-[#8E8E93]">
              Loading local SQLite trading journal...
            </div>
          </div>
        ) : (
          <div
            ref={tabCarouselRef}
            {...tabCarouselHandlers}
            className={`app-tab-snap-scroller mt-6 flex items-start ${
              isDraggingTabs ? 'cursor-grabbing select-none' : ''
            } ${isOverlayOpen ? 'overflow-x-hidden' : ''}`}
          >
            {APP_TABS.map((tab, idx) => {
              const isCurr = idx === activeTabIndex;
              const isNear =
                Math.abs(idx - activeTabIndex) <= 1 ||
                Math.abs(idx - previewTabIndex) <= 1;

              return (
                <div
                  key={tab}
                  className={`app-tab-snap-panel ${
                    !isCurr ? 'max-h-[calc(100vh-14rem)] overflow-hidden' : ''
                  } ${
                    isCurr && tabSlideDirection === 'next'
                      ? 'tab-slide-next'
                      : isCurr && tabSlideDirection === 'prev'
                      ? 'tab-slide-prev'
                      : ''
                  }`}
                  onAnimationEnd={() => {
                    if (isCurr) clearTabSlideDirection();
                  }}
                >
                  <div className="mx-auto max-w-[1360px] px-4 sm:px-6">
                    {!isNear ? (
                      <div className="h-40" aria-hidden="true" />
                    ) : tab === 'active' ? (
                      <ActiveTradesView
                        trades={trades}
                        portfolio={portfolio}
                        showExamples={showExamples}
                        onToggleExamples={() => setShowExamples((v) => !v)}
                        showPaperTrades={showPaperTrades}
                        onTogglePaperTrades={() => setShowPaperTrades((v) => !v)}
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
                    ) : tab === 'calendar' ? (
                      <CalendarView
                        trades={trades}
                        portfolio={portfolio}
                        monthlyNotes={monthlyNotes}
                        showExamples={showExamples}
                        onSetShowExamples={setShowExamples}
                        showPaperTrades={showPaperTrades}
                        onSetShowPaperTrades={setShowPaperTrades}
                        onOpenMonthlyReview={openMonthlyReview}
                        disableHotkeys={
                          activeTab !== 'calendar' ||
                          showTradeModal ||
                          showPortfolioModal ||
                          showSettingsModal ||
                          showCsvImportModal ||
                          showMonthlyReview ||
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
                    ) : tab === 'journal' ? (
                      <TradeJournalView
                        trades={trades}
                        portfolio={portfolio}
                        showExamples={showExamples}
                        onSetShowExamples={setShowExamples}
                        showPaperTrades={showPaperTrades}
                        onSetShowPaperTrades={setShowPaperTrades}
                        onOpenMonthlyReview={() => openMonthlyReview(null)}
                        onRefresh={loadAll}
                        onEditTrade={(t) => {
                          setEditingTrade(t);
                          setPrefillEntryDate(null);
                          setShowTradeModal(true);
                        }}
                        onPreviewChart={(src) => setLightboxSrc(src)}
                        onOpenCsvImport={() => setShowCsvImportModal(true)}
                      />
                    ) : (
                      <AnalyticsView
                        trades={trades}
                        portfolio={portfolio}
                        showExamples={showExamples}
                        onToggleExamples={() => setShowExamples((v) => !v)}
                        showPaperTrades={showPaperTrades}
                        onTogglePaperTrades={() => setShowPaperTrades((v) => !v)}
                        isActiveTab={activeTab === 'analytics'}
                        onOpenVaudTax={() => setShowVaudTaxModal(true)}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {showPortfolioModal && portfolio && (
        <EtfManagerModal
          portfolio={portfolio}
          onClose={() => setShowPortfolioModal(false)}
          onUpdated={loadAll}
        />
      )}

      {showSettingsModal && (
        <SettingsModal
          portfolio={portfolio}
          updateState={updateState}
          appVersion={appVersion}
          onClose={() => setShowSettingsModal(false)}
          onUpdated={loadAll}
          onOpenCsvImport={() => setShowCsvImportModal(true)}
          onOpenVaudTax={() => setShowVaudTaxModal(true)}
        />
      )}

      {showVaudTaxModal && <VaudTaxModal onClose={() => setShowVaudTaxModal(false)} />}

      {showCsvImportModal && (
        <CsvImportModal
          onClose={() => setShowCsvImportModal(false)}
          onImported={loadAll}
        />
      )}

      {showOnboarding && portfolio && (
        <OnboardingModal portfolio={portfolio} onCompleted={loadAll} />
      )}

      {showMonthlyReview && (
        <MonthlyReviewModal
          trades={trades}
          portfolio={portfolio}
          monthlyNotes={monthlyNotes}
          initialMonthKey={reviewInitialMonthKey}
          onClose={() => {
            setShowMonthlyReview(false);
            setReviewInitialMonthKey(null);
          }}
          onRefresh={loadAll}
          onPreviewChart={(src) => setLightboxSrc(src)}
          onEditTrade={(t) => {
            setEditingTrade(t);
            setPrefillEntryDate(null);
            setShowTradeModal(true);
          }}
        />
      )}

      {showTradeModal && (
        <NewTradeModal
          portfolio={portfolio}
          activeTrades={activeTrades}
          editingTrade={editingTrade}
          initialEntryDate={prefillEntryDate}
          carryForwardRule={latestCarryForwardRule}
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
