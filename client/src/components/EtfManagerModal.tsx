import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileUp,
  Lock,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateEu, formatDateTimeEu, formatUsd } from '../lib/strategy';
import type { DesktopUpdateState } from '../types/desktop';
import type { IbkrConfigStatus, IbkrSyncResult, PortfolioSummary } from '../types/trading';

interface EtfManagerModalProps {
  portfolio: PortfolioSummary;
  updateState?: DesktopUpdateState | null;
  appVersion?: string | null;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

export function EtfManagerModal({
  portfolio,
  updateState,
  appVersion,
  onClose,
  onUpdated,
}: EtfManagerModalProps) {
  const [totalCapital, setTotalCapital] = useState(String(portfolio.config.total_capital));
  const [swingPct, setSwingPct] = useState(String(portfolio.config.swing_target_pct));
  const [etfPct, setEtfPct] = useState(String(portfolio.config.etf_target_pct));
  const [cashPct, setCashPct] = useState(String(portfolio.config.cash_target_pct));
  const [baseMaxPct, setBaseMaxPct] = useState(String(portfolio.config.base_max_pos_pct));

  const [newTicker, setNewTicker] = useState('');
  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newShares, setNewShares] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const xmlFileRef = useRef<HTMLInputElement>(null);

  // IBKR Flex (Read-Only) State
  const [ibkrStatus, setIbkrStatus] = useState<IbkrConfigStatus | null>(null);
  const [flexToken, setFlexToken] = useState('');
  const [queryId, setQueryId] = useState('');
  const [etfTickersText, setEtfTickersText] = useState(
    portfolio.etfs.map((e) => e.ticker).join(', ')
  );
  const [syncCapital, setSyncCapital] = useState(true);
  const [importClosedTrades, setImportClosedTrades] = useState(true);
  const [showIbkrGuide, setShowIbkrGuide] = useState(false);
  const [ibkrPreview, setIbkrPreview] = useState<IbkrSyncResult | null>(null);
  const [pendingXml, setPendingXml] = useState<string | null>(null);

  const loadIbkrStatus = async () => {
    try {
      const cfg = await api.getIbkrConfig();
      setIbkrStatus(cfg);
      setQueryId(cfg.queryId || '');
      if (cfg.etfTickers?.length) {
        setEtfTickersText(cfg.etfTickers.join(', '));
      }
      setSyncCapital(cfg.syncCapital);
      setImportClosedTrades(cfg.importClosedTrades);
    } catch {
      // Ignore if IBKR endpoint unavailable
    }
  };

  useEffect(() => {
    loadIbkrStatus();
  }, []);

  const parseEtfTickers = () =>
    etfTickersText
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

