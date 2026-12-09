import React, { useState } from 'react';
import { CheckCircle2, Lock, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import type { PortfolioSummary } from '../types/trading';

interface OnboardingModalProps {
  portfolio: PortfolioSummary;
  onCompleted: () => Promise<void>;
}

export function OnboardingModal({ portfolio, onCompleted }: OnboardingModalProps) {
  const [totalCapital, setTotalCapital] = useState(String(portfolio.config.total_capital || 10000));
  const [swingPct, setSwingPct] = useState(String(portfolio.config.swing_target_pct || 55));
  const [etfPct, setEtfPct] = useState(String(portfolio.config.etf_target_pct || 30));
  const [cashPct, setCashPct] = useState(String(portfolio.config.cash_target_pct || 15));
  const [baseMaxPct, setBaseMaxPct] = useState(String(portfolio.config.base_max_pos_pct || 20));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const splitSum = Number(swingPct || 0) + Number(etfPct || 0) + Number(cashPct || 0);
  const isSplitValid = Math.abs(splitSum - 100) <= 0.01;
  const isCapitalValid = Number(totalCapital) > 0;

  const saveAndFinish = async ({ loadSampleTrades }: { loadSampleTrades: boolean }) => {
    if (!isCapitalValid) {
      setError('Starting capital must be greater than 0.');
      return;
    }
    if (!isSplitValid) {
      setError(`Allocation split must total 100% (currently ${splitSum}%).`);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await api.updatePortfolioConfig({
        total_capital: Number(totalCapital),
        swing_target_pct: Number(swingPct),
        etf_target_pct: Number(etfPct),
        cash_target_pct: Number(cashPct),
        base_max_pos_pct: Number(baseMaxPct) || 20,
        onboarding_completed: true,
      });

      if (loadSampleTrades) {
        await api.loadDemo();
      }

      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save initial configuration');
    } finally {
      setBusy(false);
    }
  };

  const handleSkip = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.updatePortfolioConfig({ onboarding_completed: true });
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dismiss setup');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void saveAndFinish({ loadSampleTrades: false });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md">
      <div className="glass-modal w-full max-w-xl rounded-2xl p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 items-center justify-center rounded-xl border border-[#30D158]/35 bg-white/[0.07] px-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]">
              <span className="text-sm font-bold tracking-wider text-[#F5F5F7]">
                WT<span className="text-[#30D158]">J</span>
              </span>
            </div>
            <div>
              <h2 className="text-lg font-semibold tracking-tight text-[#F5F5F7]">
                Welcome to Wavy Trade Journal
              </h2>
              <p className="text-xs text-[#8E8E93]">
                Set your starting account size &amp; Kelly allocation rules to begin.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-[#30D158]/30 bg-[#30D158]/10 px-2.5 py-1 text-[10px] font-medium text-[#30D158]">
            <Lock className="h-3 w-3" /> 100% Local
          </span>
        </div>

        <p className="mt-4 rounded-lg border border-white/[0.07] bg-black/35 px-3.5 py-2.5 text-xs leading-relaxed text-[#A1A1AA]">
          Your trades, chart screenshots, and optional IBKR Flex credentials stay strictly on this PC. Nothing is uploaded to any server.
        </p>

        {error && (
          <div className="mt-4 rounded-lg border border-[#FF453A]/35 bg-[#FF453A]/10 px-3.5 py-2.5 text-xs text-[#FF6961]">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#A1A1AA]">
                Starting Total Capital ($)
              </label>
              <input
                type="number"
                step="100"
                min="1"
                value={totalCapital}
                onChange={(e) => setTotalCapital(e.target.value)}
                className="glass-input w-full rounded-lg px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[#A1A1AA]">
                Base Max Position (% of Swing Pool)
              </label>
              <input
                type="number"
                step="1"
                min="5"
                max="50"
                value={baseMaxPct}
                onChange={(e) => setBaseMaxPct(e.target.value)}
                className="glass-input w-full rounded-lg px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="glass-subcard rounded-xl p-3.5">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-medium text-[#A1A1AA]">Kelly Portfolio Split</span>
              <span
                className={`tabular-nums font-medium ${
                  isSplitValid ? 'text-[#30D158]' : 'text-[#FF6961]'
                }`}
              >
                Total: {Number.isFinite(splitSum) ? splitSum : 0}%
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1 block text-[10px] text-[#8E8E93]">Swing Pool (%)</label>
                <input
                  type="number"
                  step="1"
                  value={swingPct}
                  onChange={(e) => setSwingPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8E8E93]">Core ETFs (%)</label>
                <input
                  type="number"
                  step="1"
                  value={etfPct}
                  onChange={(e) => setEtfPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-[#8E8E93]">Cash Reserve (%)</label>
                <input
                  type="number"
                  step="1"
                  value={cashPct}
                  onChange={(e) => setCashPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={handleSkip}
              disabled={busy}
              className="text-left text-xs text-[#8E8E93] underline-offset-4 hover:text-[#F5F5F7] hover:underline disabled:opacity-50"
            >
              Skip for now
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void saveAndFinish({ loadSampleTrades: true })}
                disabled={busy || !isCapitalValid || !isSplitValid}
                className="btn-pro-ghost px-3.5 py-2 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#E5B84B]" />
                <span>Start + Load Sample Trades</span>
              </button>
              <button
                type="submit"
                disabled={busy || !isCapitalValid || !isSplitValid}
                className="btn-pro-primary px-4 py-2 text-xs"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Start Clean Journal</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
