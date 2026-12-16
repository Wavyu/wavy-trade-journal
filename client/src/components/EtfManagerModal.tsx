import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  DEFAULT_BENCHMARK_TICKER,
  DEFAULT_MAX_OPEN_RISK_PCT,
  formatMoney,
  formatPrice,
  getCurrencyShortLabel,
  normalizeBenchmarkTicker,
} from '../lib/strategy';
import {
  SUPPORTED_CURRENCIES,
  type MarketSearchResult,
  type PortfolioSummary,
} from '../types/trading';

interface EtfManagerModalProps {
  portfolio: PortfolioSummary;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

export function EtfManagerModal({
  portfolio,
  onClose,
  onUpdated,
}: EtfManagerModalProps) {
  const currentBaseCurrency = portfolio.config.base_currency || 'USD';
  const [totalCapital, setTotalCapital] = useState(String(portfolio.config.total_capital));
  const [baseCurrency, setBaseCurrency] = useState(currentBaseCurrency);
  const [swingPct, setSwingPct] = useState(String(portfolio.config.swing_target_pct));
  const [etfPct, setEtfPct] = useState(String(portfolio.config.etf_target_pct));
  const [cashPct, setCashPct] = useState(String(portfolio.config.cash_target_pct));
  const [baseMaxPct, setBaseMaxPct] = useState(String(portfolio.config.base_max_pos_pct));
  const [targetStocks, setTargetStocks] = useState(
    String(portfolio.config.target_simultaneous_stocks ?? 4)
  );
  const [riskPerTradePct, setRiskPerTradePct] = useState(
    String(portfolio.config.swing_risk_per_trade_pct ?? 3)
  );
  const [benchmarkTicker, setBenchmarkTicker] = useState(
    portfolio.config.benchmark_ticker || DEFAULT_BENCHMARK_TICKER
  );
  const [maxOpenRiskPct, setMaxOpenRiskPct] = useState(
    String(portfolio.config.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT)
  );

  // Multi-currency cash/balance combiner helper (e.g. USD + CHF -> Base Currency)
  const [showFxCombiner, setShowFxCombiner] = useState(false);
  const [combUsd, setCombUsd] = useState('');
  const [combChf, setCombChf] = useState('');
  const [combEur, setCombEur] = useState('');
  const [fxRatesToBase, setFxRatesToBase] = useState<Record<string, number>>({ [currentBaseCurrency]: 1 });
  const [loadingFx, setLoadingFx] = useState(false);

  const [newTicker, setNewTicker] = useState('');
  const [newName, setNewName] = useState('');
  const [newCurrency, setNewCurrency] = useState(currentBaseCurrency);
  const [newValue, setNewValue] = useState('');
  const [newShares, setNewShares] = useState('');
  const [etfSearchResults, setEtfSearchResults] = useState<MarketSearchResult[]>([]);
  const [etfSearchOpen, setEtfSearchOpen] = useState(false);
  const [etfSearching, setEtfSearching] = useState(false);
  const [etfHighlightedIdx, setEtfHighlightedIdx] = useState(0);
  const [etfLookingUp, setEtfLookingUp] = useState(false);
  const [etfLiveQuote, setEtfLiveQuote] = useState<{
    symbol: string;
    price: number;
    currency: string;
  } | null>(null);
  const etfTickerBoxRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const [etfValueDrafts, setEtfValueDrafts] = useState<Record<number, string>>(() =>
    Object.fromEntries(portfolio.etfs.map((e) => [e.id, String(e.value_usd)]))
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Keep form inputs synced when portfolio config or ETFs refresh (e.g. after IBKR sync or backup import)
  useEffect(() => {
    setTotalCapital(String(portfolio.config.total_capital));
    setBaseCurrency(portfolio.config.base_currency || 'USD');
    setNewCurrency(portfolio.config.base_currency || 'USD');
    setSwingPct(String(portfolio.config.swing_target_pct));
    setEtfPct(String(portfolio.config.etf_target_pct));
    setCashPct(String(portfolio.config.cash_target_pct));
    setBaseMaxPct(String(portfolio.config.base_max_pos_pct));
    setTargetStocks(String(portfolio.config.target_simultaneous_stocks ?? 4));
    setRiskPerTradePct(String(portfolio.config.swing_risk_per_trade_pct ?? 3));
    setBenchmarkTicker(portfolio.config.benchmark_ticker || DEFAULT_BENCHMARK_TICKER);
    setMaxOpenRiskPct(String(portfolio.config.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT));
  }, [
    portfolio.config.total_capital,
    portfolio.config.base_currency,
    portfolio.config.swing_target_pct,
    portfolio.config.etf_target_pct,
    portfolio.config.cash_target_pct,
    portfolio.config.base_max_pos_pct,
    portfolio.config.target_simultaneous_stocks,
    portfolio.config.swing_risk_per_trade_pct,
    portfolio.config.benchmark_ticker,
    portfolio.config.max_open_risk_pct,
  ]);

  useEffect(() => {
    if (!showFxCombiner) return;
    let cancelled = false;
    setLoadingFx(true);
    const currencies = ['USD', 'CHF', 'EUR'];
    Promise.all(
      currencies.map(async (cur) => {
        if (cur === baseCurrency) return [cur, 1] as const;
        try {
          const res = await api.getFxRate(cur, baseCurrency);
          return [cur, res.rate] as const;
        } catch {
          return [cur, null] as const;
        }
      })
    )
      .then((entries) => {
        if (cancelled) return;
        const next: Record<string, number> = { [baseCurrency]: 1 };
        for (const [cur, rate] of entries) {
          if (rate !== null) next[cur] = rate;
        }
        setFxRatesToBase(next);
      })
      .finally(() => {
        if (!cancelled) setLoadingFx(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showFxCombiner, baseCurrency]);

  useEffect(() => {
    setEtfValueDrafts(
      Object.fromEntries(portfolio.etfs.map((e) => [e.id, String(e.value_usd)]))
    );
  }, [portfolio.etfs]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (etfSearchOpen) {
          e.stopPropagation();
          setEtfSearchOpen(false);
          return;
        }
        if (!busy) {
          e.stopPropagation();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, busy, etfSearchOpen]);

  // Allow smooth mouse-wheel stepping on any focused numeric input (even when empty or step="any")
  useEffect(() => {
    const container = modalRef.current;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      const target = e.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'number') return;
      if (document.activeElement !== target || target.disabled || target.readOnly) return;

      e.preventDefault();

      const rawStep = target.getAttribute('step');
      const parsedStep = rawStep && rawStep !== 'any' ? Number(rawStep) : 1;
      const baseStep = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1;
      const step = e.shiftKey ? baseStep * 10 : baseStep;

      const rawMin = target.getAttribute('min');
      const rawMax = target.getAttribute('max');
      const min = rawMin !== null && rawMin !== '' && Number.isFinite(Number(rawMin)) ? Number(rawMin) : -Infinity;
      const max = rawMax !== null && rawMax !== '' && Number.isFinite(Number(rawMax)) ? Number(rawMax) : Infinity;

      const hasValue = target.value.trim() !== '' && Number.isFinite(Number(target.value));
      const current = hasValue ? Number(target.value) : 0;
      const direction = e.deltaY < 0 ? 1 : -1;
      const rawNext = current + direction * step;
      const clamped = Math.min(max, Math.max(min, rawNext));

      // Round cleanly to avoid floating-point artifacts (e.g. 0.30000000000000004)
      const decimals = Math.max(
        (String(step).split('.')[1] || '').length,
        hasValue ? (target.value.split('.')[1] || '').length : 0
      );
      const formatted =
        decimals > 0 ? String(Number(clamped.toFixed(Math.min(6, decimals)))) : String(Math.round(clamped));

      if (formatted === target.value) return;

      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(target, formatted);
        target.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, []);

  // Close ETF ticker suggestion dropdown on outside click
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (etfTickerBoxRef.current && !etfTickerBoxRef.current.contains(e.target as Node)) {
        setEtfSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, []);

  // Debounced live Yahoo Finance ticker search for ETFs
  useEffect(() => {
    if (!etfSearchOpen) return;
    const query = newTicker.trim();
    if (query.length < 2) {
      setEtfSearchResults([]);
      setEtfSearching(false);
      return;
    }

    let cancelled = false;
    setEtfSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchTickers(query);
        if (!cancelled) {
          setEtfSearchResults(res.results || []);
          setEtfHighlightedIdx(0);
        }
      } catch {
        if (!cancelled) {
          setEtfSearchResults([]);
        }
      } finally {
        if (!cancelled) {
          setEtfSearching(false);
        }
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [newTicker, etfSearchOpen]);

  const handleSelectEtfSuggestion = async (item: MarketSearchResult) => {
    setEtfSearchOpen(false);
    setEtfSearchResults([]);
    setNewTicker(item.symbol);
    if (item.name) setNewName(item.name);
    setEtfLookingUp(true);
    try {
      const snap = await api.lookupTicker(item.symbol);
      const resolvedSymbol = (snap.ticker || item.symbol).toUpperCase();
      const resolvedCur = (snap.currency || currentBaseCurrency).toUpperCase();
      setNewTicker(resolvedSymbol);
      if (snap.companyName) setNewName(snap.companyName);
      if ((SUPPORTED_CURRENCIES as readonly string[]).includes(resolvedCur)) {
        setNewCurrency(resolvedCur);
      }
      if (Number.isFinite(snap.currentPrice) && snap.currentPrice > 0) {
        setEtfLiveQuote({
          symbol: resolvedSymbol,
          price: snap.currentPrice,
          currency: resolvedCur,
        });
        const existingShares = Number(newShares);
        const existingValue = Number(newValue);
        if (newShares !== '' && Number.isFinite(existingShares) && existingShares > 0) {
          setNewValue((existingShares * snap.currentPrice).toFixed(2));
        } else if (newValue !== '' && Number.isFinite(existingValue) && existingValue > 0) {
          setNewShares((existingValue / snap.currentPrice).toFixed(4).replace(/\.?0+$/, ''));
        }
      } else {
        setEtfLiveQuote(null);
      }
    } catch {
      setEtfLiveQuote(null);
    } finally {
      setEtfLookingUp(false);
    }
  };

  const handleNewSharesChange = (val: string) => {
    setNewShares(val);
    if (etfLiveQuote && etfLiveQuote.price > 0) {
      const num = Number(val);
      if (val !== '' && Number.isFinite(num) && num >= 0) {
        setNewValue((num * etfLiveQuote.price).toFixed(2));
      } else if (val === '') {
        setNewValue('');
      }
    }
  };

  const handleNewValueChange = (val: string) => {
    setNewValue(val);
    if (etfLiveQuote && etfLiveQuote.price > 0) {
      const num = Number(val);
      if (val !== '' && Number.isFinite(num) && num >= 0) {
        setNewShares((num / etfLiveQuote.price).toFixed(4).replace(/\.?0+$/, ''));
      } else if (val === '') {
        setNewShares('');
      }
    }
  };

  const saveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const numTotal = Number(totalCapital);
    const numSwing = Number(swingPct);
    const numEtf = Number(etfPct);
    const numCash = Number(cashPct);
    const numBaseMax = Number(baseMaxPct);
    const numRisk = Number(riskPerTradePct);
    const numStocks = Math.round(Number(targetStocks));
    const cleanBenchmark = normalizeBenchmarkTicker(benchmarkTicker, '');
    const numMaxOpenRisk = Number(maxOpenRiskPct);

    if (!Number.isFinite(numTotal) || numTotal <= 0) {
      setMessage({ type: 'err', text: 'Total capital must be greater than 0.' });
      return;
    }
    if (
      !Number.isFinite(numSwing) || numSwing < 0 || numSwing > 100 ||
      !Number.isFinite(numEtf) || numEtf < 0 || numEtf > 100 ||
      !Number.isFinite(numCash) || numCash < 0 || numCash > 100
    ) {
      setMessage({ type: 'err', text: 'Each allocation split must be between 0% and 100%.' });
      return;
    }
    if (Math.abs(numSwing + numEtf + numCash - 100) > 0.01) {
      setMessage({ type: 'err', text: `Allocation split must sum to 100% (currently ${numSwing + numEtf + numCash}%).` });
      return;
    }
    if (!Number.isFinite(numBaseMax) || numBaseMax < 5 || numBaseMax > 100) {
      setMessage({ type: 'err', text: 'Hard max single position (%) must be between 5 and 100.' });
      return;
    }
    if (!Number.isFinite(numRisk) || numRisk < 0.25 || numRisk > 25) {
      setMessage({ type: 'err', text: 'Max risk per trade (% of swing pool) must be between 0.25 and 25.' });
      return;
    }
    if (!Number.isFinite(numStocks) || numStocks < 1 || numStocks > 20) {
      setMessage({ type: 'err', text: 'Target simultaneous stocks must be between 1 and 20.' });
      return;
    }
    if (!cleanBenchmark) {
      setMessage({ type: 'err', text: 'Benchmark ticker must be 1–15 valid ticker characters (e.g. SPY, VOO, QQQ).' });
      return;
    }
    if (!Number.isFinite(numMaxOpenRisk) || numMaxOpenRisk < 1 || numMaxOpenRisk > 50) {
      setMessage({ type: 'err', text: 'Max combined open risk (% of swing pool) must be between 1 and 50.' });
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const saved = await api.updatePortfolioConfig({
        total_capital: numTotal,
        base_currency: baseCurrency,
        swing_target_pct: numSwing,
        etf_target_pct: numEtf,
        cash_target_pct: numCash,
        base_max_pos_pct: numBaseMax,
        swing_risk_per_trade_pct: numRisk,
        target_simultaneous_stocks: numStocks,
        benchmark_ticker: cleanBenchmark,
        max_open_risk_pct: numMaxOpenRisk,
      });
      await onUpdated();
      if (
        saved?.config?.swing_risk_per_trade_pct === undefined ||
        saved?.config?.target_simultaneous_stocks === undefined
      ) {
        setMessage({
          type: 'err',
          text: 'Your running backend is older than the UI — close and reopen the [DEV] window so Target Stocks and Max Risk can save.',
        });
      } else {
        setMessage({ type: 'ok', text: 'Portfolio allocation & risk rules saved.' });
      }
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Save failed' });
    } finally {
      setBusy(false);
    }
  };

  const addEtf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTicker.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const shares = Number(newShares) || 0;
      const value = Number(newValue) || 0;
      await api.addEtf({
        ticker: newTicker.trim().toUpperCase(),
        name: newName.trim() || newTicker.trim().toUpperCase(),
        currency: newCurrency,
        shares,
        avg_cost: shares > 0 ? Number((value / shares).toFixed(2)) : 0,
        value_usd: value,
      });
      setNewTicker('');
      setNewName('');
      setNewValue('');
      setNewShares('');
      setEtfLiveQuote(null);
      setEtfSearchOpen(false);
      setEtfSearchResults([]);
      await onUpdated();
      setMessage({ type: 'ok', text: 'Core ETF added.' });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add ETF' });
    } finally {
      setBusy(false);
    }
  };

  const updateEtfValue = async (id: number, value_usd: number) => {
    if (!Number.isFinite(value_usd) || value_usd < 0) {
      const orig = portfolio.etfs.find((e) => e.id === id);
      if (orig) {
        setEtfValueDrafts((prev) => ({ ...prev, [id]: String(orig.value_usd) }));
      }
      setMessage({ type: 'err', text: 'ETF value must be a non-negative number.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api.updateEtf(id, { value_usd });
      await onUpdated();
    } catch (err) {
      const orig = portfolio.etfs.find((e) => e.id === id);
      if (orig) {
        setEtfValueDrafts((prev) => ({ ...prev, [id]: String(orig.value_usd) }));
      }
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update ETF value' });
    } finally {
      setBusy(false);
    }
  };

  const updateEtfCurrency = async (id: number, currency: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await api.updateEtf(id, { currency });
      await onUpdated();
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update ETF currency' });
    } finally {
      setBusy(false);
    }
  };

  const removeEtf = async (id: number) => {
    setBusy(true);
    setMessage(null);
    try {
      await api.deleteEtf(id);
      await onUpdated();
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to remove ETF' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
      onClick={() => !busy && onClose()}
    >
      <div
        ref={modalRef}
        className="glass-modal max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="glass-modal-header sticky top-0 z-10 flex items-center justify-between border-b border-white/[0.08] px-6 py-4 backdrop-blur-xl">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
              Portfolio Capital &amp; Core ETFs
            </h2>
            <p className="text-xs text-[#8E8E93]">
              Kelly Criterion {portfolio.config.swing_target_pct}% Swing / {portfolio.config.etf_target_pct}% Core ETFs / {portfolio.config.cash_target_pct}% Black Swan Reserve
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

        <div className="space-y-5 p-6">
          {message && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                message.type === 'ok'
                  ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                  : 'border-[#FF453A]/30 bg-[#FF453A]/10 text-[#FF6961]'
              }`}
            >
              {message.text}
            </div>
          )}

          {/* 1. Capital & Allocation Targets */}
          <form onSubmit={saveConfig} className="glass-subcard space-y-3 rounded-lg p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                1. Capital, Base Currency &amp; Kelly Split Rules
              </h3>
              <button
                type="button"
                onClick={() => setShowFxCombiner((v) => !v)}
                className="text-[11px] font-medium text-[#30D158] hover:underline"
              >
                {showFxCombiner ? 'Hide Multi-Currency Calculator' : '+ Combine USD + CHF Balances'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Base Currency</label>
                <select
                  value={baseCurrency}
                  onChange={(e) => setBaseCurrency(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm font-medium"
                  title="Match your IBKR Base Currency — all portfolio totals & P&L convert into this currency"
                >
                  {SUPPORTED_CURRENCIES.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">
                  Total Capital ({getCurrencyShortLabel(baseCurrency)})
                </label>
                <input
                  type="number"
                  step="any"
                  min="1"
                  value={totalCapital}
                  onChange={(e) => setTotalCapital(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Swing Pool (%)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={swingPct}
                  onChange={(e) => setSwingPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Core ETFs (%)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={etfPct}
                  onChange={(e) => setEtfPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Black Swan Cash (%)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  value={cashPct}
                  onChange={(e) => setCashPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
            </div>

            {showFxCombiner && (() => {
              const usdVal = Number(combUsd) || 0;
              const chfVal = Number(combChf) || 0;
              const eurVal = Number(combEur) || 0;
              const usdRate = fxRatesToBase.USD;
              const chfRate = fxRatesToBase.CHF;
              const eurRate = fxRatesToBase.EUR;
              const combinedBase = Number(
                (
                  usdVal * (usdRate ?? 1) +
                  chfVal * (chfRate ?? 1) +
                  eurVal * (eurRate ?? 1)
                ).toFixed(2)
              );
              return (
                <div className="space-y-2 rounded-lg border border-white/12 bg-black/40 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#D4D4D8]">
                      Multi-Currency Balance Combiner → {baseCurrency}
                    </span>
                    <span className="text-[11px] text-[#8E8E93] tabular-nums">
                      {loadingFx ? (
                        'Fetching live FX...'
                      ) : (
                        <>
                          {baseCurrency !== 'USD' && usdRate ? `1 USD = ${usdRate.toFixed(4)} ${baseCurrency}` : ''}
                          {baseCurrency !== 'USD' && baseCurrency !== 'CHF' && usdRate && chfRate ? ' · ' : ''}
                          {baseCurrency !== 'CHF' && chfRate ? `1 CHF = ${chfRate.toFixed(4)} ${baseCurrency}` : ''}
                        </>
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[10px] text-[#8E8E93]">USD Balance ($)</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="e.g. 3680"
                        value={combUsd}
                        onChange={(e) => setCombUsd(e.target.value)}
                        className="glass-input w-full rounded-lg px-2.5 py-1 text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] text-[#8E8E93]">CHF Balance (CHF)</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="e.g. 1980"
                        value={combChf}
                        onChange={(e) => setCombChf(e.target.value)}
                        className="glass-input w-full rounded-lg px-2.5 py-1 text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] text-[#8E8E93]">EUR Balance (€)</label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        placeholder="0"
                        value={combEur}
                        onChange={(e) => setCombEur(e.target.value)}
                        className="glass-input w-full rounded-lg px-2.5 py-1 text-xs tabular-nums"
                      />
                    </div>
                    <div className="flex flex-col justify-end">
                      <button
                        type="button"
                        disabled={combinedBase <= 0 || loadingFx}
                        onClick={() => setTotalCapital(String(combinedBase))}
                        className="btn-pro-ghost w-full justify-center px-2.5 py-1.5 text-[11px]"
                      >
                        Use {formatMoney(combinedBase, baseCurrency, false, 0)}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}
            {(() => {
              const parsedTotal = Number(totalCapital) || 0;
              const parsedSwingPct = Number(swingPct) || 0;
              const previewSwingUsd = (parsedTotal * parsedSwingPct) / 100;
              const parsedStocks = Math.max(1, Math.min(20, Math.round(Number(targetStocks) || 4)));
              const parsedRisk = Math.max(0.25, Math.min(25, Number(riskPerTradePct) || 3));
              const avgSlotPct = (100 / parsedStocks).toFixed(1);
              const avgSlotUsd = Math.round(previewSwingUsd / parsedStocks);
              const maxLossUsd = Math.round((previewSwingUsd * parsedRisk) / 100);
              return (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#8E8E93]">
                        Target Simultaneous Stocks (n)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        step="1"
                        value={targetStocks}
                        onChange={(e) => setTargetStocks(e.target.value)}
                        title="How many swing positions you plan to hold at the same time to deploy your swing pool"
                        className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                      />
                      <p className="mt-1 text-[10px] text-[#8E8E93] tabular-nums">
                        Avg ~{avgSlotPct}% ({formatMoney(avgSlotUsd, baseCurrency, false, 0)}) per slot across swing pool
                      </p>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#8E8E93]">
                        Max Risk / Trade (% Swing Pool)
                      </label>
                      <input
                        type="number"
                        min="0.25"
                        max="25"
                        step="0.25"
                        value={riskPerTradePct}
                        onChange={(e) => setRiskPerTradePct(e.target.value)}
                        title="Maximum percentage of your swing pool you are willing to lose per trade at hard stop"
                        className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                      />
                      <p className="mt-1 text-[10px] text-[#8E8E93] tabular-nums">
                        Max ~{formatMoney(maxLossUsd, baseCurrency, false, 0)} loss at hard stop
                      </p>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#8E8E93]">Hard Max Single Pos (%)</label>
                      <input
                        type="number"
                        min="5"
                        max="100"
                        step="1"
                        value={baseMaxPct}
                        onChange={(e) => setBaseMaxPct(e.target.value)}
                        title="Hard single-stock ceiling (% of swing pool) even if Beta and slot math allow more"
                        className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                      />
                      <p className="mt-1 text-[10px] text-[#8E8E93]">Single-stock ceiling</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#8E8E93]">Benchmark Ticker (Edge Comparison)</label>
                      <input
                        type="text"
                        maxLength={15}
                        placeholder="SPY"
                        value={benchmarkTicker}
                        onChange={(e) => setBenchmarkTicker(e.target.value.toUpperCase())}
                        className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm uppercase"
                      />
                      <p className="mt-1 text-[10px] text-[#8E8E93]">
                        Used in Analytics to measure stock-picking edge (e.g. SPY, VOO, QQQ)
                      </p>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[#8E8E93]">
                        Max Combined Open Risk (% Swing Pool)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="50"
                        step="0.5"
                        value={maxOpenRiskPct}
                        onChange={(e) => setMaxOpenRiskPct(e.target.value)}
                        className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                      />
                      <p className="mt-1 text-[10px] text-[#8E8E93] tabular-nums">
                        Alerts when total risk across all open stops exceeds {Number(maxOpenRiskPct) || DEFAULT_MAX_OPEN_RISK_PCT}% (≈{formatMoney((previewSwingUsd * (Number(maxOpenRiskPct) || DEFAULT_MAX_OPEN_RISK_PCT)) / 100, baseCurrency, false, 0)})
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <p className="text-[11px] text-[#8E8E93]">
                      Beta Sizing ({parsedRisk}% Risk, {parsedStocks} {parsedStocks === 1 ? 'Stock' : 'Stocks'}): Beta Stop ={' '}
                      <code className="text-[#D4D4D8]">8% × (Beta / 1.1)</code> (8%–20%); Target Size ={' '}
                      <code className="text-[#D4D4D8]">min(Remaining Pool ÷ Open Slots, {parsedRisk}% ÷ Stop%, Hard Cap)</code>.
                    </p>
                    <button
                      type="submit"
                      disabled={busy}
                      className="btn-pro-primary px-3.5 py-1.5 text-xs"
                    >
                      <Save className="h-3.5 w-3.5" /> Save Capital Rules
                    </button>
                  </div>
                </>
              );
            })()}
          </form>

          {/* 2. Core ETF Bucket */}
          <div className="glass-subcard space-y-3 rounded-lg p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              2. Core ETF Bucket ({portfolio.config.etf_target_pct}% Target — e.g. VOO, VXUS, BND)
            </h3>
            <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-black/30">
              {portfolio.etfs.map((etf) => {
                const etfCur = etf.currency || currentBaseCurrency;
                const isForeign = etfCur !== currentBaseCurrency;
                return (
                  <div key={etf.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                    <div>
                      <span className="font-semibold text-[#F5F5F7]">{etf.ticker}</span>
                      <span className="ml-2 text-[#8E8E93]">{etf.name}</span>
                      {isForeign && (
                        <span className="ml-2 text-[11px] text-[#636366] tabular-nums">
                          (≈ {formatMoney(etf.value_base ?? etf.value_usd, currentBaseCurrency, false, 0)})
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={etfCur}
                        disabled={busy}
                        onChange={(e) => void updateEtfCurrency(etf.id, e.target.value)}
                        className="glass-input rounded-lg px-1.5 py-1 text-[11px] font-medium disabled:opacity-50"
                        aria-label={`${etf.ticker} currency`}
                      >
                        {SUPPORTED_CURRENCIES.map((cur) => (
                          <option key={cur} value={cur}>
                            {cur}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        disabled={busy}
                        value={etfValueDrafts[etf.id] ?? String(etf.value_usd)}
                        onChange={(e) =>
                          setEtfValueDrafts((prev) => ({ ...prev, [etf.id]: e.target.value }))
                        }
                        onBlur={(e) => {
                          const val = Number(e.target.value);
                          if (Number.isFinite(val) && val !== etf.value_usd) {
                            void updateEtfValue(etf.id, val);
                          } else if (!Number.isFinite(val) || val < 0) {
                            setEtfValueDrafts((prev) => ({ ...prev, [etf.id]: String(etf.value_usd) }));
                          }
                        }}
                        className="glass-input w-24 rounded-lg px-2.5 py-1 text-right tabular-nums disabled:opacity-50"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void removeEtf(etf.id)}
                        className="rounded-md p-1.5 text-[#8E8E93] transition-colors hover:bg-[#FF453A]/15 hover:text-[#FF453A] disabled:opacity-50"
                        title="Delete ETF"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={addEtf}
              className="grid grid-cols-1 gap-2 sm:grid-cols-[96px_1fr_76px_80px_92px_auto]"
            >
              <div ref={etfTickerBoxRef} className="relative min-w-0">
                <input
                  type="text"
                  placeholder="Ticker"
                  value={newTicker}
                  onFocus={() => {
                    if (etfSearchResults.length > 0 && newTicker.trim().length >= 2) {
                      setEtfSearchOpen(true);
                    }
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value.toUpperCase();
                    setNewTicker(nextVal);
                    if (etfLiveQuote && nextVal.trim() !== etfLiveQuote.symbol) {
                      setEtfLiveQuote(null);
                    }
                    if (nextVal.trim().length >= 2) {
                      setEtfSearchOpen(true);
                    } else {
                      setEtfSearchOpen(false);
                      setEtfSearchResults([]);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!etfSearchOpen || etfSearchResults.length === 0) return;
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setEtfHighlightedIdx((idx) => (idx + 1) % etfSearchResults.length);
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setEtfHighlightedIdx((idx) => (idx - 1 + etfSearchResults.length) % etfSearchResults.length);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      const chosen = etfSearchResults[etfHighlightedIdx] || etfSearchResults[0];
                      if (chosen) void handleSelectEtfSuggestion(chosen);
                    }
                  }}
                  className="glass-input w-full min-w-0 rounded-lg px-2.5 py-1.5 pr-6 text-xs font-semibold uppercase"
                />
                {etfLookingUp && (
                  <RefreshCw className="pointer-events-none absolute right-2 top-2 h-3 w-3 animate-spin text-[#8E8E93]" />
                )}

                {etfSearchOpen && (etfSearching || etfSearchResults.length > 0) && (
                  <div className="absolute bottom-full left-0 z-50 mb-1 max-h-60 min-w-[290px] overflow-y-auto rounded-lg border border-white/15 bg-[#121216]/95 p-1 shadow-2xl backdrop-blur-xl sm:min-w-[340px]">
                    {etfSearching && etfSearchResults.length === 0 ? (
                      <div className="flex items-center gap-2 px-2.5 py-2 text-[11px] text-[#8E8E93]">
                        <RefreshCw className="h-3 w-3 animate-spin" />
                        <span>Searching Yahoo Finance...</span>
                      </div>
                    ) : (
                      etfSearchResults.map((item, idx) => (
                        <button
                          key={item.symbol}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            void handleSelectEtfSuggestion(item);
                          }}
                          onMouseEnter={() => setEtfHighlightedIdx(idx)}
                          className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                            idx === etfHighlightedIdx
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
              <input
                type="text"
                placeholder="ETF Name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="glass-input min-w-0 rounded-lg px-2.5 py-1.5 text-xs"
              />
              <select
                value={newCurrency}
                onChange={(e) => setNewCurrency(e.target.value)}
                className="glass-input rounded-lg px-2 py-1.5 text-xs font-medium"
                aria-label="New ETF currency"
              >
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="any"
                min="0"
                placeholder="Shares"
                value={newShares}
                onChange={(e) => handleNewSharesChange(e.target.value)}
                className="glass-input min-w-0 rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
              />
              <input
                type="number"
                step="any"
                min="0"
                placeholder={`Value (${getCurrencyShortLabel(newCurrency)})`}
                value={newValue}
                onChange={(e) => handleNewValueChange(e.target.value)}
                className="glass-input min-w-0 rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
              />
              <button
                type="submit"
                disabled={busy || !newTicker.trim()}
                className="btn-pro-ghost whitespace-nowrap px-3 py-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" /> Add ETF
              </button>
            </form>
            {etfLiveQuote && (
              <p className="text-[11px] text-[#8E8E93] tabular-nums">
                Live price for <strong className="text-[#D4D4D8]">{etfLiveQuote.symbol}</strong>:{' '}
                <strong className="text-[#F5F5F7]">
                  {formatPrice(etfLiveQuote.price, etfLiveQuote.currency)}
                </strong>{' '}
                · Enter Shares or Value to auto-calculate the other.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
