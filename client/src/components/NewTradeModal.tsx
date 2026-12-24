import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  GitCompareArrows,
  Info,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import {
  DEFAULT_CORRELATION_WINDOW,
  MAX_COMPARE_CANDIDATES,
  rankPortfolioCombinations,
} from '../../../shared/stockComparison.js';
import { api } from '../lib/api';
import { getLocalTodayIso } from '../lib/calendar';
import { useTabCarousel } from '../lib/useTabCarousel';
import {
  addTradingDays,
  calcBouncePct,
  DEFAULT_BASE_MAX_POS_PCT,
  DEFAULT_IBKR_FEE_PLAN,
  estimateIbkrCommission,
  evaluatePreTradeGuardrails,
  formatMoney,
  formatPrice,
  getCurrencyShortLabel,
  IBKR_FEE_PLAN_STORAGE_KEY,
  MAX_STOP_LOSS_PCT,
  MIN_REVERSAL_BOUNCE_PCT,
  MIN_STOP_LOSS_PCT,
  normalizeIbkrFeePlan,
  type IbkrFeePlan,
} from '../lib/strategy';
import {
  ENTRY_LINE_LABELS,
  SKIP_REASON_PRESETS,
  SUPPORTED_CURRENCIES,
  type AnalystRating,
  type CompareCandidateData,
  type CompareManualChecklist,
  type ComparePreferences,
  type EntryLineType,
  type MarketSearchResult,
  type MarketSnapshot,
  type MarketStructure,
  type PersistedCompareState,
  type PortfolioSummary,
  type SuggestedTradePick,
  type Timeframe,
  type Trade,
  type TradeFormData,
} from '../types/trading';
import { ChartDropzone } from './ChartDropzone';
import { GammaExposureCard } from './GammaExposureCard';
import { SectorRotationCard } from './SectorRotationCard';
import { DEFAULT_MANUAL_CHECKLIST, StockCompareView } from './StockCompareView';

type TradeModalTab = 'compare' | 'real' | 'paper';
const MODAL_TABS: readonly TradeModalTab[] = ['compare', 'real', 'paper'];
// Session-only tab memory: persists across closing/reopening the modal, resets when the app closes
let lastSessionModalTab: TradeModalTab = 'real';

const DEFAULT_COMPARE_PREFERENCES: ComparePreferences = {
  slotsToFill: null,
  diversifySectors: true,
  maxSwingPool: false,
  riskProfile: 'balanced',
  correlationPreference: -1,
  correlationWindow: DEFAULT_CORRELATION_WINDOW,
};

const EMPTY_COMPARE_STATE: PersistedCompareState = {
  tickers: [],
  manualChecklists: {},
  preferences: DEFAULT_COMPARE_PREFERENCES,
  bundle: null,
};

// In-memory mirror hydrated from disk (/api/preferences/compare) so reopening the modal is instant
// while persisting across full desktop app shutdowns (independent of Electron's ephemeral port)
let sessionCompareCache: PersistedCompareState | null = null;

interface NewTradeModalProps {
  portfolio: PortfolioSummary | null;
  activeTrades: Trade[];
  editingTrade?: Trade | null;
  initialEntryDate?: string | null;
  carryForwardRule?: { monthKey: string; rule: string } | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onPreviewChart: (path: string) => void;
}

function buildInitialForm(
  trade?: Trade | null,
  initialEntryDate?: string | null,
  defaultCurrency = 'USD',
  defaultPositionSize = 2500
): TradeFormData {
  if (trade) {
    return {
      ticker: trade.ticker,
      company_name: trade.company_name,
      currency: trade.currency || defaultCurrency,
      fx_rate_to_base: trade.fx_rate_to_base > 0 ? trade.fx_rate_to_base : 1,
      sector: trade.sector,
      correlation_group: trade.correlation_group,
      timeframe: trade.timeframe,
      entry_date: trade.entry_date,
      entry_price: trade.entry_price,
      planned_entry_price: trade.planned_entry_price ?? null,
      current_price: trade.current_price,
      position_size_usd: trade.position_size_usd,
      fees_usd: trade.fees_usd ?? 0,
      fees_estimated: Boolean(trade.fees_estimated),
      market_cap_m: trade.market_cap_m,
      beta_1y: trade.beta_1y,
      analyst_rating: trade.analyst_rating,
      rsi_14: trade.rsi_14,
      dd_score: trade.dd_score,
      fear_greed_index: trade.fear_greed_index,
      entry_line_type: trade.entry_line_type,
      htf_bounce_confirmed: trade.htf_bounce_confirmed,
      ltf_confluence: trade.ltf_confluence,
      no_body_cross_confirmed: trade.no_body_cross_confirmed,
      historical_respects_count: trade.historical_respects_count,
      local_low_price: trade.local_low_price,
      bounce_5pct_confirmed: trade.bounce_5pct_confirmed,
      l1_price: trade.l1_price,
      h1_price: trade.h1_price,
      l2_price: trade.l2_price,
      h2_price: trade.h2_price,
      l3_price: trade.l3_price,
      below_vrvp_poc: trade.below_vrvp_poc,
      vrvp_poc_price: trade.vrvp_poc_price,
      below_3ema: trade.below_3ema,
      market_structure: trade.market_structure,
      volume_absorption: trade.volume_absorption,
      ssl_sweep: trade.ssl_sweep,
      clear_low_vol_setup: trade.clear_low_vol_setup,
      tp_safe_price: trade.tp_safe_price,
      tp_max_price: trade.tp_max_price,
      stop_loss_price: trade.stop_loss_price,
      secondary_ltf_stop_price: trade.secondary_ltf_stop_price,
      ema10_under_2days: trade.ema10_under_2days,
      ema21_failed_close: trade.ema21_failed_close,
      ema50_hit_magnet: trade.ema50_hit_magnet,
      sold_too_early: trade.sold_too_early,
      reversed_after_exit: trade.reversed_after_exit,
      dd_notes: trade.dd_notes,
      reddit_key_stats: trade.reddit_key_stats,
      team_checked: trade.team_checked,
      lessons_learned: trade.lessons_learned,
      entry_chart_path: trade.entry_chart_path,
      exit_chart_path: trade.exit_chart_path,
      is_demo: trade.is_demo,
      is_paper: Boolean(trade.is_paper),
      plan_followed: trade.plan_followed ?? null,
      skip_reason: trade.skip_reason || '',
      review_due_date: trade.review_due_date || null,
      skip_verdict: trade.skip_verdict ?? null,
      skip_review_notes: trade.skip_review_notes || '',
    };
  }

  return {
    ticker: '',
    company_name: '',
    currency: defaultCurrency,
    fx_rate_to_base: 1,
    sector: '',
    correlation_group: '',
    timeframe: '4H+1D',
    entry_date: initialEntryDate || getLocalTodayIso(),
    entry_price: 0,
    planned_entry_price: null,
    current_price: 0,
    position_size_usd: defaultPositionSize,
    fees_usd: 0,
    fees_estimated: false,
    market_cap_m: 1000,
    beta_1y: 1.5,
    analyst_rating: 'Strong Buy',
    rsi_14: 38,
    dd_score: 7,
    fear_greed_index: 45,
    entry_line_type: 'HTF_LTF_CONFLUENCE',
    htf_bounce_confirmed: true,
    ltf_confluence: true,
    no_body_cross_confirmed: true,
    historical_respects_count: 3,
    local_low_price: null,
    bounce_5pct_confirmed: true,
    l1_price: null,
    h1_price: null,
    l2_price: null,
    h2_price: null,
    l3_price: null,
    below_vrvp_poc: true,
    vrvp_poc_price: null,
    below_3ema: true,
    market_structure: 'BULLISH_ACCUM',
    volume_absorption: true,
    ssl_sweep: false,
    clear_low_vol_setup: true,
    tp_safe_price: null,
    tp_max_price: null,
    stop_loss_price: 0,
    secondary_ltf_stop_price: null,
    ema10_under_2days: false,
    ema21_failed_close: false,
    ema50_hit_magnet: false,
    sold_too_early: false,
    reversed_after_exit: false,
    dd_notes: '',
    reddit_key_stats: '',
    team_checked: false,
    lessons_learned: '',
    entry_chart_path: null,
    exit_chart_path: null,
    is_demo: false,
    is_paper: false,
    plan_followed: null,
    skip_reason: '',
    review_due_date: null,
    skip_verdict: null,
    skip_review_notes: '',
  };
}

function calcStopLossPrice(entryPrice: number, pct: number): number {
  return entryPrice > 0 ? Number((entryPrice * (1 - pct / 100)).toFixed(2)) : 0;
}

function clampStopLossPct(pct: number): number {
  return Math.min(MAX_STOP_LOSS_PCT, Math.max(MIN_STOP_LOSS_PCT, Math.round(pct * 2) / 2));
}

