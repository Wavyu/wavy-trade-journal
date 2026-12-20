import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Info,
  Landmark,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  VaudTaxConfig,
  VaudTaxSecurityOverride,
  VaudTaxStatement,
} from '../types/tax';

interface VaudTaxModalProps {
  onClose: () => void;
}

type TaxTab = 'securities' | 'dividends' | 'cash' | 'mutations' | 'circular36';

function fmtChf(amount: number | undefined | null): string {
  const n = Number(amount ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  const neg = safe < 0 ? '-' : '';
  const [intPart, decPart] = Math.abs(safe).toFixed(2).split('.');
  return `${neg}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, "'")}.${decPart}`;
}

function fmtQty(q: number | undefined | null): string {
  const n = Number(q ?? 0);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

function fmtDateCh(iso: string | undefined): string {
  if (!iso) return '-';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

export function VaudTaxModal({ onClose }: VaudTaxModalProps) {
  const xmlInputRef = useRef<HTMLInputElement>(null);

  const defaultTaxYear = useMemo(() => new Date().getFullYear() - 1, []);
  const [config, setConfig] = useState<VaudTaxConfig | null>(null);
  const [taxQueryId, setTaxQueryId] = useState('');
  const [taxYear, setTaxYear] = useState(defaultTaxYear);
  const [showGuide, setShowGuide] = useState(false);

  const [statement, setStatement] = useState<VaudTaxStatement | null>(null);
  const [isDemo, setIsDemo] = useState(false);
  const [activeTab, setActiveTab] = useState<TaxTab>('securities');

  const [overrides, setOverrides] = useState<Record<string, VaudTaxSecurityOverride>>({});
  const [fxDraft, setFxDraft] = useState<Record<string, string>>({});
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [canton, setCanton] = useState('VD');

  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    api
      .getVaudTaxConfig()
      .then((cfg) => {
        setConfig(cfg);
        setTaxQueryId(cfg.taxQueryId || '');
        setCanton(cfg.canton || 'VD');
        setFirstName(cfg.firstName || '');
        setLastName(cfg.lastName || '');
      })
      .catch(() => {});
  }, []);

  const hydrateFromStatement = (stmt: VaudTaxStatement, demoFlag = false) => {
    setStatement(stmt);
    setIsDemo(demoFlag);
    setTaxYear(stmt.taxYear);
    setCanton(stmt.canton || 'VD');
    const nameParts = (stmt.client?.name || '').trim().split(/\s+/);
    setFirstName(stmt.client?.firstName || (nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : ''));
    setLastName(stmt.client?.lastName || (nameParts.length > 0 ? nameParts[nameParts.length - 1] : ''));

    const nextFx: Record<string, string> = {};
    const usedCcys = new Set<string>();
    stmt.bankAccounts.forEach((a) => usedCcys.add(a.currency));
    stmt.securities.forEach((s) => usedCcys.add(s.currency));
    stmt.liabilities.forEach((l) => usedCcys.add(l.currency));
    usedCcys.delete('CHF');
    for (const ccy of Array.from(usedCcys).sort()) {
      const rate = stmt.fxRatesToChf?.[ccy];
      nextFx[ccy] = Number.isFinite(Number(rate)) ? Number(rate).toFixed(4) : '1.0000';
    }
    setFxDraft(nextFx);

    const nextOv: Record<string, VaudTaxSecurityOverride> = {};
    for (const sec of stmt.securities) {
      const key = sec.isin || sec.key;
      nextOv[key] = {
        valor: sec.valor || '',
        endUnitPrice: sec.endUnitPrice,
        imputedDividendChf: sec.imputedDividendChf > 0 ? sec.imputedDividendChf : '',
        country: sec.country,
        category: sec.category,
      };
    }
    setOverrides(nextOv);
  };

  const handleLoadDemo = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.parseVaudTax({ demo: true, taxYear, fetchOfficialFx: true });
      hydrateFromStatement(res.statement, true);
      setMessage({
        type: 'ok',
        text: `Loaded sample Canton de Vaud ${res.statement.taxYear} IBKR statement (NESN, AAPL, accumulating CSPX, NVDA swing).`,
      });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load sample year.' });
    } finally {
      setBusy(false);
    }
  };

  const handleFetchIbkr = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.parseVaudTax({
        useSavedIbkr: true,
        queryId: taxQueryId.trim(),
        fetchOfficialFx: true,
      });
      hydrateFromStatement(res.statement, false);
      setMessage({
        type: 'ok',
        text: `Fetched IBKR Full-Year Tax Statement for ${res.statement.taxYear} (${res.statement.securities.length} securities, FX: ${res.statement.fxSource}).`,
      });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to fetch IBKR statement.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUploadXml = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const xml = await file.text();
      const res = await api.parseVaudTax({ xml, fetchOfficialFx: true });
      hydrateFromStatement(res.statement, false);
      setMessage({
        type: 'ok',
        text: `Parsed ${file.name} (${res.statement.taxYear}) — ${res.statement.securities.length} securities, ${res.statement.summary.dividendsCount} dividend/income events.`,
      });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to parse IBKR XML file.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRecompute = async (save = false, fxOverride?: { rates: Record<string, number>; source: string; rateDate: string }) => {
    if (!statement) return null;
    setBusy(true);
    setMessage(null);
    try {
      const fxRatesToChf: Record<string, number> = fxOverride
        ? { ...fxOverride.rates, CHF: 1 }
        : { CHF: 1 };
      if (!fxOverride) {
        for (const [ccy, val] of Object.entries(fxDraft)) {
          const parsed = Number(val);
          if (Number.isFinite(parsed) && parsed > 0) fxRatesToChf[ccy] = parsed;
        }
      }

      const res = await api.recomputeVaudTax({
        statement,
        fxRatesToChf,
        fxSource: fxOverride?.source || statement.fxSource,
        fxRateDate: fxOverride?.rateDate || statement.fxRateDate,
        overrides,
        canton,
        client: {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          name: [firstName.trim(), lastName.trim()].filter(Boolean).join(' ') || statement.client?.name,
        },
        saveOverrides: save && !isDemo,
      });
      hydrateFromStatement(res.statement, isDemo);
      if (save && !isDemo) {
        setMessage({ type: 'ok', text: 'Recalculated totals and saved Valor / ICTax overrides locally.' });
      }
      return res.statement;
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Recalculation failed.' });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshEstvFx = async () => {
    if (!statement) return;
    setBusy(true);
    setMessage(null);
    try {
      const fx = await api.fetchVaudTaxFxRates(statement.taxYear);
      if (fx.source !== 'ESTV/BAZG') {
        setMessage({
          type: 'err',
          text: `Could not reach ESTV/BAZG rates for ${statement.taxYear}. Kept current FX rates (you can also edit them manually).`,
        });
        setBusy(false);
        return;
      }
      await handleRecompute(false, fx);
      setMessage({ type: 'ok', text: `Updated official ESTV/BAZG year-end FX rates (${fx.rateDate}).` });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'FX rate refresh failed.' });
      setBusy(false);
    }
  };

  const handleExport = async (kind: 'pdf' | 'ech0196-pdf' | 'ech0196-xml' | 'csv') => {
    if (!statement) return;
    setExporting(kind);
    setMessage(null);
    try {
      // Ensure latest inline edits are applied before exporting
      const latest = (await handleRecompute(false)) || statement;
      const out = await api.downloadVaudTaxExport(kind, latest);
      const label =
        kind === 'ech0196-pdf'
          ? `Downloaded ${out.filename}${out.segments ? ` (${out.segments} PDF417 barcode segment${out.segments > 1 ? 's' : ''})` : ''}.`
          : `Downloaded ${out.filename}.`;
      setMessage({ type: 'ok', text: label });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Export failed.' });
    } finally {
      setExporting(null);
    }
  };

  const updateOverrideField = (key: string, field: keyof VaudTaxSecurityOverride, value: string) => {
    setOverrides((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] || {}),
        [field]: value,
      },
    }));
  };

  const usedForeignCurrencies = Object.keys(fxDraft).sort();

  const dividendRows = useMemo(() => {
    if (!statement) return [];
    const list: Array<{ sec: VaudTaxStatement['securities'][number]; div: VaudTaxStatement['securities'][number]['dividends'][number] }> = [];
    for (const sec of statement.securities) {
      for (const div of sec.dividends) {
        list.push({ sec, div });
      }
    }
    return list.sort((a, b) => a.div.date.localeCompare(b.div.date));
  }, [statement]);

  const mutationRows = useMemo(() => {
    if (!statement) return [];
    const list: Array<{ sec: VaudTaxStatement['securities'][number]; mut: VaudTaxStatement['securities'][number]['mutations'][number] }> = [];
    for (const sec of statement.securities) {
      for (const mut of sec.mutations) {
        list.push({ sec, mut });
      }
    }
    return list.sort((a, b) => a.mut.date.localeCompare(b.mut.date));
  }, [statement]);

  const sum = statement?.summary;
  const c36 = statement?.circular36;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="glass-modal flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#30D158]/30 bg-[#30D158]/15 text-[#30D158]">
              <Landmark className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
                  Vaud Tax Statement Generator
                </h2>
                <span className="rounded border border-[#30D158]/30 bg-[#30D158]/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#30D158]">
                  VD · eCH-0196 v2.2
                </span>
                {isDemo && (
                  <span className="rounded border border-[#E5B84B]/40 bg-[#E5B84B]/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#E5B84B]">
                    Sample Data
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#8E8E93]">
                Generate Canton de Vaud <span className="text-[#A1A1AA]">État des titres</span> PDF, Swiss CSV, and <span className="text-[#A1A1AA]">eCH-0196 PDF417</span> barcode statement from IBKR Flex XML.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/[0.08] hover:text-[#F5F5F7]"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {message && (
            <div
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                message.type === 'ok'
                  ? 'border-[#30D158]/35 bg-[#30D158]/10 text-[#30D158]'
                  : 'border-[#FF453A]/35 bg-[#FF453A]/10 text-[#FF6961]'
              }`}
            >
              {message.type === 'ok' ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span>{message.text}</span>
            </div>
          )}

          {/* Source Card */}
          <div className="glass-subcard space-y-3 rounded-xl p-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[190px] flex-1">
                <label className="mb-1 block text-[11px] font-medium text-[#A1A1AA]">
                  IBKR Full-Year Tax Flex Query ID
                </label>
                <input
                  type="text"
                  value={taxQueryId}
                  onChange={(e) => setTaxQueryId(e.target.value)}
                  placeholder="e.g. 987654321"
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>

              <div className="w-[100px]">
                <label className="mb-1 block text-[11px] font-medium text-[#A1A1AA]">
                  Tax Year
                </label>
                <input
                  type="number"
                  min={2015}
                  max={2100}
                  value={taxYear}
                  onChange={(e) => setTaxYear(Number(e.target.value) || defaultTaxYear)}
                  className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleFetchIbkr()}
                disabled={busy || !config?.hasSavedIbkrToken}
                title={
                  config?.hasSavedIbkrToken
                    ? 'Fetch Full-Year Flex XML using your saved encrypted IBKR token'
                    : 'Save your IBKR Flex Token in Settings -> IBKR Sync first, or upload an XML file'
                }
                className="btn-pro-primary px-3 py-1.5 text-xs disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                Fetch from IBKR
              </button>

              <button
                type="button"
                onClick={() => xmlInputRef.current?.click()}
                disabled={busy}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Upload className="h-3.5 w-3.5 text-[#A1A1AA]" />
                Upload Flex XML
              </button>
              <input
                ref={xmlInputRef}
                type="file"
                accept=".xml,application/xml,text/xml"
                className="hidden"
                onChange={handleUploadXml}
              />

              <button
                type="button"
                onClick={() => void handleLoadDemo()}
                disabled={busy}
                className="btn-pro-ghost px-3 py-1.5 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#E5B84B]" />
                Load Sample Vaud Year
              </button>
            </div>

            {!config?.hasSavedIbkrToken && (
              <p className="text-[11px] text-[#8E8E93]">
                No saved IBKR Flex token detected — you can upload any full-year <code className="text-[#A1A1AA]">.xml</code> Flex statement, try the sample Vaud year, or save your token in Settings → IBKR Sync.
              </p>
            )}

            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#A1A1AA] transition-colors hover:text-[#F5F5F7]"
            >
              {showGuide ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              IBKR Full-Year Tax Flex Query Setup Guide
            </button>

            {showGuide && (
              <div className="rounded-lg border border-white/[0.08] bg-black/25 p-3 text-[11px] leading-relaxed text-[#A1A1AA]">
                <p className="mb-1.5 font-semibold text-[#F5F5F7]">
                  In IBKR Client Portal → Performance &amp; Reports → Flex Queries → Activity Flex Query:
                </p>
                <ul className="list-inside list-disc space-y-1 text-[#8E8E93]">
                  <li>Period: <strong className="text-[#F5F5F7]">Last Calendar Year</strong> (Jan 1 – Dec 31), Format: <strong className="text-[#F5F5F7]">XML</strong></li>
                  <li>Include sections: <strong className="text-[#F5F5F7]">Account Information</strong>, <strong className="text-[#F5F5F7]">Open Positions (Summary)</strong>, <strong className="text-[#F5F5F7]">Trades (Execution)</strong>, <strong className="text-[#F5F5F7]">Cash Transactions (Detail)</strong>, <strong className="text-[#F5F5F7]">Cash Report</strong>, <strong className="text-[#F5F5F7]">Corporate Actions</strong>, and <strong className="text-[#F5F5F7]">Change in NAV</strong>.</li>
                  <li>Make sure <strong className="text-[#F5F5F7]">ISIN</strong> and <strong className="text-[#F5F5F7]">FX Rate to Base</strong> columns are checked in Open Positions, Trades, and Cash Transactions.</li>
                  <li>Reuses your existing read-only IBKR Flex Token securely stored via Windows DPAPI / macOS Keychain.</li>
                </ul>
              </div>
            )}
          </div>

          {/* Empty state */}
          {!statement && (
            <div className="glass-subcard flex flex-col items-center justify-center rounded-xl py-12 text-center">
              <Landmark className="mb-3 h-8 w-8 text-[#8E8E93]/60" />
              <p className="text-sm font-medium text-[#F5F5F7]">
                Load an IBKR Full-Year Flex Statement to begin
              </p>
              <p className="mt-1 max-w-md text-xs text-[#8E8E93]">
                Automatically splits Swiss 35% <span className="text-[#A1A1AA]">Impôt anticipé</span> (Col. A) from foreign dividends (Col. B / DA-1 / R-US), detects accumulating UCITS ETFs for ICTax entry, checks Circular 36 criteria, and builds an <span className="text-[#A1A1AA]">eCH-0196</span> barcode PDF.
              </p>
            </div>
          )}

          {/* Loaded Statement Workspace */}
          {statement && sum && c36 && (
            <>
              {/* Taxpayer & FX Rates Strip */}
              <div className="glass-subcard flex flex-wrap items-end justify-between gap-3 rounded-xl p-3.5">
                <div className="flex flex-wrap items-end gap-2.5">
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-[#8E8E93]">
                      First Name
                    </label>
                    <input
                      type="text"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      className="glass-input w-32 rounded-lg px-2 py-1 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-[#8E8E93]">
                      Last Name
                    </label>
                    <input
                      type="text"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      className="glass-input w-36 rounded-lg px-2 py-1 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] uppercase tracking-wider text-[#8E8E93]">
                      Canton
                    </label>
                    <input
                      type="text"
                      maxLength={2}
                      value={canton}
                      onChange={(e) => setCanton(e.target.value.toUpperCase())}
                      className="glass-input w-14 rounded-lg px-2 py-1 text-center text-xs uppercase"
                    />
                  </div>
                  <div className="pb-1 text-[11px] text-[#8E8E93]">
                    Depot: <span className="font-mono text-[#F5F5F7]">{statement.accountId}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  {usedForeignCurrencies.map((ccy) => (
                    <div key={ccy}>
                      <label className="mb-1 block text-[10px] uppercase tracking-wider text-[#8E8E93]">
                        1 {ccy} → CHF
                      </label>
                      <input
                        type="number"
                        step="0.0001"
                        value={fxDraft[ccy] ?? ''}
                        onChange={(e) => setFxDraft((p) => ({ ...p, [ccy]: e.target.value }))}
                        className="glass-input w-20 rounded-lg px-2 py-1 text-right text-xs tabular-nums"
                      />
                    </div>
                  ))}
                  <span className="mb-1.5 rounded border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[10px] text-[#A1A1AA]">
                    FX: {statement.fxSource} ({fmtDateCh(statement.fxRateDate)})
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRefreshEstvFx()}
                    disabled={busy}
                    className="btn-pro-ghost px-2.5 py-1 text-[11px]"
                    title="Fetch official year-end exchange rates from ESTV/BAZG"
                  >
                    <RefreshCw className="h-3 w-3" /> ESTV Rates
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRecompute(true)}
                    disabled={busy}
                    className="btn-pro-primary px-2.5 py-1 text-[11px]"
                  >
                    Recalculate &amp; Save
                  </button>
                </div>
              </div>

              {/* 4 KPI Summary Cards */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="glass-subcard rounded-xl p-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                    Fortune mobilière au 31.12
                  </div>
                  <div className="mt-1 text-lg font-semibold text-[#F5F5F7] tabular-nums">
                    CHF {fmtChf(sum.totalTaxValueChf)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E8E93] tabular-nums">
                    Titres {fmtChf(sum.totalSecTaxValueChf)} · Cash {fmtChf(sum.totalCashTaxValueChf)}
                    {sum.totalLiabilitiesChf > 0 ? ` · Dette -${fmtChf(sum.totalLiabilitiesChf)}` : ''}
                  </div>
                </div>

                <div className="glass-subcard rounded-xl p-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                    Rendements bruts (Col. A + B)
                  </div>
                  <div className="mt-1 text-lg font-semibold text-[#F5F5F7] tabular-nums">
                    CHF {fmtChf(sum.totalGrossRevenueChf)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E8E93] tabular-nums">
                    Col. A {fmtChf(sum.totalGrossRevenueAChf)} · Col. B {fmtChf(sum.totalGrossRevenueBChf)}
                  </div>
                </div>

                <div className="glass-subcard rounded-xl p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                      Impôt anticipé + DA-1
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                        sum.da1Eligible
                          ? 'bg-[#30D158]/15 text-[#30D158]'
                          : 'bg-white/[0.06] text-[#8E8E93]'
                      }`}
                    >
                      {sum.da1Eligible ? 'DA-1 ≥ 100' : 'DA-1 < 100'}
                    </span>
                  </div>
                  <div className="mt-1 text-lg font-semibold text-[#30D158] tabular-nums">
                    CHF {fmtChf(sum.totalWithHoldingTaxClaimChf + sum.totalDa1TaxCreditChf)}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E8E93] tabular-nums">
                    IA 35%: {fmtChf(sum.totalWithHoldingTaxClaimChf)} · DA-1: {fmtChf(sum.totalDa1TaxCreditChf)}
                  </div>
                </div>

                <div className="glass-subcard rounded-xl p-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]">
                    Circulaire AFC n° 36
                  </div>
                  <div
                    className={`mt-1 flex items-center gap-1.5 text-lg font-semibold ${
                      c36.allCriteriaSafe ? 'text-[#30D158]' : 'text-[#E5B84B]'
                    }`}
                  >
                    {c36.allCriteriaSafe ? (
                      <ShieldCheck className="h-4.5 w-4.5" />
                    ) : (
                      <AlertTriangle className="h-4.5 w-4.5" />
                    )}
                    <span>{c36.allCriteriaSafe ? 'Safe Harbor' : 'Review Criteria'}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8E8E93] tabular-nums">
                    Rotation {c36.turnoverMultiple.toFixed(2)}x · P&amp;L privé {fmtChf(c36.realizedPnlChf)}
                  </div>
                </div>
              </div>

              {/* Accumulating ETF ICTax Warning */}
              {sum.accumulatingEtfWarningCount > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5B84B]/35 bg-[#E5B84B]/10 px-3.5 py-2.5 text-xs text-[#E5B84B]">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      <strong>{sum.accumulatingEtfWarningCount} accumulating UCITS ETF(s)</strong> detected without imputed taxable dividend income. In Switzerland, accumulating ETFs are taxed on their ESTV <strong>ICTax</strong> imputed distribution — click the ICTax icon below and enter the total CHF amount.
                    </span>
                  </div>
                  <a
                    href={`https://www.ictax.admin.ch/extern/en.html#/ratelist/${statement.taxYear}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#E5B84B]/40 bg-[#E5B84B]/15 px-2.5 py-1 text-[11px] font-medium text-[#E5B84B] hover:bg-[#E5B84B]/25"
                  >
                    Open ICTax {statement.taxYear} <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}

              {/* Sub-tabs */}
              <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.08] bg-white/[0.03] p-1">
                {(
                  [
                    ['securities', `État des titres (${statement.securities.length})`],
                    ['dividends', `Dividendes & DA-1 (${dividendRows.length})`],
                    ['cash', `Comptes & Dettes (${statement.bankAccounts.length + statement.liabilities.length})`],
                    ['mutations', `Mutations (${mutationRows.length})`],
                    ['circular36', 'Circulaire 36'],
                  ] as Array<[TaxTab, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                      activeTab === id
                        ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                        : 'text-[#8E8E93] hover:text-[#F5F5F7]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* TAB: État des titres */}
              {activeTab === 'securities' && (
                <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                  <table className="w-full min-w-[860px] text-left text-xs">
                    <thead className="border-b border-white/[0.08] bg-white/[0.04] text-[10px] uppercase tracking-wider text-[#8E8E93]">
                      <tr>
                        <th className="px-3 py-2">Ticker / Designation</th>
                        <th className="px-2 py-2">ISIN / Country</th>
                        <th className="px-2 py-2">Valor</th>
                        <th className="px-2 py-2 text-right">Qty 01.01</th>
                        <th className="px-2 py-2 text-right">Qty 31.12</th>
                        <th className="px-2 py-2 text-right">Unit Price 31.12</th>
                        <th className="px-2 py-2 text-right">Tax Value CHF</th>
                        <th className="px-2 py-2 text-right">ICTax Div. CHF</th>
                        <th className="px-2 py-2 text-right">Rev. / IA+DA1</th>
                        <th className="px-2 py-2 text-center">ICTax</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {statement.securities.map((sec) => {
                        const ovKey = sec.isin || sec.key;
                        const ov = overrides[ovKey] || {};
                        const taxCredit = sec.withHoldingTaxClaimChf + sec.da1TaxCreditChf;
                        return (
                          <tr
                            key={sec.key}
                            className={sec.needsIctaxCheck ? 'bg-[#E5B84B]/[0.05]' : 'hover:bg-white/[0.02]'}
                          >
                            <td className="px-3 py-2">
                              <div className="font-semibold text-[#F5F5F7]">
                                {sec.symbol}
                                <span className="ml-1.5 rounded bg-white/[0.06] px-1 py-0.5 text-[9px] font-normal text-[#A1A1AA]">
                                  {sec.category}
                                </span>
                                {sec.needsIctaxCheck && (
                                  <span className="ml-1.5 rounded bg-[#E5B84B]/20 px-1 py-0.5 text-[9px] font-semibold text-[#E5B84B]">
                                    ACC ETF
                                  </span>
                                )}
                              </div>
                              <div className="max-w-[210px] truncate text-[10px] text-[#8E8E93]">
                                {sec.name}
                              </div>
                            </td>
                            <td className="px-2 py-2">
                              <div className="font-mono text-[11px] text-[#A1A1AA]">
                                {sec.isin || '-'}
                              </div>
                              <div className="text-[10px] text-[#8E8E93]">
                                {sec.country} · {sec.currency}
                              </div>
                            </td>
                            <td className="px-2 py-2">
                              <input
                                type="text"
                                placeholder="Valor #"
                                value={String(ov.valor ?? '')}
                                onChange={(e) => updateOverrideField(ovKey, 'valor', e.target.value)}
                                className="glass-input w-20 rounded px-1.5 py-1 text-[11px] tabular-nums"
                              />
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#A1A1AA]">
                              {fmtQty(sec.openQty)}
                            </td>
                            <td className="px-2 py-2 text-right font-medium tabular-nums text-[#F5F5F7]">
                              {fmtQty(sec.endQty)}
                            </td>
                            <td className="px-2 py-2 text-right">
                              {sec.endQty > 0 ? (
                                <input
                                  type="number"
                                  step="0.0001"
                                  value={ov.endUnitPrice ?? sec.endUnitPrice}
                                  onChange={(e) =>
                                    updateOverrideField(ovKey, 'endUnitPrice', e.target.value)
                                  }
                                  className="glass-input w-22 rounded px-1.5 py-1 text-right text-[11px] tabular-nums"
                                />
                              ) : (
                                <span className="text-[#8E8E93]">-</span>
                              )}
                            </td>
                            <td className="px-2 py-2 text-right font-medium tabular-nums text-[#F5F5F7]">
                              {fmtChf(sec.taxValueChf)}
                            </td>
                            <td className="px-2 py-2 text-right">
                              <input
                                type="number"
                                step="0.01"
                                placeholder="0.00"
                                value={String(ov.imputedDividendChf ?? '')}
                                onChange={(e) =>
                                  updateOverrideField(ovKey, 'imputedDividendChf', e.target.value)
                                }
                                title="Enter total ICTax imputed taxable income in CHF (especially for accumulating UCITS ETFs)"
                                className={`glass-input w-20 rounded px-1.5 py-1 text-right text-[11px] tabular-nums ${
                                  sec.needsIctaxCheck ? '!border-[#E5B84B]/50' : ''
                                }`}
                              />
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums">
                              <div className="text-[#F5F5F7]">{fmtChf(sec.totalGrossRevenueChf)}</div>
                              {taxCredit > 0 && (
                                <div className="text-[10px] text-[#30D158]">
                                  +{fmtChf(taxCredit)}
                                </div>
                              )}
                            </td>
                            <td className="px-2 py-2 text-center">
                              <a
                                href={`https://www.ictax.admin.ch/extern/en.html#/ratelist/${statement.taxYear}`}
                                target="_blank"
                                rel="noreferrer"
                                title={`Look up ${sec.isin || sec.symbol} in ESTV ICTax ${statement.taxYear}`}
                                className="inline-flex h-6 w-6 items-center justify-center rounded border border-white/[0.1] bg-white/[0.04] text-[#A1A1AA] hover:text-[#F5F5F7]"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* TAB: Dividendes & DA-1 */}
              {activeTab === 'dividends' && (
                <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                  <table className="w-full min-w-[760px] text-left text-xs">
                    <thead className="border-b border-white/[0.08] bg-white/[0.04] text-[10px] uppercase tracking-wider text-[#8E8E93]">
                      <tr>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-2 py-2">Security</th>
                        <th className="px-2 py-2">Description</th>
                        <th className="px-2 py-2 text-center">Col.</th>
                        <th className="px-2 py-2 text-right">Gross Native</th>
                        <th className="px-2 py-2 text-right">Gross CHF</th>
                        <th className="px-2 py-2 text-right">IA 35% CHF</th>
                        <th className="px-2 py-2 text-right">DA-1 (15%)</th>
                        <th className="px-2 py-2 text-right">R-US / Excess</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {dividendRows.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-8 text-center text-[#8E8E93]">
                            No dividends or ICTax imputed income recorded for this year.
                          </td>
                        </tr>
                      ) : (
                        dividendRows.map(({ sec, div }) => (
                          <tr key={div.id} className="hover:bg-white/[0.02]">
                            <td className="px-3 py-2 tabular-nums text-[#A1A1AA]">
                              {fmtDateCh(div.date)}
                            </td>
                            <td className="px-2 py-2 font-medium text-[#F5F5F7]">
                              {sec.symbol} <span className="text-[10px] text-[#8E8E93]">({sec.country})</span>
                            </td>
                            <td className="px-2 py-2 text-[#A1A1AA]">
                              {div.description}
                              {div.isImputed && (
                                <span className="ml-1.5 rounded bg-[#64D2FF]/15 px-1 py-0.5 text-[9px] text-[#64D2FF]">
                                  ICTax
                                </span>
                              )}
                            </td>
                            <td className="px-2 py-2 text-center">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  div.column === 'A'
                                    ? 'bg-[#30D158]/15 text-[#30D158]'
                                    : 'bg-white/[0.08] text-[#A1A1AA]'
                                }`}
                              >
                                {div.column}
                              </span>
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#A1A1AA]">
                              {fmtChf(div.grossNative)} {div.currency}
                            </td>
                            <td className="px-2 py-2 text-right font-medium tabular-nums text-[#F5F5F7]">
                              {fmtChf(div.grossChf)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#30D158]">
                              {div.withHoldingTaxClaim > 0 ? fmtChf(div.withHoldingTaxClaim) : '-'}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#64D2FF]">
                              {div.da1TaxCredit > 0 ? fmtChf(div.da1TaxCredit) : '-'}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#E5B84B]">
                              {div.rusAdditionalWithholding + div.nonRecoverableTax > 0
                                ? fmtChf(div.rusAdditionalWithholding + div.nonRecoverableTax)
                                : '-'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* TAB: Comptes & Dettes */}
              {activeTab === 'cash' && (
                <div className="space-y-3">
                  <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/[0.08] bg-white/[0.04] text-[10px] uppercase tracking-wider text-[#8E8E93]">
                        <tr>
                          <th className="px-3 py-2">Account / Liability</th>
                          <th className="px-2 py-2">Currency</th>
                          <th className="px-2 py-2 text-right">Balance (Native)</th>
                          <th className="px-2 py-2 text-right">FX → CHF</th>
                          <th className="px-2 py-2 text-right">Tax Value CHF</th>
                          <th className="px-2 py-2 text-right">Credit Int. CHF</th>
                          <th className="px-2 py-2 text-right">Debit Int. CHF</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {statement.bankAccounts.map((acc) => (
                          <tr key={acc.id} className="hover:bg-white/[0.02]">
                            <td className="px-3 py-2 font-medium text-[#F5F5F7]">{acc.accountName}</td>
                            <td className="px-2 py-2 text-[#A1A1AA]">{acc.currency}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#F5F5F7]">
                              {fmtChf(acc.endingBalanceNative)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#A1A1AA]">
                              {acc.fxRateToChf.toFixed(4)}
                            </td>
                            <td className="px-2 py-2 text-right font-medium tabular-nums text-[#F5F5F7]">
                              {fmtChf(acc.taxValueChf)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#30D158]">
                              {fmtChf(acc.creditInterestChf)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#8E8E93]">
                              {fmtChf(acc.debitInterestChf)}
                            </td>
                          </tr>
                        ))}
                        {statement.liabilities.map((liab) => (
                          <tr key={liab.id} className="bg-[#FF453A]/[0.05]">
                            <td className="px-3 py-2 font-medium text-[#FF6961]">{liab.name}</td>
                            <td className="px-2 py-2 text-[#A1A1AA]">{liab.currency}</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#FF6961]">
                              -{fmtChf(Math.abs(liab.balanceNative))}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#A1A1AA]">
                              {liab.fxRateToChf.toFixed(4)}
                            </td>
                            <td className="px-2 py-2 text-right font-medium tabular-nums text-[#FF6961]">
                              -{fmtChf(liab.taxValueChf)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#8E8E93]">0.00</td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#FF6961]">
                              {fmtChf(liab.interestChf)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* TAB: Mutations */}
              {activeTab === 'mutations' && (
                <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                  <table className="w-full min-w-[700px] text-left text-xs">
                    <thead className="border-b border-white/[0.08] bg-white/[0.04] text-[10px] uppercase tracking-wider text-[#8E8E93]">
                      <tr>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-2 py-2">Type</th>
                        <th className="px-2 py-2">Security</th>
                        <th className="px-2 py-2 text-right">Quantity</th>
                        <th className="px-2 py-2 text-right">Unit Price</th>
                        <th className="px-2 py-2 text-right">Amount</th>
                        <th className="px-2 py-2 text-right">Fees</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {mutationRows.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-[#8E8E93]">
                            No transactions recorded during {statement.taxYear}.
                          </td>
                        </tr>
                      ) : (
                        mutationRows.map(({ sec, mut }, i) => (
                          <tr key={`${sec.key}-${mut.tradeId || i}`} className="hover:bg-white/[0.02]">
                            <td className="px-3 py-2 tabular-nums text-[#A1A1AA]">{fmtDateCh(mut.date)}</td>
                            <td className="px-2 py-2">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  mut.type === 'BUY'
                                    ? 'bg-[#30D158]/15 text-[#30D158]'
                                    : mut.type === 'SELL'
                                    ? 'bg-[#FF453A]/15 text-[#FF6961]'
                                    : 'bg-[#64D2FF]/15 text-[#64D2FF]'
                                }`}
                              >
                                {mut.description}
                              </span>
                            </td>
                            <td className="px-2 py-2 font-medium text-[#F5F5F7]">
                              {sec.symbol} <span className="text-[10px] font-normal text-[#8E8E93]">{sec.isin}</span>
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#F5F5F7]">
                              {fmtQty(mut.quantity)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#A1A1AA]">
                              {fmtChf(mut.unitPrice)} {mut.currency}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#F5F5F7]">
                              {fmtChf(mut.grossAmountNative)} {mut.currency}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums text-[#8E8E93]">
                              {fmtChf(mut.feeNative)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* TAB: Circulaire 36 */}
              {activeTab === 'circular36' && (
                <div className="glass-subcard space-y-2.5 rounded-xl p-4 text-xs">
                  <div className="mb-1 flex items-center gap-2 text-[#F5F5F7]">
                    <Info className="h-4 w-4 text-[#64D2FF]" />
                    <span className="font-semibold">
                      ESTV Circular No. 36 — Private Investor Safe-Harbor Indicators
                    </span>
                  </div>
                  <p className="text-[11px] text-[#8E8E93]">
                    In Switzerland, private capital gains are generally tax-free. Meeting all criteria below helps establish private investor status (note: failing one criterion does not automatically mean professional trader classification, as tax authorities assess overall circumstances).
                  </p>
                  <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
                    {[
                      {
                        label: '1. Minimum holding period (>= 6 months)',
                        detail: c36.holdingPeriodSafe
                          ? 'No same-year buy & sell under 180 days detected.'
                          : `${c36.shortHoldCount} security(ies) bought and sold within < 180 days.`,
                        ok: c36.holdingPeriodSafe,
                      },
                      {
                        label: '2. Annual transaction volume (<= 5x opening portfolio)',
                        detail: `CHF ${fmtChf(c36.totalTurnoverChf)} vs. opening NAV CHF ${fmtChf(c36.startNavChf)} (${c36.turnoverMultiple.toFixed(2)}x).`,
                        ok: c36.turnoverSafe,
                      },
                      {
                        label: '3. Debt financing (debit interest <= gross yields)',
                        detail: `Debit interest CHF ${fmtChf(c36.totalDebitInterestChf)} vs. gross yields CHF ${fmtChf(sum.totalGrossRevenueChf)}.`,
                        ok: c36.noMarginFundingSafe,
                      },
                      {
                        label: '4. No speculative derivatives',
                        detail: c36.noDerivativesSafe
                          ? 'No options, futures, warrants, or CFDs detected.'
                          : 'Derivatives detected in your IBKR Flex XML.',
                        ok: c36.noDerivativesSafe,
                      },
                    ].map((row) => (
                      <div key={row.label} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div>
                          <div className="font-medium text-[#F5F5F7]">{row.label}</div>
                          <div className="text-[11px] text-[#8E8E93]">{row.detail}</div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                            row.ok
                              ? 'bg-[#30D158]/15 text-[#30D158]'
                              : 'bg-[#E5B84B]/15 text-[#E5B84B]'
                          }`}
                        >
                          {row.ok ? 'Safe' : 'Review'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Sticky Export Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-black/25 px-5 py-3">
          <p className="max-w-md text-[10.5px] leading-snug text-[#8E8E93]">
            Verify valuations/dividends on <span className="text-[#A1A1AA]">ictax.admin.ch</span>. Keep your official IBKR Annual Activity Statement attached if requested by the ACI (Canton de Vaud).
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleExport('ech0196-xml')}
              disabled={!statement || Boolean(exporting)}
              className="btn-pro-ghost px-3 py-1.5 text-xs disabled:opacity-45"
            >
              <FileCode2 className="h-3.5 w-3.5 text-[#A1A1AA]" />
              {exporting === 'ech0196-xml' ? 'Generating...' : 'eCH-0196 XML'}
            </button>
            <button
              type="button"
              onClick={() => void handleExport('csv')}
              disabled={!statement || Boolean(exporting)}
              className="btn-pro-ghost px-3 py-1.5 text-xs disabled:opacity-45"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[#A1A1AA]" />
              {exporting === 'csv' ? 'Generating...' : 'Swiss CSV (Excel)'}
            </button>
            <button
              type="button"
              onClick={() => void handleExport('pdf')}
              disabled={!statement || Boolean(exporting)}
              className="btn-pro-ghost px-3 py-1.5 text-xs disabled:opacity-45"
            >
              <FileText className="h-3.5 w-3.5 text-[#A1A1AA]" />
              {exporting === 'pdf' ? 'Generating...' : 'VaudTax Report PDF'}
            </button>
            <button
              type="button"
              onClick={() => void handleExport('ech0196-pdf')}
              disabled={!statement || Boolean(exporting)}
              className="btn-pro-primary px-3.5 py-1.5 text-xs disabled:opacity-45"
            >
              {exporting === 'ech0196-pdf' ? (
                <Download className="h-3.5 w-3.5 animate-pulse" />
              ) : (
                <QrCode className="h-3.5 w-3.5" />
              )}
              {exporting === 'ech0196-pdf' ? 'Generating PDF417...' : 'Export eCH-0196 PDF (VaudTax)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