  const saveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.updatePortfolioConfig({
        total_capital: Number(totalCapital),
        swing_target_pct: Number(swingPct),
        etf_target_pct: Number(etfPct),
        cash_target_pct: Number(cashPct),
        base_max_pos_pct: Number(baseMaxPct),
      });
      await onUpdated();
      setMessage({ type: 'ok', text: 'Portfolio allocation config saved.' });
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
        shares,
        avg_cost: shares > 0 ? Number((value / shares).toFixed(2)) : 0,
        value_usd: value,
      });
      setNewTicker('');
      setNewName('');
      setNewValue('');
      setNewShares('');
      await onUpdated();
      setMessage({ type: 'ok', text: 'Core ETF added.' });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add ETF' });
    } finally {
      setBusy(false);
    }
  };

  const updateEtfValue = async (id: number, value_usd: number) => {
    setBusy(true);
    try {
      await api.updateEtf(id, { value_usd });
      await onUpdated();
    } finally {
      setBusy(false);
    }
  };

  const removeEtf = async (id: number) => {
    setBusy(true);
    try {
      await api.deleteEtf(id);
      await onUpdated();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveIbkr = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const saved = await api.saveIbkrConfig({
        token: flexToken.trim() || undefined,
        queryId: queryId.trim(),
        etfTickers: parseEtfTickers(),
        syncCapital,
        importClosedTrades,
      });
      setIbkrStatus(saved);
      setFlexToken('');
      await onUpdated();
      setMessage({ type: 'ok', text: 'IBKR Flex (read-only) settings saved privately on your machine.' });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save IBKR settings' });
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewIbkrSync = async () => {
    setBusy(true);
    setMessage(null);
    setPendingXml(null);
    try {
      const preview = await api.syncIbkr({
        token: flexToken.trim() || undefined,
        queryId: queryId.trim() || undefined,
        etfTickers: parseEtfTickers(),
        syncCapital,
        importClosedTrades,
        dryRun: true,
      });
      setIbkrPreview(preview);
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'IBKR Flex preview failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleXmlUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const xml = await file.text();
      const preview = await api.importIbkrXml({
        xml,
        etfTickers: parseEtfTickers(),
        syncCapital,
        importClosedTrades,
        dryRun: true,
      });
      setPendingXml(xml);
      setIbkrPreview(preview);
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Invalid IBKR Flex XML file' });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleApplyIbkrSync = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if (pendingXml) {
        await api.importIbkrXml({
          xml: pendingXml,
          etfTickers: parseEtfTickers(),
          syncCapital,
          importClosedTrades,
          dryRun: false,
        });
      } else {
        await api.syncIbkr({
          token: flexToken.trim() || undefined,
          queryId: queryId.trim() || undefined,
          etfTickers: parseEtfTickers(),
          syncCapital,
          importClosedTrades,
          dryRun: false,
        });
      }
      setIbkrPreview(null);
      setPendingXml(null);
      await Promise.all([onUpdated(), loadIbkrStatus()]);
      setMessage({ type: 'ok', text: 'IBKR Flex sync applied to your local journal.' });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to apply IBKR sync' });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectIbkr = async () => {
    if (!window.confirm('Remove saved IBKR Flex token and Query ID from this device?')) return;
    setBusy(true);
    setMessage(null);
    try {
      const next = await api.deleteIbkrConfig();
      setIbkrStatus(next);
      setFlexToken('');
      setQueryId('');
      setIbkrPreview(null);
      setPendingXml(null);
      await onUpdated();
      setMessage({ type: 'ok', text: 'IBKR Flex credentials removed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api.importBackup(parsed);
      await onUpdated();
      setMessage({ type: 'ok', text: `Restored backup (${res.trades} trades).` });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Invalid backup file' });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleLoadDemo = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api.loadDemo();
      await onUpdated();
      setMessage({ type: 'ok', text: 'Sample trades loaded (tagged DEMO; your real trades were kept untouched).' });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load sample trades' });
    } finally {
      setBusy(false);
    }
  };

  const handleClearDemo = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.clearDemo();
      await onUpdated();
      setMessage({
        type: 'ok',
        text: res.deletedTrades > 0
          ? `Removed ${res.deletedTrades} sample demo trade(s).`
          : 'No sample demo trades found.',
      });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to clear demo trades' });
    } finally {
      setBusy(false);
    }
  };

  const handleCheckUpdates = async () => {
    if (!window.apexDesktop?.isDesktop) return;
    setBusy(true);
    try {
      const st = await window.apexDesktop.checkForUpdates();
      if (st.status === 'not-available') {
        setMessage({ type: 'ok', text: `Wavy Trade Journal v${appVersion || '1.0.0'} is up to date.` });
      } else if (st.status === 'disabled') {
        setMessage({ type: 'ok', text: st.message || 'Auto-update feed not configured yet.' });
      } else if (st.status === 'error') {
        setMessage({ type: 'err', text: st.message || 'Could not check for updates.' });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="glass-modal max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-white/[0.08] bg-[#16161A]/90 px-6 py-4 backdrop-blur-xl">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">
              Portfolio Capital, Core ETFs &amp; IBKR Flex Sync
            </h2>
            <p className="text-xs text-[#8E8E93]">Kelly Criterion 55% Swing / 30% Core ETFs / 15% Black Swan Reserve</p>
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
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              1. Capital &amp; Kelly Split Rules
            </h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Total Capital ($)</label>
                <input
                  type="number"
                  step="100"
                  value={totalCapital}
                  onChange={(e) => setTotalCapital(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Swing Pool (%)</label>
                <input
                  type="number"
                  step="1"
                  value={swingPct}
                  onChange={(e) => setSwingPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Core ETFs (%)</label>
                <input
                  type="number"
                  step="1"
                  value={etfPct}
                  onChange={(e) => setEtfPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Black Swan Cash (%)</label>
                <input
                  type="number"
                  step="1"
                  value={cashPct}
                  onChange={(e) => setCashPct(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Base Max Pos (%)</label>
                <input
                  type="number"
                  step="1"
                  value={baseMaxPct}
                  onChange={(e) => setBaseMaxPct(e.target.value)}
                  title="Base max % of swing pool at Beta <= 1.1 (scales down automatically for higher Beta)"
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-sm tabular-nums"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-[11px] text-[#8E8E93]">
                Beta Sizing Rule: Base Max scales inversely by <code className="text-[#D4D4D8]">1.1 / Beta</code> when Beta &gt; 1.1.
              </p>
              <button
                type="submit"
                disabled={busy}
                className="btn-pro-primary px-3.5 py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5" /> Save Capital Rules
              </button>
            </div>
          </form>

          {/* 2. Core ETF Bucket */}
          <div className="glass-subcard space-y-3 rounded-lg p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              2. Core ETF Bucket (30% Target — e.g. VOO, VXUS, BND)
            </h3>
            <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-black/30">
              {portfolio.etfs.map((etf) => (
                <div key={etf.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="font-semibold text-[#F5F5F7]">{etf.ticker}</span>
                    <span className="ml-2 text-[#8E8E93]">{etf.name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[#8E8E93]">Value ($):</span>
                    <input
                      type="number"
                      defaultValue={etf.value_usd}
                      onBlur={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val !== etf.value_usd) {
                          updateEtfValue(etf.id, val);
                        }
                      }}
                      className="glass-input w-24 rounded-lg px-2.5 py-1 text-right tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => removeEtf(etf.id)}
                      className="rounded-md p-1.5 text-[#8E8E93] transition-colors hover:bg-[#FF453A]/15 hover:text-[#FF453A]"
                      title="Delete ETF"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={addEtf} className="grid grid-cols-1 gap-2 sm:grid-cols-5">
              <input
                type="text"
                placeholder="Ticker (e.g. QQQ)"
                value={newTicker}
                onChange={(e) => setNewTicker(e.target.value)}
                className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
              />
              <input
                type="text"
                placeholder="ETF Name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="glass-input rounded-lg px-2.5 py-1.5 text-xs sm:col-span-2"
              />
              <input
                type="number"
                placeholder="Value ($)"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                className="glass-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
              />
              <button
                type="submit"
                disabled={busy || !newTicker.trim()}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5" /> Add ETF
              </button>
            </form>
          </div>

          {/* 3. IBKR Flex Sync (Read-Only) */}
          <div className="glass-subcard space-y-3 rounded-lg p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#30D158]" />
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  3. IBKR Flex Sync (Read-Only)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                {ibkrStatus?.tokenEncrypted && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-[#30D158]/30 bg-[#30D158]/10 px-2 py-0.5 text-[10px] font-medium text-[#30D158]">
                    <Lock className="h-2.5 w-2.5" />
                    Encrypted ({ibkrStatus.encryptionBackend || 'OS Keyring'})
                  </span>
                )}
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                    ibkrStatus?.configured
                      ? 'border-[#30D158]/30 bg-[#30D158]/10 text-[#30D158]'
                      : 'border-white/[0.08] bg-white/[0.04] text-[#8E8E93]'
                  }`}
                >
                  {ibkrStatus?.configured ? 'Connected · Read-Only' : 'Not Configured'}
                </span>
              </div>
            </div>

            {ibkrStatus?.tokenDecryptFailed && (
              <div className="flex items-start gap-2 rounded-lg border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-3 py-2 text-[11px] text-[#E5B84B]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Saved IBKR token could not be decrypted on this machine/runtime. Re-enter your Flex Token below and click Save Settings.
                </span>
              </div>
            )}

            {ibkrStatus && (
              <div className="rounded-lg border border-white/[0.07] bg-black/30 px-3 py-2 text-[11px] text-[#8E8E93]">
                <span className="font-medium text-[#D4D4D8]">
                  {ibkrStatus.isExternalDataDir ? 'Private Local Vault (Outside Workspace): ' : 'Local Storage: '}
                </span>
                <code className="text-[#A1A1AA]">{ibkrStatus.dataDir}</code>
                {ibkrStatus.lastSyncAt && (
                  <span className="ml-2 text-[#636366]">
                    · Last sync: {formatDateTimeEu(ibkrStatus.lastSyncAt)}
                  </span>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowIbkrGuide((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-medium text-[#D4D4D8] hover:text-white"
            >
              {showIbkrGuide ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              How to get your free IBKR Flex Token (5 min)
            </button>

            {showIbkrGuide && (
              <ol className="list-decimal space-y-1 rounded-lg border border-white/[0.07] bg-black/35 py-2.5 pl-7 pr-3 text-[11px] text-[#A1A1AA]">
                <li>Log into <strong>IBKR Client Portal</strong> → <strong>Performance &amp; Reports</strong> → <strong>Flex Queries</strong>.</li>
                <li>Click the gear icon next to <strong>Flex Web Service Configuration</strong>, enable it, and generate a <strong>Current Token</strong> (read-only).</li>
                <li>Create an <strong>Activity Flex Query</strong> (Format: <strong>XML</strong>) enabling: <strong>Equity Summary in Base</strong>, <strong>Cash Report</strong>, <strong>Open Positions</strong>, and <strong>Trades</strong> (Execution level).</li>
                <li>Paste your <strong>Token</strong> and <strong>Query ID</strong> below, then click <strong>Preview Live Sync</strong>.</li>
              </ol>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">
                  Flex Token {ibkrStatus?.configured && <span className="text-[#636366]">({ibkrStatus.tokenMasked})</span>}
                </label>
                <input
                  type="password"
                  placeholder={ibkrStatus?.configured ? 'Saved (enter to replace)' : 'Paste Flex Token'}
                  value={flexToken}
                  onChange={(e) => setFlexToken(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Activity Flex Query ID</label>
                <input
                  type="text"
                  placeholder="e.g. 987654"
                  value={queryId}
                  onChange={(e) => setQueryId(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#8E8E93]">Core ETF Tickers (30% Bucket)</label>
                <input
                  type="text"
                  placeholder="VOO, VXUS, BND"
                  value={etfTickersText}
                  onChange={(e) => setEtfTickersText(e.target.value)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs uppercase"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-[#D4D4D8]">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={syncCapital}
                  onChange={(e) => setSyncCapital(e.target.checked)}
                  className="accent-white"
                />
                <span>Update Total Capital from IBKR NAV</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={importClosedTrades}
                  onChange={(e) => setImportClosedTrades(e.target.checked)}
                  className="accent-white"
                />
                <span>Import / Close Swing Trades from Flex Fills</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleSaveIbkr}
                disabled={busy || (!flexToken.trim() && !ibkrStatus?.configured) || !queryId.trim()}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Save className="h-3.5 w-3.5 text-[#A1A1AA]" /> Save Settings
              </button>
              <button
                type="button"
                onClick={handlePreviewIbkrSync}
                disabled={busy || ((!flexToken.trim() || !queryId.trim()) && !ibkrStatus?.configured)}
                className="btn-pro-primary px-3.5 py-1.5 text-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Preview Live Sync
              </button>
              <button
                type="button"
                onClick={() => xmlFileRef.current?.click()}
                disabled={busy}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <FileUp className="h-3.5 w-3.5 text-[#A1A1AA]" /> Import Flex XML
              </button>
              <input
                ref={xmlFileRef}
                type="file"
                accept=".xml,text/xml"
                className="hidden"
                onChange={handleXmlUpload}
              />
              {ibkrStatus?.configured && (
                <button
                  type="button"
                  onClick={handleDisconnectIbkr}
                  disabled={busy}
                  className="ml-auto rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/10 px-3 py-1.5 text-xs font-medium text-[#FF6961] hover:bg-[#FF453A]/20"
                >
                  Disconnect
                </button>
              )}
            </div>

            {/* Preview Diff Panel */}
            {ibkrPreview && (
              <div className="space-y-3 rounded-lg border border-white/15 bg-black/45 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-[#F5F5F7]">
                      Sync Preview ({ibkrPreview.accountMasked})
                    </span>
                    <span className="ml-2 text-[#8E8E93]">
                      {ibkrPreview.fromDate && ibkrPreview.toDate
                        ? `${formatDateEu(ibkrPreview.fromDate)} → ${formatDateEu(ibkrPreview.toDate)}`
                        : 'Flex Report'}
                    </span>
                  </div>
                  <div className="tabular-nums text-[#A1A1AA]">
                    NAV: <strong className="text-[#F5F5F7]">{formatUsd(ibkrPreview.navUsd)}</strong> · Cash:{' '}
                    <strong className="text-[#F5F5F7]">{formatUsd(ibkrPreview.cashUsd)}</strong>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 tabular-nums">
                  <div className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2">
                    <div className="text-[10px] text-[#8E8E93]">Total Capital</div>
                    <div className="font-semibold text-[#F5F5F7]">
                      {ibkrPreview.capitalUpdate.willUpdate
                        ? `${formatUsd(ibkrPreview.capitalUpdate.from)} → ${formatUsd(ibkrPreview.capitalUpdate.to)}`
                        : 'No change'}
                    </div>
                  </div>
                  <div className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2">
                    <div className="text-[10px] text-[#8E8E93]">Core ETFs</div>
                    <div className="font-semibold text-[#F5F5F7]">{ibkrPreview.etfsUpdated.length} synced</div>
                  </div>
                  <div className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2">
                    <div className="text-[10px] text-[#8E8E93]">Open Swings</div>
                    <div className="font-semibold text-[#30D158]">{ibkrPreview.openSwings.length} positions</div>
                  </div>
                  <div className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2">
                    <div className="text-[10px] text-[#8E8E93]">Closed Trades</div>
                    <div className="font-semibold text-[#F5F5F7]">
                      {ibkrPreview.closedSwings.length} new ({ibkrPreview.skippedCount} skipped)
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIbkrPreview(null);
                      setPendingXml(null);
                    }}
                    className="btn-pro-ghost px-3 py-1.5 text-xs"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyIbkrSync}
                    disabled={busy}
                    className="btn-pro-primary px-3.5 py-1.5 text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Apply Sync to Journal
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 4. Local Export / Import */}
          <div className="glass-subcard space-y-3 rounded-lg p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              4. Local SQLite Portability &amp; Backups
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/api/backup/export"
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Download className="h-3.5 w-3.5 text-[#A1A1AA]" /> Export Full JSON (incl. Charts)
              </a>
              <a
                href="/api/backup/export-csv"
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-[#A1A1AA]" /> Export Trades CSV
              </a>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Upload className="h-3.5 w-3.5 text-[#A1A1AA]" /> Import JSON Backup
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={handleImportJson}
              />
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadDemo}
                  disabled={busy}
                  className="btn-pro-ghost px-3 py-1.5 text-xs"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#E5B84B]" /> Load Sample Trades
                </button>
                <button
                  type="button"
                  onClick={handleClearDemo}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/10 px-3 py-1.5 text-xs font-medium text-[#FF6961] transition-colors hover:bg-[#FF453A]/20"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Clear Demo Trades
                </button>
              </div>
            </div>
          </div>

          {window.apexDesktop?.isDesktop && (
            <div className="glass-subcard flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3">
              <div className="text-xs">
                <span className="font-semibold text-[#F5F5F7]">
                  Wavy Trade Journal {appVersion ? `v${appVersion}` : ''}
                </span>
                <span className="ml-2 text-[#8E8E93]">
                  {updateState?.status === 'downloading'
                    ? `Downloading update (${Math.round(updateState.percent || 0)}%)...`
                    : updateState?.status === 'downloaded'
                    ? `Update v${updateState.version || ''} ready to install`
                    : updateState?.status === 'checking'
                    ? 'Checking for updates...'
                    : 'Updates install cleanly in-place without removing your journal.'}
                </span>
              </div>
              {updateState?.status === 'downloaded' ? (
                <button
                  type="button"
                  onClick={() => void window.apexDesktop?.installUpdate()}
                  className="btn-pro-primary px-3 py-1.5 text-xs"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Restart &amp; Update
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCheckUpdates}
                  disabled={busy || updateState?.status === 'checking' || updateState?.status === 'downloading'}
                  className="btn-pro-ghost px-3 py-1.5 text-xs"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${updateState?.status === 'checking' ? 'animate-spin' : ''}`} /> Check for Updates
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
