import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Info,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { getLocalTodayIso } from '../lib/calendar';
import { evaluatePreTradeGuardrails, formatUsd } from '../lib/strategy';
import {
  ENTRY_LINE_LABELS,
  type AnalystRating,
  type EntryLineType,
  type MarketSnapshot,
  type MarketStructure,
  type PortfolioSummary,
  type Timeframe,
  type Trade,
  type TradeFormData,
} from '../types/trading';
import { ChartDropzone } from './ChartDropzone';

interface NewTradeModalProps {
  portfolio: PortfolioSummary | null;
  activeTrades: Trade[];
  editingTrade?: Trade | null;
  initialEntryDate?: string | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onPreviewChart: (path: string) => void;
}

function buildInitialForm(trade?: Trade | null, initialEntryDate?: string | null): TradeFormData {
  if (trade) {
    return {
      ticker: trade.ticker,
      company_name: trade.company_name,
      sector: trade.sector,
      correlation_group: trade.correlation_group,
      timeframe: trade.timeframe,
      entry_date: trade.entry_date,
      entry_price: trade.entry_price,
      current_price: trade.current_price,
      position_size_usd: trade.position_size_usd,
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
    };
  }

  return {
    ticker: '',
    company_name: '',
    sector: '',
    correlation_group: '',
    timeframe: '4H+1D',
    entry_date: initialEntryDate || getLocalTodayIso(),
    entry_price: 0,
    current_price: 0,
    position_size_usd: 2500,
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
  };
}