export function NewTradeModal({
  portfolio,
  activeTrades,
  editingTrade,
  initialEntryDate,
  carryForwardRule,
  onClose,
  onSaved,
  onPreviewChart,
}: NewTradeModalProps) {
  const baseCurrency = portfolio?.metrics.baseCurrency || portfolio?.config.base_currency || 'USD';
  const defaultPositionSize = (() => {
    const swingTarget = portfolio?.metrics.swingTargetUsd ?? 0;
    const maxPosPct = portfolio?.config.base_max_pos_pct ?? DEFAULT_BASE_MAX_POS_PCT;
    if (swingTarget > 0 && maxPosPct > 0) {
      return Number(((swingTarget * maxPosPct) / 100).toFixed(2));
    }
    return 2500;
  })();
  const [activeModalTab, setActiveModalTab] = useState<TradeModalTab>(() => {
    if (editingTrade) {
      return editingTrade.is_paper ? 'paper' : 'real';
    }
    return lastSessionModalTab;
  });
  const modalCardRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<TradeFormData>(() => {
    const initial = buildInitialForm(editingTrade, initialEntryDate, baseCurrency, defaultPositionSize);
    if (!editingTrade && lastSessionModalTab === 'paper') {
      return {
        ...initial,
        is_paper: true,
        is_demo: false,
        review_due_date: addTradingDays(initial.entry_date, 10) || null,
      };
    }
    return initial;
  });
  const [stopLossPct, setStopLossPct] = useState<number>(() => {
    if (editingTrade && editingTrade.entry_price > 0 && editingTrade.stop_loss_price > 0) {
      const pct = ((editingTrade.entry_price - editingTrade.stop_loss_price) / editingTrade.entry_price) * 100;
      if (Number.isFinite(pct) && pct > 0) {
        return clampStopLossPct(pct);
      }
    }
    return MIN_STOP_LOSS_PCT;
  });
  const [showLPoints, setShowLPoints] = useState(
    Boolean(editingTrade?.l1_price || editingTrade?.h1_price || editingTrade?.l2_price || editingTrade?.h2_price || editingTrade?.l3_price)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [fetchingFx, setFetchingFx] = useState(false);
  const [ibkrPlan, setIbkrPlan] = useState<IbkrFeePlan>(() => {
    try {
      return normalizeIbkrFeePlan(window.localStorage.getItem(IBKR_FEE_PLAN_STORAGE_KEY));
    } catch {
      return DEFAULT_IBKR_FEE_PLAN;
    }
  });
  const [feesManuallyEdited, setFeesManuallyEdited] = useState<boolean>(() =>
    Boolean(
      editingTrade &&
        !editingTrade.fees_estimated &&
        (editingTrade.ibkr_source || (editingTrade.fees_usd ?? 0) > 0)
    )
  );
  const [compareState, setCompareState] = useState<PersistedCompareState>(
    () => sessionCompareCache ?? EMPTY_COMPARE_STATE
  );
  const [compareHydrated, setCompareHydrated] = useState<boolean>(() => sessionCompareCache !== null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const compareReqIdRef = useRef(0);
  const skipNextCompareSaveRef = useRef(true);
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null);
  const [gexTicker, setGexTicker] = useState<string>(() =>
    (editingTrade?.ticker || '').trim().toUpperCase()
  );
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<MarketSearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchingTickers, setSearchingTickers] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const tickerBoxRef = useRef<HTMLDivElement>(null);
  const bounceManuallyOverriddenRef = useRef<boolean>(
    (() => {
      if (!editingTrade) return false;
      const pct = calcBouncePct(editingTrade.entry_price, editingTrade.local_low_price);
      return pct !== null && editingTrade.bounce_5pct_confirmed !== (pct >= MIN_REVERSAL_BOUNCE_PCT);
    })()
  );

  const sharesLocked = Boolean(
    editingTrade &&
      (editingTrade.status !== 'OPEN' ||
        (editingTrade.executions && editingTrade.executions.length > 0) ||
        Math.abs(editingTrade.shares - editingTrade.remaining_shares) > 1e-6)
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (searchOpen) {
          e.stopPropagation();
          setSearchOpen(false);
          return;
        }
        if (!saving) {
          e.stopPropagation();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, saving, searchOpen]);

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (tickerBoxRef.current && !tickerBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const query = form.ticker.trim();
    if (query.length < 2) {
      setSearchResults([]);
      setSearchingTickers(false);
      return;
    }

    let cancelled = false;
    setSearchingTickers(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchTickers(query);
        if (!cancelled) {
          setSearchResults(res.results || []);
          setHighlightedIdx(0);
        }
      } catch {
        if (!cancelled) {
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) {
          setSearchingTickers(false);
        }
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [form.ticker, searchOpen]);

  const displayedStopLossPct = useMemo(() => {
    if (form.entry_price > 0 && form.stop_loss_price > 0) {
      const expectedFromSlider = calcStopLossPrice(form.entry_price, stopLossPct);
      if (Math.abs(form.stop_loss_price - expectedFromSlider) < 0.005) {
        return stopLossPct;
      }
      const actual = ((form.entry_price - form.stop_loss_price) / form.entry_price) * 100;
      if (Number.isFinite(actual)) {
        return Number(actual.toFixed(1));
      }
    }
    return stopLossPct;
  }, [form.entry_price, form.stop_loss_price, stopLossPct]);

  const guardrails = useMemo(
    () => evaluatePreTradeGuardrails(form, portfolio, activeTrades, editingTrade?.id, stopLossPct),
    [form, portfolio, activeTrades, editingTrade?.id, stopLossPct]
  );

  const swingTargetUsd = portfolio?.metrics.swingTargetUsd ?? 27500;
  const tradeCurrency = (form.currency || baseCurrency).toUpperCase();
  const tradeCurLabel = getCurrencyShortLabel(tradeCurrency);
  const isCrossCurrency = tradeCurrency !== baseCurrency;
  const posPctOfSwing =
    swingTargetUsd > 0 ? ((guardrails.positionSizeBaseUsd / swingTargetUsd) * 100).toFixed(1) : '0.0';

  const estShares = form.entry_price > 0 && form.position_size_usd > 0 ? form.position_size_usd / form.entry_price : 0;
  const ibkrEstimate = useMemo(
    () =>
      estimateIbkrCommission({
        shares: estShares,
        tradeValue: form.position_size_usd,
        currency: tradeCurrency,
        ticker: form.ticker,
        plan: ibkrPlan,
      }),
    [estShares, form.position_size_usd, tradeCurrency, form.ticker, ibkrPlan]
  );

  const handlePlanChange = (nextPlan: IbkrFeePlan) => {
    setIbkrPlan(nextPlan);
    setFeesManuallyEdited(false);
    try {
      window.localStorage.setItem(IBKR_FEE_PLAN_STORAGE_KEY, nextPlan);
    } catch {
      // Ignore storage failures
    }
  };

  useEffect(() => {
    if (feesManuallyEdited) return;
    setForm((prev) => {
      const nextEst = ibkrEstimate.fee;
      const nextEstimatedFlag = nextEst > 0;
      if (prev.fees_usd === nextEst && Boolean(prev.fees_estimated) === nextEstimatedFlag) {
        return prev;
      }
      return {
        ...prev,
        fees_usd: nextEst,
        fees_estimated: nextEstimatedFlag,
      };
    });
  }, [ibkrEstimate.fee, feesManuallyEdited]);

  const displayedOrderFee =
    form.fees_usd && form.fees_usd > 0
      ? form.fees_usd
      : ibkrEstimate.fee;

  const handleCurrencyChange = async (nextCurrency: string) => {
    const clean = nextCurrency.trim().toUpperCase() || baseCurrency;
    if (clean === baseCurrency) {
      setForm((prev) => ({ ...prev, currency: clean, fx_rate_to_base: 1 }));
      return;
    }
    setForm((prev) => ({ ...prev, currency: clean }));
    setFetchingFx(true);
    try {
      const fx = await api.getFxRate(clean, baseCurrency);
      setForm((prev) => (prev.currency === clean ? { ...prev, fx_rate_to_base: fx.rate } : prev));
    } catch {
      // Keep current fx_rate_to_base if offline; user can enter manually
    } finally {
      setFetchingFx(false);
    }
  };

  const handleRefreshFx = async () => {
    if (!isCrossCurrency) return;
    setFetchingFx(true);
    try {
      const fx = await api.getFxRate(tradeCurrency, baseCurrency);
      setForm((prev) => (prev.currency === tradeCurrency ? { ...prev, fx_rate_to_base: fx.rate } : prev));
    } catch {
      // Ignore transient FX error
    } finally {
      setFetchingFx(false);
    }
  };

  const updateField = <K extends keyof TradeFormData>(key: K, value: TradeFormData[K]) => {
    if (key === 'bounce_5pct_confirmed') {
      bounceManuallyOverriddenRef.current = true;
    } else if (key === 'local_low_price') {
      bounceManuallyOverriddenRef.current = false;
    }

    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'entry_price' && typeof value === 'number') {
        if (!editingTrade) {
          next.current_price = value;
          next.stop_loss_price = calcStopLossPrice(value, stopLossPct);
        }
        if (!bounceManuallyOverriddenRef.current) {
          const bouncePct = calcBouncePct(value, next.local_low_price);
          if (bouncePct !== null) {
            next.bounce_5pct_confirmed = bouncePct >= MIN_REVERSAL_BOUNCE_PCT;
          }
        }
      }
      if (key === 'local_low_price') {
        const bouncePct = calcBouncePct(next.entry_price, value as number | null);
        if (bouncePct !== null) {
          next.bounce_5pct_confirmed = bouncePct >= MIN_REVERSAL_BOUNCE_PCT;
        }
      }
      if (key === 'entry_line_type') {
        next.ltf_confluence = value === 'HTF_LTF_CONFLUENCE';
        next.htf_bounce_confirmed = value === 'HTF_MIN' || value === 'HTF_LTF_CONFLUENCE';
      }
      if (key === 'is_paper') {
        if (value) {
          next.is_demo = false;
          if (!next.review_due_date) {
            next.review_due_date = addTradingDays(next.entry_date, 10) || null;
          }
        } else {
          next.review_due_date = null;
        }
      }
      if (key === 'entry_date' && typeof value === 'string' && next.is_paper && !editingTrade) {
        next.review_due_date = addTradingDays(value, 10) || null;
      }
      return next;
    });
  };

  const handleStopLossPctChange = (pct: number) => {
    setStopLossPct(pct);
    setForm((prev) => ({
      ...prev,
      stop_loss_price: prev.entry_price > 0 ? calcStopLossPrice(prev.entry_price, pct) : prev.stop_loss_price,
    }));
  };

  const handleStopLossPriceChange = (price: number) => {
    updateField('stop_loss_price', price);
    if (form.entry_price > 0 && price > 0) {
      const pct = ((form.entry_price - price) / form.entry_price) * 100;
      if (Number.isFinite(pct)) {
        setStopLossPct(clampStopLossPct(pct));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.ticker.trim()) {
      setError('Ticker symbol is required.');
      return;
    }
    if (!form.entry_price || form.entry_price <= 0) {
      setError('Entry price must be greater than 0.');
      return;
    }
    if (!form.position_size_usd || form.position_size_usd <= 0) {
      setError('Position size ($) must be greater than 0.');
      return;
    }
    const resolvedStop =
      form.stop_loss_price > 0 ? form.stop_loss_price : calcStopLossPrice(form.entry_price, stopLossPct);
    if (!editingTrade && resolvedStop >= form.entry_price) {
      setError('Stop-loss price must be strictly below entry price on a new trade.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload: TradeFormData = {
        ...form,
        ticker: form.ticker.trim().toUpperCase(),
        current_price: form.current_price > 0 ? form.current_price : form.entry_price,
        stop_loss_price:
          form.stop_loss_price > 0 ? form.stop_loss_price : calcStopLossPrice(form.entry_price, stopLossPct),
      };
      if (editingTrade) {
        await api.updateTrade(editingTrade.id, payload);
      } else {
        await api.createTrade(payload);
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save trade');
    } finally {
      setSaving(false);
    }
  };

  const handleTickerLookup = async (overrideTicker?: string) => {
    const clean = (overrideTicker ?? form.ticker).trim().toUpperCase();
    if (!clean) {
      setLookupError('Enter a ticker symbol or company name first (e.g. AMD, IDIA, Idorsia).');
      return;
    }
    setSearchOpen(false);
    setSearchResults([]);
    setLookingUp(true);
    setLookupError(null);
    try {
      const snap = await api.lookupTicker(clean);
      setSnapshot(snap);
      setGexTicker(snap.ticker);
      setForm((prev) => {
        const nextEntryPrice = editingTrade ? prev.entry_price : snap.currentPrice;
        const nextBouncePct = calcBouncePct(nextEntryPrice, prev.local_low_price);
        const nextCurrency = (snap.currency || baseCurrency).toUpperCase();
        const nextFx =
          nextCurrency === baseCurrency
            ? 1
            : snap.fxRateToBase && snap.fxRateToBase > 0
            ? snap.fxRateToBase
            : prev.currency === nextCurrency && prev.fx_rate_to_base > 0
            ? prev.fx_rate_to_base
            : 1;
        return {
          ...prev,
          ticker: snap.ticker,
          company_name: snap.companyName || prev.company_name,
          currency: editingTrade ? prev.currency : nextCurrency,
          fx_rate_to_base: editingTrade ? prev.fx_rate_to_base : nextFx,
          sector: snap.sector || prev.sector,
          current_price: snap.currentPrice,
          entry_price: nextEntryPrice,
          stop_loss_price: editingTrade
            ? prev.stop_loss_price
            : calcStopLossPrice(snap.currentPrice, stopLossPct),
          market_cap_m: snap.marketCapM ?? prev.market_cap_m,
          beta_1y: snap.beta1y ?? prev.beta_1y,
          analyst_rating: snap.analystRating ?? prev.analyst_rating,
          rsi_14: snap.rsi14 ?? prev.rsi_14,
          below_3ema: snap.ema10 !== null && snap.ema21 !== null && snap.ema50 !== null
            ? snap.below3Ema
            : prev.below_3ema,
          bounce_5pct_confirmed:
            !editingTrade && !bounceManuallyOverriddenRef.current && nextBouncePct !== null
              ? nextBouncePct >= MIN_REVERSAL_BOUNCE_PCT
              : prev.bounce_5pct_confirmed,
        };
      });
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Ticker lookup failed');
    } finally {
      setLookingUp(false);
    }
  };

  const handleSelectSuggestion = (item: MarketSearchResult) => {
    setSearchOpen(false);
    setSearchResults([]);
    updateField('ticker', item.symbol);
    void handleTickerLookup(item.symbol);
  };

  const activeRealTickers = useMemo(
    () =>
      Array.from(
        new Set(
          activeTrades
            .filter((t) => !t.is_demo && !t.is_paper)
            .map((t) => String(t.ticker || '').trim().toUpperCase())
            .filter(Boolean)
        )
      ),
    [activeTrades]
  );

  // Hydrate Compare state from disk on first open after app launch
  useEffect(() => {
    if (compareHydrated) return;
    let cancelled = false;
    api
      .getCompareState()
      .then((saved) => {
        if (cancelled) return;
        const normalized: PersistedCompareState = {
          tickers: Array.isArray(saved?.tickers) ? saved.tickers : [],
          manualChecklists: saved?.manualChecklists || {},
          preferences: {
            ...DEFAULT_COMPARE_PREFERENCES,
            ...(saved?.preferences || {}),
          },
          bundle: saved?.bundle || null,
        };
        sessionCompareCache = normalized;
        skipNextCompareSaveRef.current = true;
        setCompareState(normalized);
        setCompareHydrated(true);
      })
      .catch(() => {
        if (!cancelled) setCompareHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, [compareHydrated]);

  const pendingCompareSaveRef = useRef<PersistedCompareState | null>(null);

  // Persist Compare state to disk (DATA_DIR/compare-state.json) whenever modified
  useEffect(() => {
    if (!compareHydrated) return;
    sessionCompareCache = compareState;
    if (skipNextCompareSaveRef.current) {
      skipNextCompareSaveRef.current = false;
      return;
    }
    pendingCompareSaveRef.current = compareState;
    const timer = window.setTimeout(() => {
      const toSave = pendingCompareSaveRef.current;
      pendingCompareSaveRef.current = null;
      if (toSave) {
        void api.saveCompareState(toSave).catch(() => {
          // Ignore transient write errors
        });
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [compareState, compareHydrated]);

  // Flush any pending Compare save immediately if the modal unmounts before the debounce fires
  useEffect(() => {
    return () => {
      const toSave = pendingCompareSaveRef.current;
      pendingCompareSaveRef.current = null;
      if (toSave) {
        void api.saveCompareState(toSave).catch(() => {});
      }
    };
  }, []);

  const fetchCompareBundle = useCallback(
    async (tickersToFetch: string[], forceRefresh = false) => {
      const clean = Array.from(
        new Set(tickersToFetch.map((t) => t.trim().toUpperCase()).filter(Boolean))
      ).slice(0, MAX_COMPARE_CANDIDATES);

      if (clean.length === 0) {
        setCompareState((prev) => ({ ...prev, bundle: null }));
        setCompareError(null);
        setCompareLoading(false);
        return;
      }

      const reqId = ++compareReqIdRef.current;
      setCompareLoading(true);
      setCompareError(null);
      try {
        const res = await api.compareTickers({
          tickers: clean,
          activeTickers: activeRealTickers,
          baseCurrency,
          refresh: forceRefresh,
        });
        if (compareReqIdRef.current === reqId) {
          const resolvedTickers =
            res.candidates.length > 0
              ? Array.from(new Set(res.candidates.map((c) => c.ticker)))
              : clean;
          setCompareState((prev) => ({
            ...prev,
            tickers: resolvedTickers,
            bundle: res,
          }));
        }
      } catch (err) {
        if (compareReqIdRef.current === reqId) {
          setCompareError(err instanceof Error ? err.message : 'Stock comparison failed');
        }
      } finally {
        if (compareReqIdRef.current === reqId) {
          setCompareLoading(false);
        }
      }
    },
    [activeRealTickers, baseCurrency]
  );

  const handleCommitModalTab = useCallback(
    (nextTab: TradeModalTab) => {
      setActiveModalTab(nextTab);
      if (!editingTrade) {
        lastSessionModalTab = nextTab;
      }
      if (nextTab === 'real' || nextTab === 'paper') {
        const nextIsPaper = nextTab === 'paper';
        setForm((prev) => {
          if (Boolean(prev.is_paper) === nextIsPaper) return prev;
          return {
            ...prev,
            is_paper: nextIsPaper,
            is_demo: nextIsPaper ? false : prev.is_demo,
            review_due_date: nextIsPaper
              ? prev.review_due_date || addTradingDays(prev.entry_date, 10) || null
              : null,
          };
        });
      }
    },
    [editingTrade]
  );

  const {
    carouselRef: modalCarouselRef,
    activeIndex: modalTabIndex,
    previewIndex: modalPreviewIndex,
    displayedTab: displayedModalTab,
    isDragging: isDraggingModalTabs,
    slideDirection: modalSlideDirection,
    clearSlideDirection: clearModalSlideDirection,
    navigateToTab: navigateModalTab,
    carouselHandlers: modalCarouselHandlers,
  } = useTabCarousel<TradeModalTab>({
    tabs: MODAL_TABS,
    activeTab: activeModalTab,
    onChangeTab: handleCommitModalTab,
    disabled: Boolean(editingTrade?.ibkr_source),
    insideDialog: true,
    outsideWheelScopeRef: modalCardRef,
  });

  const activeTickersSig = activeRealTickers.join(',');
  const bundleActiveSig = (compareState.bundle?.activeTickers || []).join(',');
  useEffect(() => {
    if (activeModalTab !== 'compare') return;
    if (compareState.tickers.length === 0) return;
    if (!compareState.bundle || bundleActiveSig !== activeTickersSig) {
      void fetchCompareBundle(compareState.tickers, false);
    }
  }, [activeModalTab, compareState.tickers, compareState.bundle, bundleActiveSig, activeTickersSig, fetchCompareBundle]);

  const handleCompareAddTicker = (rawTicker: string) => {
    const clean = rawTicker.trim().toUpperCase();
    if (!clean) return;
    if (compareState.tickers.includes(clean) || compareState.tickers.length >= MAX_COMPARE_CANDIDATES) {
      return;
    }
    const nextTickers = [...compareState.tickers, clean];
    setCompareState((prev) => ({ ...prev, tickers: nextTickers }));
    void fetchCompareBundle(nextTickers, false);
  };

  const handleCompareRemoveTicker = (targetTicker: string) => {
    const clean = targetTicker.trim().toUpperCase();
    const nextTickers = compareState.tickers.filter((t) => t !== clean);
    setCompareState((prev) => {
      const nextManual = { ...prev.manualChecklists };
      delete nextManual[clean];
      const nextBundle =
        nextTickers.length === 0
          ? null
          : prev.bundle
          ? {
              ...prev.bundle,
              candidates: prev.bundle.candidates.filter((c) => c.ticker !== clean),
            }
          : null;
      return {
        ...prev,
        tickers: nextTickers,
        manualChecklists: nextManual,
        bundle: nextBundle,
      };
    });
    if (nextTickers.length > 0) {
      void fetchCompareBundle(nextTickers, false);
    } else {
      setCompareError(null);
    }
  };

  const handleCompareClearAll = () => {
    compareReqIdRef.current += 1;
    setCompareLoading(false);
    setCompareError(null);
    sessionCompareCache = EMPTY_COMPARE_STATE;
    skipNextCompareSaveRef.current = true;
    setCompareState(EMPTY_COMPARE_STATE);
    void api.saveCompareState(EMPTY_COMPARE_STATE).catch(() => {});
  };

  const handleCompareUpdateManual = (ticker: string, patch: Partial<CompareManualChecklist>) => {
    const clean = ticker.trim().toUpperCase();
    setCompareState((prev) => ({
      ...prev,
      manualChecklists: {
        ...prev.manualChecklists,
        [clean]: {
          ...DEFAULT_MANUAL_CHECKLIST,
          ...(prev.manualChecklists[clean] || {}),
          ...patch,
        },
      },
    }));
  };

  const handleCompareUpdatePreferences = (patch: Partial<ComparePreferences>) => {
    setCompareState((prev) => ({
      ...prev,
      preferences: {
        ...prev.preferences,
        ...patch,
      },
    }));
  };

  const compareRanking = useMemo(
    () =>
      rankPortfolioCombinations({
        candidates: (compareState.bundle?.candidates || []) as unknown as Array<Record<string, unknown>>,
        manualChecklists: compareState.manualChecklists,
        activeHoldings: activeTrades as unknown as Array<Record<string, unknown>>,
        correlationMatrices: compareState.bundle?.correlationMatrices || {},
        portfolio: portfolio as unknown as Record<string, unknown> | null,
        preferences: {
          ...compareState.preferences,
          slotsToFill: compareState.preferences.slotsToFill ?? undefined,
        },
      }),
    [compareState.bundle, compareState.manualChecklists, compareState.preferences, activeTrades, portfolio]
  );

  const suggestedPicks = useMemo<SuggestedTradePick[]>(() => {
    const candidates = compareState.bundle?.candidates || [];
    if (candidates.length === 0) return [];

    const best = compareRanking.bestCombo;
    const rankMap = new Map<string, number>();
    const allocMap = new Map<string, { nativeUsd: number; baseUsd: number; stopPct: number }>();
    if (best) {
      best.tickers.forEach((t, idx) => rankMap.set(t, idx + 1));
      for (const a of best.allocations) {
        allocMap.set(a.ticker, {
          nativeUsd: a.recommendedNativeUsd,
          baseUsd: a.recommendedBaseUsd,
          stopPct: a.betaStopPct,
        });
      }
    }

    const picks: SuggestedTradePick[] = candidates.map((cand) => {
      const ev = compareRanking.evaluations[cand.ticker];
      const alloc = allocMap.get(cand.ticker);
      return {
        ticker: cand.ticker,
        companyName: cand.companyName,
        sector: cand.sector,
        currentPrice: cand.currentPrice,
        currency: cand.currency,
        readinessScore: ev?.readinessScore ?? 0,
        fitRank: rankMap.get(cand.ticker) ?? null,
        recommendedNativeUsd: alloc?.nativeUsd ?? null,
        recommendedBaseUsd: alloc?.baseUsd ?? null,
        betaStopPct: alloc?.stopPct ?? ev?.betaStopPct ?? MIN_STOP_LOSS_PCT,
        candidate: cand,
        manual: {
          ...DEFAULT_MANUAL_CHECKLIST,
          ...(compareState.manualChecklists[cand.ticker] || {}),
        },
      };
    });

    picks.sort((a, b) => {
      if (a.fitRank !== null && b.fitRank !== null) return a.fitRank - b.fitRank;
      if (a.fitRank !== null) return -1;
      if (b.fitRank !== null) return 1;
      return b.readinessScore - a.readinessScore;
    });

    return picks;
  }, [compareState.bundle, compareState.manualChecklists, compareRanking]);

  const applyComparedPick = (
    cand: CompareCandidateData,
    manual: CompareManualChecklist,
    options?: { isPaper?: boolean; recommendedNativeUsd?: number | null; betaStopPct?: number }
  ) => {
    const nextStopPct =
      options?.betaStopPct && Number.isFinite(options.betaStopPct)
        ? clampStopLossPct(options.betaStopPct)
        : stopLossPct;
    if (!editingTrade && options?.betaStopPct) {
      setStopLossPct(nextStopPct);
    }

    setSearchOpen(false);
    setSearchResults([]);
    setSnapshot(cand);
    setGexTicker(cand.ticker);

    setForm((prev) => {
      const nextEntryPrice = editingTrade ? prev.entry_price : cand.currentPrice;
      const nextCurrency = (cand.currency || baseCurrency).toUpperCase();
      const nextFx =
        nextCurrency === baseCurrency
          ? 1
          : cand.fxRateToBase && cand.fxRateToBase > 0
          ? cand.fxRateToBase
          : 1;
      const nextIsPaper = options?.isPaper !== undefined ? options.isPaper : prev.is_paper;
      const nextPosSize =
        !sharesLocked && options?.recommendedNativeUsd && options.recommendedNativeUsd > 0
          ? options.recommendedNativeUsd
          : prev.position_size_usd;

      return {
        ...prev,
        is_paper: nextIsPaper,
        is_demo: nextIsPaper ? false : prev.is_demo,
        review_due_date: nextIsPaper
          ? prev.review_due_date || addTradingDays(prev.entry_date, 10) || null
          : null,
        ticker: cand.ticker,
        company_name: cand.companyName || prev.company_name,
        currency: editingTrade ? prev.currency : nextCurrency,
        fx_rate_to_base: editingTrade ? prev.fx_rate_to_base : nextFx,
        sector: cand.sector || prev.sector,
        current_price: cand.currentPrice,
        entry_price: nextEntryPrice,
        position_size_usd: nextPosSize,
        stop_loss_price: editingTrade
          ? prev.stop_loss_price
          : calcStopLossPrice(cand.currentPrice, nextStopPct),
        market_cap_m: cand.marketCapM ?? prev.market_cap_m,
        beta_1y: cand.beta1y ?? prev.beta_1y,
        analyst_rating: cand.analystRating ?? prev.analyst_rating,
        rsi_14: cand.rsi14 ?? prev.rsi_14,
        below_3ema:
          cand.ema10 !== null && cand.ema21 !== null && cand.ema50 !== null
            ? cand.below3Ema
            : prev.below_3ema,
        below_vrvp_poc: manual.below_vrvp_poc,
        bounce_5pct_confirmed: manual.bounce_5pct_confirmed,
        market_structure: manual.market_structure,
        dd_score: manual.dd_score,
        entry_line_type: manual.entry_line_type,
        historical_respects_count: manual.historical_respects_count,
      };
    });

    const targetTab: TradeModalTab =
      options?.isPaper !== undefined
        ? options.isPaper
          ? 'paper'
          : 'real'
        : activeModalTab === 'paper'
        ? 'paper'
        : 'real';
    navigateModalTab(targetTab);
  };

  const showSuggestedPicksDropdown =
    searchOpen && form.ticker.trim().length === 0 && suggestedPicks.length > 0;
  const showYahooSearchDropdown =
    searchOpen &&
    form.ticker.trim().length >= 2 &&
    (searchingTickers || searchResults.length > 0);

  const inputCls = 'glass-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums';
  const labelCls = 'mb-1 block text-[11px] font-medium text-[#8E8E93]';

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center overscroll-y-contain bg-black/70 px-3 pb-3 pt-[calc(0.75rem+var(--titlebar-height,0px))] backdrop-blur-md sm:px-5 sm:pb-5 sm:pt-[calc(1.25rem+var(--titlebar-height,0px))]"
      onClick={() => !saving && onClose()}
      role="dialog"
      aria-modal="true"
    >
      <div
        ref={modalCardRef}
        className="glass-modal flex h-[calc(100vh-1.5rem-var(--titlebar-height,0px))] w-full max-w-6xl flex-col overflow-hidden rounded-xl sm:h-[calc(100vh-2.5rem-var(--titlebar-height,0px))]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
                {displayedModalTab === 'compare'
                  ? 'Stock Comparison & Portfolio Fit Optimizer'
                  : editingTrade
                  ? `Edit ${displayedModalTab === 'paper' ? 'Paper Trade' : 'Trade'} — ${editingTrade.ticker}`
                  : displayedModalTab === 'paper'
                  ? 'New Paper Trade — Filter Test & 10-Day Revisit'
                  : 'New Swing Trade — Pre-Trade Checklist & Logger'}
              </h2>
              {displayedModalTab === 'paper' && (
                <span className="rounded border border-[#A78BFA]/40 bg-[#A78BFA]/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#C4B5FD]">
                  Paper Trade
                </span>
              )}
            </div>
            <p className="text-xs text-[#8E8E93]">
              {displayedModalTab === 'compare'
                ? 'Compare setups, return correlations, Gamma Exposure & Beta sizing to pick the best stocks for your open slots'
                : 'Validate L1–L2–L3 trendlines, +5% reversal, VRVP POC, 3-EMA position & Beta sizing before entering'}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            {!editingTrade?.ibkr_source && (
              <div
                className="inline-flex rounded-lg border border-white/[0.1] bg-white/[0.03] p-0.5 text-xs"
                role="group"
                aria-label="Trade Mode"
              >
                <button
                  type="button"
                  onClick={() => navigateModalTab('compare')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    displayedModalTab === 'compare'
                      ? 'bg-[#64D2FF]/20 text-[#64D2FF]'
                      : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                  }`}
                >
                  <GitCompareArrows className="h-3 w-3" />
                  <span>Compare</span>
                  {compareState.tickers.length > 0 && (
                    <span className="rounded bg-white/10 px-1 text-[9.5px] tabular-nums">
                      {compareState.tickers.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => navigateModalTab('real')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    displayedModalTab === 'real'
                      ? 'bg-white/[0.14] text-[#F5F5F7]'
                      : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                  }`}
                >
                  Real Trade
                </button>
                <button
                  type="button"
                  onClick={() => navigateModalTab('paper')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    displayedModalTab === 'paper'
                      ? 'bg-[#A78BFA]/25 text-[#E9D5FF]'
                      : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                  }`}
                >
                  Paper Trade
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Swipeable 3-Tab Body Carousel: Compare — Real Trade — Paper Trade */}
        {(() => {
          const renderTradeFormPanel = (panelMode: 'real' | 'paper', isActivePanel: boolean) => {
            const panelIsPaper = panelMode === 'paper';
            return (
        <form
          onSubmit={isActivePanel ? handleSubmit : (e) => e.preventDefault()}
          noValidate={!isActivePanel}
          className="grid min-h-full grid-cols-1 lg:grid-cols-12"
        >
          {/* Left Form Columns */}
          <div className="space-y-5 p-6 lg:col-span-8">
            {carryForwardRule && !editingTrade && (
              <div className="flex items-start gap-2.5 rounded-lg border border-[#C8A86B]/30 bg-[#C8A86B]/[0.07] px-3.5 py-2.5 text-xs">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E5B84B]" />
                <div>
                  <span className="font-semibold text-[#E5B84B]">
                    Carry-Forward Rule ({carryForwardRule.monthKey}):{' '}
                  </span>
                  <span className="text-[#F5F5F7]">{carryForwardRule.rule}</span>
                </div>
              </div>
            )}

            {panelIsPaper && (
              <section className="glass-subcard space-y-2.5 rounded-lg border-[#A78BFA]/30 bg-[#A78BFA]/[0.06] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#C4B5FD]">
                    Paper Trade Context &amp; 10-Trading-Day Revisit
                  </div>
                  <span className="text-[10px] text-[#A1A1AA]">
                    Excluded from real capital, open risk, correlation conflicts &amp; IBKR sync
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SKIP_REASON_PRESETS.map((preset) => {
                    const active = form.skip_reason === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => updateField('skip_reason', active ? '' : preset)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                          active
                            ? 'border-[#A78BFA]/60 bg-[#A78BFA]/25 text-[#F5F5F7]'
                            : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-[#F5F5F7]'
                        }`}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Why I Passed / Paper Trade Reason (Optional)</label>
                    <input
                      type="text"
                      placeholder="e.g. RSI was 51, no +5% bounce yet, or testing setup while slots are full..."
                      value={form.skip_reason}
                      onChange={(e) => updateField('skip_reason', e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Revisit Date (+10 Trading Days)</label>
                    <input
                      type="date"
                      value={form.review_due_date || ''}
                      onChange={(e) => updateField('review_due_date', e.target.value || null)}
                      className={inputCls}
                    />
                  </div>
                </div>
              </section>
            )}

            {error && (
              <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3.5 py-2.5 text-xs text-[#FF6961]">
                {error}
              </div>
            )}

            {/* Block 1: Ticker, Metadata & Screener */}
            <section className="glass-subcard space-y-3 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  1. Ticker, Screener Filters &amp; Position Size
                </h3>
                <span className="text-[11px] text-[#8E8E93]">Target: MCap ≥ $600M · Beta &gt; 1.1 · RSI ≤ 45</span>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div ref={isActivePanel ? tickerBoxRef : undefined} className="relative">
                  <label className={labelCls}>Ticker *</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      required
                      autoComplete="off"
                      placeholder="BTDR / IDIA"
                      value={form.ticker}
                      onFocus={() => {
                        if (form.ticker.trim().length === 0 && suggestedPicks.length > 0) {
                          setHighlightedIdx(0);
                          setSearchOpen(true);
                        } else if (searchResults.length > 0 && form.ticker.trim().length >= 2) {
                          setSearchOpen(true);
                        }
                      }}
                      onChange={(e) => {
                        const nextVal = e.target.value.toUpperCase();
                        updateField('ticker', nextVal);
                        if (nextVal.trim().length === 0) {
                          setSearchResults([]);
                          if (suggestedPicks.length > 0) {
                            setHighlightedIdx(0);
                            setSearchOpen(true);
                          } else {
                            setSearchOpen(false);
                          }
                        } else if (nextVal.trim().length >= 2) {
                          setSearchOpen(true);
                        } else {
                          setSearchOpen(false);
                          setSearchResults([]);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (showSuggestedPicksDropdown) {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setHighlightedIdx((idx) => (idx + 1) % suggestedPicks.length);
                          } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setHighlightedIdx(
                              (idx) => (idx - 1 + suggestedPicks.length) % suggestedPicks.length
                            );
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            const chosen = suggestedPicks[highlightedIdx] || suggestedPicks[0];
                            if (chosen) {
                              applyComparedPick(chosen.candidate, chosen.manual, {
                                recommendedNativeUsd: chosen.recommendedNativeUsd,
                                betaStopPct: chosen.betaStopPct,
                              });
                            }
                          }
                          return;
                        }
                        if (!searchOpen || searchResults.length === 0) return;
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setHighlightedIdx((idx) => (idx + 1) % searchResults.length);
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setHighlightedIdx((idx) => (idx - 1 + searchResults.length) % searchResults.length);
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          const chosen = searchResults[highlightedIdx] || searchResults[0];
                          if (chosen) handleSelectSuggestion(chosen);
                        }
                      }}
                      className={`${inputCls} font-semibold uppercase`}
                    />
                    <button
                      type="button"
                      onClick={() => void handleTickerLookup()}
                      disabled={lookingUp || !form.ticker.trim()}
                      className="btn-pro-ghost shrink-0 px-2.5 py-1.5 text-[11px]"
                      title="Fetch live price, fundamentals, RSI(14) & 3-EMAs"
                    >
                      {lookingUp ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      <span>Lookup</span>
                    </button>
                  </div>

                  {isActivePanel && showSuggestedPicksDropdown && (
                    <div className="absolute left-0 top-full z-50 mt-1 max-h-72 min-w-[310px] overflow-y-auto rounded-lg border border-white/15 bg-[#121216]/95 p-1 shadow-2xl backdrop-blur-xl sm:min-w-[360px]">
                      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-2.5 py-1.5 text-[10px]">
                        <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wider text-[#30D158]">
                          <Trophy className="h-3 w-3" />
                          Suggested from Compare
                        </span>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setSearchOpen(false);
                            navigateModalTab('compare');
                          }}
                          className="text-[#64D2FF] hover:underline"
                        >
                          Edit Compare →
                        </button>
                      </div>
                      {suggestedPicks.map((pick, idx) => (
                        <button
                          key={pick.ticker}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyComparedPick(pick.candidate, pick.manual, {
                              recommendedNativeUsd: pick.recommendedNativeUsd,
                              betaStopPct: pick.betaStopPct,
                            });
                          }}
                          onMouseEnter={() => setHighlightedIdx(idx)}
                          className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                            idx === highlightedIdx
                              ? 'bg-white/12 text-[#F5F5F7]'
                              : 'text-[#D4D4D8] hover:bg-white/[0.07]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {pick.fitRank !== null && (
                                <span className="rounded bg-[#30D158]/20 px-1.5 py-0.2 text-[9px] font-bold text-[#30D158]">
                                  #{pick.fitRank} PICK
                                </span>
                              )}
                              <span className="font-semibold text-[#F5F5F7]">{pick.ticker}</span>
                              <span className="text-[10px] tabular-nums text-[#A1A1AA]">
                                {formatPrice(pick.currentPrice, pick.currency)}
                              </span>
                            </div>
                            <div className="truncate text-[10px] text-[#8E8E93]">
                              {pick.sector || pick.companyName}
                            </div>
                          </div>
                          <div className="shrink-0 text-right tabular-nums">
                            <div
                              className={`text-[10.5px] font-semibold ${
                                pick.readinessScore >= 75 ? 'text-[#30D158]' : 'text-[#E5B84B]'
                              }`}
                            >
                              {pick.readinessScore}/100
                            </div>
                            {pick.recommendedBaseUsd !== null && (
                              <div className="text-[9.5px] text-[#8E8E93]">
                                {formatMoney(pick.recommendedBaseUsd, baseCurrency, false, 0)}
                              </div>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {isActivePanel && showYahooSearchDropdown && (
                    <div className="absolute left-0 top-full z-50 mt-1 max-h-64 min-w-[290px] overflow-y-auto rounded-lg border border-white/15 bg-[#121216]/95 p-1 shadow-2xl backdrop-blur-xl sm:min-w-[340px]">
                      {searchingTickers && searchResults.length === 0 ? (
                        <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] text-[#8E8E93]">
                          <RefreshCw className="h-3 w-3 animate-spin" />
                          <span>Searching Yahoo Finance...</span>
                        </div>
                      ) : (
                        searchResults.map((item, idx) => (
                          <button
                            key={item.symbol}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelectSuggestion(item);
                            }}
                            onMouseEnter={() => setHighlightedIdx(idx)}
                            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                              idx === highlightedIdx
                                ? 'bg-white/12 text-[#F5F5F7]'
                                : 'text-[#D4D4D8] hover:bg-white/[0.07]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-[#F5F5F7]">{item.symbol}</span>
                                <span className="rounded bg-white/[0.07] px-1 py-0.2 text-[9px] uppercase text-[#A1A1AA]">
                                  {item.type}
                                </span>
                              </div>
                              <div className="truncate text-[11px] text-[#8E8E93]">{item.name}</div>
                            </div>
                            {item.exchange && (
                              <span className="shrink-0 text-[10px] text-[#636366]">{item.exchange}</span>
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>Company Name</label>
                  <input
                    type="text"
                    placeholder="Bitdeer Technologies Group"
                    value={form.company_name}
                    onChange={(e) => updateField('company_name', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Timeframe</label>
                  <select
                    value={form.timeframe}
                    onChange={(e) => updateField('timeframe', e.target.value as Timeframe)}
                    className={inputCls}
                  >
                    <option value="1H">1H (LTF)</option>
                    <option value="4H">4H (Primary)</option>
                    <option value="1D">1D (Daily)</option>
                    <option value="4H+1D">4H + 1D</option>
                  </select>
                </div>

                <div>
                  <label className={labelCls}>Sector</label>
                  <input
                    type="text"
                    placeholder="Crypto Mining / Tech"
                    value={form.sector}
                    onChange={(e) => updateField('sector', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Correlation Group</label>
                  <input
                    type="text"
                    placeholder="e.g. Semis, AI, Crypto"
                    value={form.correlation_group}
                    onChange={(e) => updateField('correlation_group', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Entry Date *</label>
                  <input
                    type="date"
                    required
                    value={form.entry_date}
                    onChange={(e) => updateField('entry_date', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>
                    Entry Price ({tradeCurLabel}) * {sharesLocked && <span className="text-[10px] text-[#E5B84B]">(Locked)</span>}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={tradeCurrency}
                      disabled={sharesLocked}
                      onChange={(e) => void handleCurrencyChange(e.target.value)}
                      className={`glass-input w-20 shrink-0 rounded-lg px-1.5 py-1.5 text-xs font-medium ${
                        sharesLocked ? 'cursor-not-allowed opacity-60' : ''
                      }`}
                      aria-label="Trade currency"
                      title="Stock's native trading currency (matches TradingView chart)"
                    >
                      {!SUPPORTED_CURRENCIES.includes(tradeCurrency as (typeof SUPPORTED_CURRENCIES)[number]) && (
                        <option value={tradeCurrency}>{tradeCurrency}</option>
                      )}
                      {SUPPORTED_CURRENCIES.map((cur) => (
                        <option key={cur} value={cur}>
                          {cur}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      required
                      disabled={sharesLocked}
                      title={
                        sharesLocked
                          ? 'Locked after partial exits, buybacks, or closing to keep share & P&L history accurate'
                          : undefined
                      }
                      value={form.entry_price || ''}
                      onChange={(e) => updateField('entry_price', Number(e.target.value))}
                      className={`${inputCls} ${sharesLocked ? 'cursor-not-allowed opacity-60' : ''}`}
                    />
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11px] font-medium text-[#8E8E93]">
                      Position Size ({tradeCurLabel})
                      {form.position_size_usd > 0 && displayedOrderFee > 0 && (
                        <span
                          className="ml-1 font-normal text-[#C8A86B]/80 tabular-nums"
                          title={
                            form.fees_estimated || !feesManuallyEdited
                              ? `${ibkrEstimate.ruleLabel || 'Estimated IBKR commission'} — replaced by actual IBKR fee on sync`
                              : 'Recorded commission / fees'
                          }
                        >
                          (+{displayedOrderFee.toFixed(2)})
                        </span>
                      )}{' '}
                      — <span className="text-[#D4D4D8]">{posPctOfSwing}% of Pool</span>
                      {isCrossCurrency && form.position_size_usd > 0 && (
                        <span className="ml-1 text-[#8E8E93] tabular-nums">
                          (≈ {formatMoney(guardrails.positionSizeBaseUsd, baseCurrency, false, 0)})
                        </span>
                      )}
                      {sharesLocked && <span className="ml-1 text-[10px] text-[#E5B84B]">(Locked)</span>}
                    </label>
                    {!sharesLocked && (
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => updateField('position_size_usd', guardrails.recommendedNativeUsd)}
                          title={
                            guardrails.recommendedLimitedBy === 'beta'
                              ? `Capped by ${guardrails.riskPerTradePct}% Beta risk (slot target is ${formatMoney(guardrails.slotTargetUsd, baseCurrency, false, 0)})`
                              : guardrails.recommendedLimitedBy === 'cash'
                              ? `Swing pool currently has ${formatMoney(0, baseCurrency, false, 0)} open cash left`
                              : guardrails.slotsExceeded
                              ? `Already at ${guardrails.activeRealCount}/${guardrails.targetSimultaneousStocks} simultaneous stocks`
                              : `Remaining pool ÷ ${guardrails.remainingSlots} open slot(s) for ${guardrails.targetSimultaneousStocks} simultaneous stocks`
                          }
                          className="text-[11px] font-medium text-[#30D158] hover:underline"
                        >
                          Use Target ({formatMoney(guardrails.recommendedNativeUsd, tradeCurrency, false, 0)})
                        </button>
                        {guardrails.betaMaxNativeUsd > guardrails.recommendedNativeUsd && (
                          <button
                            type="button"
                            onClick={() => updateField('position_size_usd', guardrails.betaMaxNativeUsd)}
                            title={`Max single position allowed by ${guardrails.riskPerTradePct}% Beta risk`}
                            className="text-[11px] font-medium text-[#A1A1AA] hover:text-[#F5F5F7] hover:underline"
                          >
                            Beta Max ({formatMoney(guardrails.betaMaxNativeUsd, tradeCurrency, false, 0)})
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    required
                    disabled={sharesLocked}
                    title={
                      sharesLocked
                        ? 'Locked after partial exits, buybacks, or closing to keep share & P&L history accurate'
                        : undefined
                    }
                    value={form.position_size_usd || ''}
                    onChange={(e) => updateField('position_size_usd', Number(e.target.value))}
                    className={`${inputCls} ${sharesLocked ? 'cursor-not-allowed opacity-60' : ''}`}
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label className="text-[11px] font-medium text-[#8E8E93]">
                      Planned Entry ({tradeCurLabel}, Optional)
                    </label>
                    {form.planned_entry_price && form.planned_entry_price > 0 && form.entry_price > 0 && (() => {
                      const slipPct = ((form.entry_price - form.planned_entry_price) / form.planned_entry_price) * 100;
                      return (
                        <span
                          className={`text-[10px] font-medium tabular-nums ${
                            slipPct > 0.05 ? 'text-[#E5B84B]' : slipPct < -0.05 ? 'text-[#30D158]' : 'text-[#8E8E93]'
                          }`}
                        >
                          {slipPct >= 0 ? `+${slipPct.toFixed(2)}% slip` : `${slipPct.toFixed(2)}% better`}
                        </span>
                      );
                    })()}
                  </div>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    placeholder="e.g. target L3 entry"
                    value={form.planned_entry_price ?? ''}
                    onChange={(e) =>
                      updateField('planned_entry_price', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <label className="text-[11px] font-medium text-[#8E8E93]">
                        Commissions / Fees ({tradeCurLabel})
                      </label>
                      {editingTrade?.ibkr_source && !form.fees_estimated ? (
                        <span
                          className="rounded border border-[#30D158]/25 bg-[#30D158]/10 px-1 py-0.2 text-[9px] font-medium text-[#30D158]"
                          title="Synced from IBKR Flex — IBKR takes priority over estimates"
                        >
                          IBKR
                        </span>
                      ) : form.fees_estimated ? (
                        <span
                          className="rounded border border-[#C8A86B]/25 bg-[#C8A86B]/10 px-1 py-0.2 text-[9px] font-medium text-[#C8A86B]/85"
                          title={ibkrEstimate.ruleLabel || 'Estimated IBKR commission — IBKR Flex sync replaces this'}
                        >
                          est.
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px]">
                      {feesManuallyEdited && ibkrEstimate.fee > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setFeesManuallyEdited(false);
                            setForm((prev) => ({
                              ...prev,
                              fees_usd: ibkrEstimate.fee,
                              fees_estimated: true,
                            }));
                          }}
                          className="text-[#C8A86B]/85 hover:underline"
                        >
                          Use est. ({ibkrEstimate.fee.toFixed(2)})
                        </button>
                      )}
                      <div className="inline-flex rounded border border-white/[0.08] bg-white/[0.03] p-0.5">
                        {(['tiered', 'fixed'] as const).map((plan) => (
                          <button
                            key={plan}
                            type="button"
                            onClick={() => handlePlanChange(plan)}
                            className={`rounded px-1.5 py-0.2 capitalize transition-colors ${
                              ibkrPlan === plan
                                ? 'bg-white/[0.12] text-[#F5F5F7]'
                                : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                            }`}
                          >
                            {plan}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    placeholder="0.00"
                    value={form.fees_usd || ''}
                    onChange={(e) => {
                      const val = e.target.value === '' ? 0 : Math.max(0, Number(e.target.value));
                      setFeesManuallyEdited(true);
                      setForm((prev) => ({
                        ...prev,
                        fees_usd: val,
                        fees_estimated: false,
                      }));
                    }}
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className={labelCls}>Market Cap ($M)</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={form.market_cap_m || ''}
                    onChange={(e) => updateField('market_cap_m', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>1-Year Beta</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={form.beta_1y || ''}
                    onChange={(e) => updateField('beta_1y', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className={labelCls}>Analyst Rating</label>
                  <select
                    value={form.analyst_rating}
                    onChange={(e) => updateField('analyst_rating', e.target.value as AnalystRating)}
                    className={inputCls}
                  >
                    <option value="Strong Buy">Strong Buy</option>
                    <option value="Buy">Buy</option>
                    <option value="Neutral">Neutral</option>
                    <option value="Sell">Sell</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>RSI (14)</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    max="100"
                    value={form.rsi_14 || ''}
                    onChange={(e) => updateField('rsi_14', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Fear &amp; Greed (0–100)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={form.fear_greed_index ?? ''}
                    onChange={(e) =>
                      updateField('fear_greed_index', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>
                    DD Score ({form.dd_score}/10){' '}
                    <span className={form.dd_score >= 6 ? 'text-[#30D158]' : 'text-[#E5B84B]'}>
                      {form.dd_score >= 6 ? 'Holdable' : 'Momentum'}
                    </span>
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    value={form.dd_score}
                    onChange={(e) => updateField('dd_score', Number(e.target.value))}
                    className="mt-1.5 w-full accent-white"
                  />
                  <div className="flex justify-between text-[10px] text-[#636366]">
                    <span>1 (Risky)</span>
                    <span className="text-[#8E8E93]">6+ Holdable</span>
                    <span>10</span>
                  </div>
                </div>
              </div>

              {lookupError && (
                <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3 py-2 text-[11px] text-[#FF6961]">
                  {lookupError}
                </div>
              )}

              {isCrossCurrency && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.1] bg-white/[0.03] px-3.5 py-2 text-[11px] tabular-nums">
                  <div className="flex flex-wrap items-center gap-2 text-[#D4D4D8]">
                    <span className="font-medium text-[#F5F5F7]">
                      FX Conversion ({tradeCurrency} → {baseCurrency}):
                    </span>
                    <span className="text-[#8E8E93]">1 {tradeCurrency} =</span>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      value={form.fx_rate_to_base || ''}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v >= 0) {
                          updateField('fx_rate_to_base', v);
                        }
                      }}
                      className="glass-input w-24 rounded-md px-2 py-0.5 text-xs tabular-nums"
                      aria-label="FX rate to portfolio base currency"
                    />
                    <span className="text-[#8E8E93]">{baseCurrency}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRefreshFx()}
                    disabled={fetchingFx}
                    className="btn-pro-ghost px-2 py-0.5 text-[10px]"
                    title="Refresh live FX rate from Yahoo Finance"
                  >
                    <RefreshCw className={`h-2.5 w-2.5 ${fetchingFx ? 'animate-spin' : ''}`} />
                    {fetchingFx ? 'Updating FX...' : 'Live FX'}
                  </button>
                </div>
              )}

              {snapshot && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/35 px-3.5 py-2 text-[11px] tabular-nums">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold text-[#F5F5F7]">
                      {snapshot.ticker} · {formatPrice(snapshot.currentPrice, snapshot.currency)}
                    </span>
                    <span className="text-[#8E8E93]">
                      RSI(14): <strong className="text-[#D4D4D8]">{snapshot.rsi14 ?? '—'}</strong>
                    </span>
                    <span className="text-[#8E8E93]">
                      EMAs:{' '}
                      <strong className="text-[#D4D4D8]">
                        {snapshot.ema10 ? formatPrice(snapshot.ema10, snapshot.currency) : '—'} /{' '}
                        {snapshot.ema21 ? formatPrice(snapshot.ema21, snapshot.currency) : '—'} /{' '}
                        {snapshot.ema50 ? formatPrice(snapshot.ema50, snapshot.currency) : '—'}
                      </strong>
                    </span>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-medium ${
                      snapshot.below3Ema
                        ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                        : 'border-white/[0.08] bg-white/[0.04] text-[#8E8E93]'
                    }`}
                  >
                    {snapshot.below3Ema ? 'Below {10}/{21}/{50} EMAs' : 'Above ≥1 EMA'}
                  </span>
                </div>
              )}
            </section>

            {/* Block 2: Chart & Trendline Confluences */}
            <section className="glass-subcard space-y-3 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  2. L1–L2–L3 Trendlines &amp; +5% Reversal Confirmation
                </h3>
                <button
                  type="button"
                  onClick={() => setShowLPoints((v) => !v)}
                  className="text-[11px] font-medium text-[#D4D4D8] hover:underline"
                >
                  {showLPoints ? 'Hide L1/H1/L2/H2/L3 levels' : '+ Log L1/H1/L2/H2/L3 prices'}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className={labelCls}>Entry Trendline Type</label>
                  <select
                    value={form.entry_line_type}
                    onChange={(e) => updateField('entry_line_type', e.target.value as EntryLineType)}
                    className={inputCls}
                  >
                    {Object.entries(ENTRY_LINE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Past Setups Confirmed (3+)</label>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={form.historical_respects_count}
                    onChange={(e) => updateField('historical_respects_count', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelCls}>
                    Local Bearish Low ({tradeCurLabel}){' '}
                    {guardrails.computedBouncePct !== null && (
                      <span
                        className={
                          guardrails.computedBouncePct >= MIN_REVERSAL_BOUNCE_PCT
                            ? 'text-[#30D158]'
                            : 'text-[#FF453A]'
                        }
                      >
                        ({guardrails.computedBouncePct >= 0 ? '+' : ''}
                        {guardrails.computedBouncePct}%)
                      </span>
                    )}
                  </label>
                  <input
                    type="number"
                    step="any"
                    placeholder="e.g. 7.18"
                    value={form.local_low_price ?? ''}
                    onChange={(e) =>
                      updateField('local_low_price', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-3 py-2 text-xs text-[#D4D4D8] sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={form.bounce_5pct_confirmed}
                    onChange={(e) => updateField('bounce_5pct_confirmed', e.target.checked)}
                    className="h-4 w-4 rounded accent-white"
                  />
                  <span>
                    <strong className="text-[#F5F5F7]">+5% Reversal Bounce Confirmed</strong> from local bearish low before buying
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.htf_bounce_confirmed}
                    onChange={(e) => updateField('htf_bounce_confirmed', e.target.checked)}
                    className="accent-white"
                  />
                  <span>HTF L1→L2→L3 Bounce</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.ltf_confluence}
                    onChange={(e) => updateField('ltf_confluence', e.target.checked)}
                    className="accent-white"
                  />
                  <span>LTF Confluence</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.no_body_cross_confirmed}
                    onChange={(e) => updateField('no_body_cross_confirmed', e.target.checked)}
                    className="accent-white"
                  />
                  <span>No Body Cross at L2</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.clear_low_vol_setup}
                    onChange={(e) => updateField('clear_low_vol_setup', e.target.checked)}
                    className="accent-white"
                  />
                  <span>Clear / Low-Vol Setup</span>
                </label>
              </div>

              {showLPoints && (
                <div className="grid grid-cols-5 gap-2 border-t border-white/[0.08] pt-3">
                  <div>
                    <label className={labelCls}>L1 Wick ($)</label>
                    <input
                      type="number"
                      step="any"
                      value={form.l1_price ?? ''}
                      onChange={(e) => updateField('l1_price', e.target.value === '' ? null : Number(e.target.value))}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>H1 Wick ($)</label>
                    <input
                      type="number"
                      step="any"
                      value={form.h1_price ?? ''}
                      onChange={(e) => updateField('h1_price', e.target.value === '' ? null : Number(e.target.value))}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>L2 Wick ($)</label>
                    <input
                      type="number"
                      step="any"
                      value={form.l2_price ?? ''}
                      onChange={(e) => updateField('l2_price', e.target.value === '' ? null : Number(e.target.value))}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>H2 Wick ($)</label>
                    <input
                      type="number"
                      step="any"
                      value={form.h2_price ?? ''}
                      onChange={(e) => updateField('h2_price', e.target.value === '' ? null : Number(e.target.value))}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>L3 Target ($)</label>
                    <input
                      type="number"
                      step="any"
                      value={form.l3_price ?? ''}
                      onChange={(e) => updateField('l3_price', e.target.value === '' ? null : Number(e.target.value))}
                      className={inputCls}
                    />
                  </div>
                </div>
              )}
            </section>

            {/* Block 3: Indicators, Liquidity & Indicative Targets */}
            <section className="glass-subcard space-y-3 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  3. VRVP, 3-EMA, Market Structure &amp; Indicative Upside Zones
                </h3>
                <span className="text-[11px] text-[#8E8E93]">TP zones show upside potential; exit on reversal signs</span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelCls}>Market Structure Phase</label>
                  <select
                    value={form.market_structure}
                    onChange={(e) => updateField('market_structure', e.target.value as MarketStructure)}
                    className={inputCls}
                  >
                    <option value="BULLISH_ACCUM">Bullish Accumulation (Valid)</option>
                    <option value="NEUTRAL">Neutral / Range</option>
                    <option value="BEARISH_ACCUM">Bearish Accumulation (DO NOT BUY)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>VRVP POC Magnet ({tradeCurLabel})</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="e.g. 12.00"
                    value={form.vrvp_poc_price ?? ''}
                    onChange={(e) =>
                      updateField('vrvp_poc_price', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between gap-1.5 whitespace-nowrap">
                    <label className="text-[11px] font-medium text-[#8E8E93]">
                      Hard Stop{' '}
                      <span className="tabular-nums text-[#FF453A]">
                        (
                        {displayedStopLossPct >= 0
                          ? `-${displayedStopLossPct}%`
                          : `+${Math.abs(displayedStopLossPct)}%`}
                        )
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => handleStopLossPctChange(guardrails.betaStopPct)}
                      className="shrink-0 text-[11px] font-medium tabular-nums text-[#F5F5F7] hover:underline"
                      title={`Snap stop-loss slider to Beta-scaled stop (-${guardrails.betaStopPct}%) for 1Y Beta ${form.beta_1y.toFixed(2)}`}
                    >
                      Beta (-{guardrails.betaStopPct}%)
                    </button>
                  </div>
                  <input
                    type="number"
                    step="any"
                    value={form.stop_loss_price || ''}
                    onChange={(e) => handleStopLossPriceChange(Number(e.target.value))}
                    className={inputCls}
                  />
                  <input
                    type="range"
                    min={MIN_STOP_LOSS_PCT}
                    max={MAX_STOP_LOSS_PCT}
                    step={0.5}
                    value={stopLossPct}
                    onChange={(e) => handleStopLossPctChange(Number(e.target.value))}
                    aria-label="Stop-loss percentage"
                    className="mt-1.5 w-full accent-white"
                  />
                  <div className="flex justify-between text-[10px] tabular-nums text-[#636366]">
                    <span>-{MIN_STOP_LOSS_PCT}% (Tight)</span>
                    <span className="text-[#8E8E93]">
                      -{(MIN_STOP_LOSS_PCT + MAX_STOP_LOSS_PCT) / 2}%
                    </span>
                    <span>-{MAX_STOP_LOSS_PCT}% (Wide)</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.below_vrvp_poc}
                    onChange={(e) => updateField('below_vrvp_poc', e.target.checked)}
                    className="accent-white"
                  />
                  <span>Price Below POC</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.below_3ema}
                    onChange={(e) => updateField('below_3ema', e.target.checked)}
                    className="accent-white"
                  />
                  <span>Below {'{10}/{21}/{50}'} EMAs</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.volume_absorption}
                    onChange={(e) => updateField('volume_absorption', e.target.checked)}
                    className="accent-white"
                  />
                  <span>Demand Vol Spike</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-2.5 py-2 text-[11px] text-[#D4D4D8]">
                  <input
                    type="checkbox"
                    checked={form.ssl_sweep}
                    onChange={(e) => updateField('ssl_sweep', e.target.checked)}
                    className="accent-white"
                  />
                  <span>SSL Liquidity Sweep</span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelCls}>Indicative TP Safe Zone ({tradeCurLabel})</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="e.g. 23.50"
                    value={form.tp_safe_price ?? ''}
                    onChange={(e) =>
                      updateField('tp_safe_price', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Indicative TP Max Zone ({tradeCurLabel} — H1-H2)</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="e.g. 26.50"
                    value={form.tp_max_price ?? ''}
                    onChange={(e) =>
                      updateField('tp_max_price', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Secondary LTF Catch Line ({tradeCurLabel} — Optional)</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="Lower LTF catch"
                    value={form.secondary_ltf_stop_price ?? ''}
                    onChange={(e) =>
                      updateField('secondary_ltf_stop_price', e.target.value === '' ? null : Number(e.target.value))
                    }
                    className={inputCls}
                  />
                </div>
              </div>
            </section>

            {/* Block 4: DD Notes & TradingView Screenshots */}
            <section className="glass-subcard space-y-3 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  4. Fundamental Due Diligence &amp; Chart Screenshots (Ctrl+V)
                </h3>
                <div className="flex flex-wrap items-center gap-4">
                  <label
                    className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#D4D4D8]"
                    title="Excluded from portfolio value, buying power, risk alerts, and analytics"
                  >
                    <input
                      type="checkbox"
                      checked={form.is_demo}
                      onChange={(e) => updateField('is_demo', e.target.checked)}
                      className="accent-white"
                    />
                    Example / Demo Trade
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#D4D4D8]">
                    <input
                      type="checkbox"
                      checked={form.team_checked}
                      onChange={(e) => updateField('team_checked', e.target.checked)}
                      className="accent-white"
                    />
                    Discussed / Team Checked
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelCls}>Claude Due Diligence Notes</label>
                  <textarea
                    rows={3}
                    placeholder="Why is DD score >= 6 (long-term holdable) or < 6 (momentum only)?"
                    value={form.dd_notes}
                    onChange={(e) => updateField('dd_notes', e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Key Company Stats &amp; Reddit Sentiment</label>
                  <textarea
                    rows={3}
                    placeholder="Catalysts, earnings date, Reddit findings..."
                    value={form.reddit_key_stats}
                    onChange={(e) => updateField('reddit_key_stats', e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>

              {editingTrade?.status === 'CLOSED' && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/30 px-3 py-2.5">
                  <div>
                    <div className="text-xs font-medium text-[#F5F5F7]">Did I follow my plan?</div>
                    <div className="text-[10px] text-[#8E8E93]">
                      Used in Monthly Review to separate disciplined losses from lucky wins
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => updateField('plan_followed', form.plan_followed === true ? null : true)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        form.plan_followed === true
                          ? 'border-[#30D158]/50 bg-[#30D158]/20 text-[#30D158]'
                          : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                      }`}
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      onClick={() => updateField('plan_followed', form.plan_followed === false ? null : false)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        form.plan_followed === false
                          ? 'border-[#FF453A]/50 bg-[#FF453A]/20 text-[#FF6961]'
                          : 'border-white/10 bg-white/[0.03] text-[#A1A1AA] hover:border-white/25 hover:text-white'
                      }`}
                    >
                      No
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <ChartDropzone
                  label="Entry Chart Screenshot (4H / 1D)"
                  value={form.entry_chart_path}
                  onChange={(path) => updateField('entry_chart_path', path)}
                  onPreview={onPreviewChart}
                />
                <ChartDropzone
                  label="Exit / Update Chart Screenshot (Optional)"
                  value={form.exit_chart_path}
                  onChange={(path) => updateField('exit_chart_path', path)}
                  onPreview={onPreviewChart}
                />
              </div>
            </section>
          </div>

          {/* Right Sticky Guardrails Panel */}
          <aside className="flex flex-col justify-between border-t border-white/[0.08] bg-black/30 p-6 lg:col-span-4 lg:border-l lg:border-t-0">
            <div className="space-y-4">
              {/* Readiness Gauge */}
              <div className="glass-subcard rounded-lg p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F5F5F7]">
                    <ShieldCheck className="h-4 w-4 text-[#A1A1AA]" />
                    Setup Readiness Score
                  </span>
                  <span
                    className={`text-lg font-semibold tabular-nums ${
                      guardrails.errorCount > 0
                        ? 'text-[#FF453A]'
                        : guardrails.readinessScore >= 75
                        ? 'text-[#30D158]'
                        : 'text-[#E5B84B]'
                    }`}
                  >
                    {guardrails.readinessScore}/100
                  </span>
                </div>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className={`h-full rounded-full transition-all ${
                      guardrails.errorCount > 0
                        ? 'bg-[#FF453A]'
                        : guardrails.readinessScore >= 75
                        ? 'bg-[#30D158]'
                        : 'bg-[#E5B84B]'
                    }`}
                    style={{ width: `${guardrails.readinessScore}%` }}
                  />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] tabular-nums">
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 px-2.5 py-2">
                    <div className="text-[#8E8E93]">Planned Risk (Hard Stop)</div>
                    <div className="font-semibold text-[#FF453A]">
                      -{formatMoney(guardrails.plannedRiskUsd, tradeCurrency)} ({displayedStopLossPct}%)
                    </div>
                    <div className="text-[10px] text-[#8E8E93]">
                      {guardrails.plannedPoolRiskPct}% of pool (max {guardrails.riskPerTradePct}%)
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 px-2.5 py-2">
                    <div className="text-[#8E8E93]">Planned Gain (TP)</div>
                    {guardrails.plannedGainSafe && guardrails.plannedGainMax ? (
                      <>
                        <div
                          className={`font-semibold ${
                            guardrails.plannedGainSafe.usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                          }`}
                        >
                          Safe: {formatMoney(guardrails.plannedGainSafe.usd, tradeCurrency, true)} (
                          {guardrails.plannedGainSafe.pct >= 0 ? '+' : ''}
                          {guardrails.plannedGainSafe.pct}%)
                        </div>
                        <div
                          className={`text-[10px] font-medium ${
                            guardrails.plannedGainMax.usd >= 0 ? 'text-[#30D158]/85' : 'text-[#FF453A]/85'
                          }`}
                        >
                          Max: {formatMoney(guardrails.plannedGainMax.usd, tradeCurrency, true)} (
                          {guardrails.plannedGainMax.pct >= 0 ? '+' : ''}
                          {guardrails.plannedGainMax.pct}%)
                        </div>
                      </>
                    ) : guardrails.plannedGainSafe || guardrails.plannedGainMax ? (
                      (() => {
                        const gain = (guardrails.plannedGainSafe || guardrails.plannedGainMax)!;
                        const label = guardrails.plannedGainSafe ? 'TP Safe' : 'TP Max';
                        return (
                          <>
                            <div
                              className={`font-semibold ${
                                gain.usd >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
                              }`}
                            >
                              {formatMoney(gain.usd, tradeCurrency, true)} ({gain.pct >= 0 ? '+' : ''}
                              {gain.pct}%)
                            </div>
                            <div className="text-[10px] text-[#8E8E93]">
                              {gain.poolPct >= 0 ? '+' : ''}
                              {gain.poolPct}% of pool · {label}
                            </div>
                          </>
                        );
                      })()
                    ) : (
                      <>
                        <div className="font-semibold text-[#636366]">—</div>
                        <div className="text-[10px] text-[#8E8E93]">Enter TP Safe or Max</div>
                      </>
                    )}
                  </div>
                </div>

                {/* Target & Beta Max Size Summary */}
                <div className="mt-2 space-y-1 rounded-lg border border-white/[0.07] bg-black/35 px-2.5 py-2 text-[11px] tabular-nums">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-[#8E8E93]">
                        Target Size (Slot{' '}
                        {Math.min(guardrails.activeRealCount + 1, guardrails.targetSimultaneousStocks)}/
                        {guardrails.targetSimultaneousStocks}):{' '}
                      </span>
                      <span className="font-semibold text-[#30D158]">
                        {guardrails.recommendedPct}% ({formatMoney(guardrails.recommendedUsd, baseCurrency, false, 0)})
                      </span>
                    </div>
                    <span className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-[#A1A1AA]">
                      {guardrails.recommendedLimitedBy === 'cash'
                        ? 'Pool fully deployed'
                        : guardrails.slotsExceeded
                        ? '0 open slots'
                        : guardrails.recommendedLimitedBy === 'beta'
                        ? 'Beta-capped'
                        : `Pool ÷ ${guardrails.remainingSlots} open ${
                            guardrails.remainingSlots === 1 ? 'slot' : 'slots'
                          }`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] text-[#8E8E93]">
                    <span>
                      Beta Max ({guardrails.riskPerTradePct}% Risk):{' '}
                      <strong className="text-[#D4D4D8]">
                        {guardrails.betaMaxPct}% ({formatMoney(guardrails.betaMaxUsd, baseCurrency, false, 0)})
                      </strong>
                    </span>
                    <span>Beta Stop: -{guardrails.betaStopPct}%</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[10px] text-[#8E8E93] tabular-nums">
                    <span>
                      Proj. Swing Beta:{' '}
                      <strong className="text-[#D4D4D8]">{guardrails.projectedSwingBeta.toFixed(2)}x</strong>
                    </span>
                    <span>
                      Combined Stop Risk:{' '}
                      <strong className={guardrails.projectedOpenRiskExceeded ? 'text-[#E5B84B]' : 'text-[#D4D4D8]'}>
                        {guardrails.projectedOpenRiskPct}% / {guardrails.maxOpenRiskPct}%
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Indicative R:R Targets */}
                <div className="mt-2 grid grid-cols-3 gap-1.5 text-center text-[11px] tabular-nums">
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 px-1 py-1.5">
                    <div className="text-[10px] text-[#8E8E93]">R:R to POC</div>
                    <div className="font-semibold text-[#F5F5F7]">
                      {guardrails.rrToPoc !== null ? `${guardrails.rrToPoc}R` : '—'}
                    </div>
                    {guardrails.plannedGainPoc && (
                      <div
                        className={`text-[10px] ${
                          guardrails.plannedGainPoc.usd >= 0 ? 'text-[#A1A1AA]' : 'text-[#FF453A]'
                        }`}
                      >
                        {formatMoney(guardrails.plannedGainPoc.usd, tradeCurrency, true)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 px-1 py-1.5">
                    <div className="text-[10px] text-[#8E8E93]">TP Safe (Ind.)</div>
                    <div className="font-semibold text-[#30D158]">
                      {guardrails.rrToSafe !== null ? `${guardrails.rrToSafe}R` : '—'}
                    </div>
                    {guardrails.plannedGainSafe && (
                      <div
                        className={`text-[10px] ${
                          guardrails.plannedGainSafe.usd >= 0 ? 'text-[#30D158]/85' : 'text-[#FF453A]'
                        }`}
                      >
                        {formatMoney(guardrails.plannedGainSafe.usd, tradeCurrency, true)}
                      </div>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 px-1 py-1.5">
                    <div className="text-[10px] text-[#8E8E93]">TP Max (Ind.)</div>
                    <div className="font-semibold text-[#30D158]">
                      {guardrails.rrToMax !== null ? `${guardrails.rrToMax}R` : '—'}
                    </div>
                    {guardrails.plannedGainMax && (
                      <div
                        className={`text-[10px] ${
                          guardrails.plannedGainMax.usd >= 0 ? 'text-[#30D158]/85' : 'text-[#FF453A]'
                        }`}
                      >
                        {formatMoney(guardrails.plannedGainMax.usd, tradeCurrency, true)}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Guardrail Checklist */}
              <div className="space-y-2">
                <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                  <Sparkles className="h-3.5 w-3.5 text-[#A1A1AA]" />
                  Live Strategy Guardrails
                </h4>
                <div className="max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
                  {guardrails.items.map((item) => {
                    const styles =
                      item.severity === 'error'
                        ? 'border-[#FF453A]/35 bg-[#FF453A]/[0.08] text-[#FF6961]'
                        : item.severity === 'warning'
                        ? 'border-[#E5B84B]/30 bg-[#E5B84B]/[0.07] text-[#E5B84B]'
                        : item.severity === 'info'
                        ? 'border-white/12 bg-white/[0.04] text-[#D4D4D8]'
                        : 'border-white/[0.08] bg-white/[0.025] text-[#D4D4D8]';

                    const Icon =
                      item.severity === 'error'
                        ? AlertOctagon
                        : item.severity === 'warning'
                        ? AlertTriangle
                        : item.severity === 'info'
                        ? Info
                        : CheckCircle2;

                    const iconColor =
                      item.severity === 'pass' ? 'text-[#30D158]' : '';

                    return (
                      <div key={item.id} className={`rounded-lg border px-3 py-2 text-[11px] ${styles}`}>
                        <div className="flex items-center gap-1.5 font-medium">
                          <Icon className={`h-3.5 w-3.5 shrink-0 ${iconColor}`} />
                          <span>{item.label}</span>
                        </div>
                        <p className="mt-0.5 pl-5 text-[10px] text-[#8E8E93]">{item.detail}</p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Options Gamma Exposure (Barchart-Style Walls & Flip) */}
              <GammaExposureCard ticker={form.ticker} autoLoadTicker={gexTicker} />

              {/* Uniform Sector Rotation Heatmap (11 SPDRs + Benchmarks) */}
              <SectorRotationCard sector={form.sector} />
            </div>

            {/* Footer Actions */}
            <div className="mt-5 flex items-center justify-end gap-2 border-t border-white/[0.08] pt-4">
              <button
                type="button"
                onClick={onClose}
                className="btn-pro-ghost px-3.5 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="btn-pro-primary px-4 py-2 text-xs"
              >
                <Save className="h-3.5 w-3.5" />
                {saving
                  ? 'Saving...'
                  : editingTrade
                  ? 'Save Changes'
                  : panelIsPaper
                  ? 'Log Paper Trade'
                  : 'Log Swing Trade'}
              </button>
            </div>
          </aside>
        </form>
            );
          };

          if (editingTrade?.ibkr_source) {
            return (
              <div className="min-h-0 flex-1 overflow-y-auto">
                {renderTradeFormPanel('real', true)}
              </div>
            );
          }

          return (
            <div
              ref={modalCarouselRef}
              {...modalCarouselHandlers}
              className={`app-tab-snap-scroller flex min-h-0 flex-1 items-stretch ${
                isDraggingModalTabs ? 'cursor-grabbing select-none' : ''
              }`}
            >
              {MODAL_TABS.map((tab, idx) => {
                const isCurr = idx === modalTabIndex;
                const isNear =
                  Math.abs(idx - modalTabIndex) <= 1 ||
                  Math.abs(idx - modalPreviewIndex) <= 1;

                return (
                  <div
                    key={tab}
                    className={`app-tab-snap-panel h-full max-h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-y-contain ${
                      isCurr && modalSlideDirection === 'next'
                        ? 'tab-slide-next'
                        : isCurr && modalSlideDirection === 'prev'
                        ? 'tab-slide-prev'
                        : ''
                    }`}
                    onAnimationEnd={() => {
                      if (isCurr) clearModalSlideDirection();
                    }}
                  >
                    {!isNear ? (
                      <div className="h-40" aria-hidden="true" />
                    ) : tab === 'compare' ? (
                      <StockCompareView
                        portfolio={portfolio}
                        activeTrades={activeTrades}
                        tickers={compareState.tickers}
                        bundle={compareState.bundle}
                        loading={compareLoading}
                        error={compareError}
                        manualChecklists={compareState.manualChecklists}
                        preferences={compareState.preferences}
                        ranking={compareRanking}
                        onAddTicker={handleCompareAddTicker}
                        onRemoveTicker={handleCompareRemoveTicker}
                        onClearAll={handleCompareClearAll}
                        onRefresh={() => void fetchCompareBundle(compareState.tickers, true)}
                        onUpdateManual={handleCompareUpdateManual}
                        onUpdatePreferences={handleCompareUpdatePreferences}
                        onPickToLog={(cand, manual, opts) => applyComparedPick(cand, manual, opts)}
                      />
                    ) : (
                      renderTradeFormPanel(tab, isCurr)
                    )}
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>
    </div>
  );
}