export function NewTradeModal({
  portfolio,
  activeTrades,
  editingTrade,
  initialEntryDate,
  onClose,
  onSaved,
  onPreviewChart,
}: NewTradeModalProps) {
  const [form, setForm] = useState<TradeFormData>(() =>
    buildInitialForm(editingTrade, initialEntryDate)
  );
  const [showLPoints, setShowLPoints] = useState(
    Boolean(editingTrade?.l1_price || editingTrade?.h1_price || editingTrade?.l2_price || editingTrade?.h2_price || editingTrade?.l3_price)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const guardrails = useMemo(
    () => evaluatePreTradeGuardrails(form, portfolio, activeTrades, editingTrade?.id),
    [form, portfolio, activeTrades, editingTrade?.id]
  );

  const swingTargetUsd = portfolio?.metrics.swingTargetUsd ?? 27500;
  const posPctOfSwing = swingTargetUsd > 0 ? ((form.position_size_usd / swingTargetUsd) * 100).toFixed(1) : '0.0';

  const updateField = <K extends keyof TradeFormData>(key: K, value: TradeFormData[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'entry_price' && typeof value === 'number') {
        if (!editingTrade) {
          next.current_price = value;
          next.stop_loss_price = value > 0 ? Number((value * 0.95).toFixed(2)) : 0;
        }
      }
      if (key === 'entry_line_type') {
        next.ltf_confluence = value === 'HTF_LTF_CONFLUENCE';
        next.htf_bounce_confirmed = value === 'HTF_MIN' || value === 'HTF_LTF_CONFLUENCE';
      }
      return next;
    });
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

    setSaving(true);
    setError(null);
    try {
      const payload: TradeFormData = {
        ...form,
        ticker: form.ticker.trim().toUpperCase(),
        current_price: form.current_price > 0 ? form.current_price : form.entry_price,
        stop_loss_price:
          form.stop_loss_price > 0 ? form.stop_loss_price : Number((form.entry_price * 0.95).toFixed(2)),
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

  const handleTickerLookup = async () => {
    const clean = form.ticker.trim().toUpperCase();
    if (!clean) {
      setLookupError('Enter a ticker symbol first (e.g. AMD, BTDR).');
      return;
    }
    setLookingUp(true);
    setLookupError(null);
    try {
      const snap = await api.lookupTicker(clean);
      setSnapshot(snap);
      setForm((prev) => ({
        ...prev,
        ticker: snap.ticker,
        company_name: snap.companyName || prev.company_name,
        sector: snap.sector || prev.sector,
        current_price: snap.currentPrice,
        entry_price: editingTrade ? prev.entry_price : snap.currentPrice,
        stop_loss_price: editingTrade
          ? prev.stop_loss_price
          : Number((snap.currentPrice * 0.95).toFixed(2)),
        market_cap_m: snap.marketCapM ?? prev.market_cap_m,
        beta_1y: snap.beta1y ?? prev.beta_1y,
        analyst_rating: snap.analystRating ?? prev.analyst_rating,
        rsi_14: snap.rsi14 ?? prev.rsi_14,
        below_3ema: snap.ema10 !== null && snap.ema21 !== null && snap.ema50 !== null
          ? snap.below3Ema
          : prev.below_3ema,
      }));
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Ticker lookup failed');
    } finally {
      setLookingUp(false);
    }
  };

  const inputCls = 'glass-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums';
  const labelCls = 'mb-1 block text-[11px] font-medium text-[#8E8E93]';

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-3 backdrop-blur-md sm:p-5">
      <div className="glass-modal flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
              {editingTrade ? `Edit Trade — ${editingTrade.ticker}` : 'New Swing Trade — Pre-Trade Checklist & Logger'}
            </h2>
            <p className="text-xs text-[#8E8E93]">
              Validate L1–L2–L3 trendlines, +5% reversal, VRVP POC, 3-EMA position &amp; Beta sizing before entering
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="grid flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12">
          {/* Left Form Columns */}
          <div className="space-y-5 p-6 lg:col-span-8">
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
                <div>
                  <label className={labelCls}>Ticker *</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      required
                      placeholder="BTDR"
                      value={form.ticker}
                      onChange={(e) => updateField('ticker', e.target.value.toUpperCase())}
                      className={`${inputCls} font-semibold uppercase`}
                    />
                    <button
                      type="button"
                      onClick={handleTickerLookup}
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
                  <label className={labelCls}>Sector *</label>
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
                  <label className={labelCls}>Entry Price ($) *</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={form.entry_price || ''}
                    onChange={(e) => updateField('entry_price', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>

                <div className="sm:col-span-2">
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[11px] font-medium text-[#8E8E93]">
                      Position Size ($) — <span className="text-[#D4D4D8]">{posPctOfSwing}% of 55% Pool</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => updateField('position_size_usd', guardrails.betaMaxUsd)}
                      className="text-[11px] font-medium text-[#F5F5F7] hover:underline"
                    >
                      Use Beta Max (${guardrails.betaMaxUsd.toLocaleString()})
                    </button>
                  </div>
                  <input
                    type="number"
                    step="10"
                    required
                    value={form.position_size_usd || ''}
                    onChange={(e) => updateField('position_size_usd', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>

                <div>
                  <label className={labelCls}>Market Cap ($M)</label>
                  <input
                    type="number"
                    step="10"
                    value={form.market_cap_m || ''}
                    onChange={(e) => updateField('market_cap_m', Number(e.target.value))}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>1-Year Beta</label>
                  <input
                    type="number"
                    step="0.01"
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
                    step="0.5"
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

              {snapshot && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/35 px-3.5 py-2 text-[11px] tabular-nums">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold text-[#F5F5F7]">
                      {snapshot.ticker} · {snapshot.currency} {snapshot.currentPrice.toFixed(2)}
                    </span>
                    <span className="text-[#8E8E93]">
                      RSI(14): <strong className="text-[#D4D4D8]">{snapshot.rsi14 ?? '—'}</strong>
                    </span>
                    <span className="text-[#8E8E93]">
                      EMAs:{' '}
                      <strong className="text-[#D4D4D8]">
                        {snapshot.ema10 ? `$${snapshot.ema10.toFixed(2)}` : '—'} /{' '}
                        {snapshot.ema21 ? `$${snapshot.ema21.toFixed(2)}` : '—'} /{' '}
                        {snapshot.ema50 ? `$${snapshot.ema50.toFixed(2)}` : '—'}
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
                    Local Bearish Low ($){' '}
                    {guardrails.computedBouncePct !== null && (
                      <span className={guardrails.computedBouncePct >= 5 ? 'text-[#30D158]' : 'text-[#FF453A]'}>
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
                  <span>Green LTF Confluence</span>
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
                  <label className={labelCls}>VRVP POC Magnet ($)</label>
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
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[11px] font-medium text-[#8E8E93]">Hard Stop-Loss ($)</label>
                    <button
                      type="button"
                      onClick={() =>
                        form.entry_price > 0 &&
                        updateField('stop_loss_price', Number((form.entry_price * 0.95).toFixed(2)))
                      }
                      className="text-[11px] text-[#FF453A] hover:underline"
                    >
                      Set -5%
                    </button>
                  </div>
                  <input
                    type="number"
                    step="any"
                    value={form.stop_loss_price || ''}
                    onChange={(e) => updateField('stop_loss_price', Number(e.target.value))}
                    className={inputCls}
                  />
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
                  <label className={labelCls}>Indicative TP Safe Zone ($ — Red Dashed)</label>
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
                  <label className={labelCls}>Indicative TP Max Zone ($ — Yellow H1-H2)</label>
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
                  <label className={labelCls}>Secondary LTF Catch Line ($ — Optional)</label>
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

              {lookupError && (
                <div className="rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3 py-2 text-[11px] text-[#FF6961]">
                  {lookupError}
                </div>
              )}

              {snapshot && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/35 px-3.5 py-2 text-[11px] tabular-nums">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold text-[#F5F5F7]">
                      {snapshot.ticker} · {snapshot.currency} {snapshot.currentPrice.toFixed(2)}
                    </span>
                    <span className="text-[#8E8E93]">
                      RSI(14): <strong className="text-[#D4D4D8]">{snapshot.rsi14 ?? '—'}</strong>
                    </span>
                    <span className="text-[#8E8E93]">
                      EMAs:{' '}
                      <strong className="text-[#D4D4D8]">
                        {snapshot.ema10 ? `$${snapshot.ema10.toFixed(2)}` : '—'} /{' '}
                        {snapshot.ema21 ? `$${snapshot.ema21.toFixed(2)}` : '—'} /{' '}
                        {snapshot.ema50 ? `$${snapshot.ema50.toFixed(2)}` : '—'}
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
                    <div className="text-[#8E8E93]">Planned Risk (-5% Stop)</div>
                    <div className="font-semibold text-[#FF453A]">
                      -{formatUsd(guardrails.plannedRiskUsd)} ({guardrails.plannedRiskPct}%)
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 px-2.5 py-2">
                    <div className="text-[#8E8E93]">Beta Max Size</div>
                    <div className="font-semibold text-[#F5F5F7]">
                      {guardrails.betaMaxPct}% (${guardrails.betaMaxUsd.toLocaleString()})
                    </div>
                  </div>
                </div>

                {/* Indicative R:R Targets */}
                <div className="mt-2 grid grid-cols-3 gap-1.5 text-center text-[11px] tabular-nums">
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 py-1.5">
                    <div className="text-[10px] text-[#8E8E93]">R:R to POC</div>
                    <div className="font-semibold text-[#F5F5F7]">
                      {guardrails.rrToPoc !== null ? `${guardrails.rrToPoc}R` : '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 py-1.5">
                    <div className="text-[10px] text-[#8E8E93]">TP Safe (Ind.)</div>
                    <div className="font-semibold text-[#30D158]">
                      {guardrails.rrToSafe !== null ? `${guardrails.rrToSafe}R` : '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-white/[0.07] bg-black/35 py-1.5">
                    <div className="text-[10px] text-[#8E8E93]">TP Max (Ind.)</div>
                    <div className="font-semibold text-[#30D158]">
                      {guardrails.rrToMax !== null ? `${guardrails.rrToMax}R` : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Guardrail Checklist */}
              <div className="space-y-2">
                <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                  <Sparkles className="h-3.5 w-3.5 text-[#A1A1AA]" />
                  Live Strategy Guardrails
                </h4>
                <div className="max-h-[340px] space-y-1.5 overflow-y-auto pr-1">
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
                {saving ? 'Saving...' : editingTrade ? 'Save Changes' : 'Log Swing Trade'}
              </button>
            </div>
          </aside>
        </form>
      </div>
    </div>
  );
}
