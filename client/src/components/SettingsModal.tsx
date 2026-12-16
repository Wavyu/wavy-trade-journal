import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  FileSpreadsheet,
  FileUp,
  Image as ImageIcon,
  Lock,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  DEFAULT_PANEL_OPACITY,
  MAX_PANEL_OPACITY,
  MIN_PANEL_OPACITY,
  useAppearance,
  type ThemeMode,
} from '../lib/appearance';
import { getLocalTodayIso } from '../lib/calendar';
import { getBlurClass, usePrivacy } from '../lib/privacy';
import { formatDateEu, formatDateTimeEu, formatMoney } from '../lib/strategy';
import type { DesktopUpdateState } from '../types/desktop';
import type {
  BackupLimits,
  IbkrConfigStatus,
  IbkrSyncResult,
  PortfolioSummary,
} from '../types/trading';

type SettingsTab = 'appearance' | 'ibkr' | 'data';

interface SettingsModalProps {
  portfolio: PortfolioSummary | null;
  updateState?: DesktopUpdateState | null;
  appVersion?: string | null;
  initialTab?: SettingsTab;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onOpenCsvImport?: () => void;
}

export function SettingsModal({
  portfolio,
  updateState,
  appVersion,
  initialTab = 'appearance',
  onClose,
  onUpdated,
  onOpenCsvImport,
}: SettingsModalProps) {
  const currentBaseCurrency = portfolio?.config.base_currency || 'USD';
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [ibkrBusy, setIbkrBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const xmlFileRef = useRef<HTMLInputElement>(null);
  const bgFileRef = useRef<HTMLInputElement>(null);

  const { blurPortfolio } = usePrivacy();
  const {
    themeMode,
    resolvedTheme,
    systemTheme,
    mode: bgMode,
    softBlur: bgSoftBlur,
    imageUrl: bgImageUrl,
    imageName: bgImageName,
    panelOpacity,
    setThemeMode,
    setMode: setBgMode,
    toggleSoftBlur: toggleBgSoftBlur,
    setPanelOpacity,
    setCustomImage: setBgCustomImage,
    removeCustomImage: removeBgCustomImage,
  } = useAppearance();

  // IBKR Flex (Read-Only) State
  const [ibkrStatus, setIbkrStatus] = useState<IbkrConfigStatus | null>(null);
  const [flexToken, setFlexToken] = useState('');
  const [queryId, setQueryId] = useState('');
  const [etfTickersText, setEtfTickersText] = useState(
    (portfolio?.etfs || []).map((e) => e.ticker).join(', ')
  );
  const [syncCapital, setSyncCapital] = useState(true);
  const [importClosedTrades, setImportClosedTrades] = useState(true);
  const [showIbkrGuide, setShowIbkrGuide] = useState(false);
  const [ibkrPreview, setIbkrPreview] = useState<IbkrSyncResult | null>(null);
  const [pendingXml, setPendingXml] = useState<string | null>(null);
  const [backupLimits, setBackupLimits] = useState<BackupLimits | null>(null);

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
    void loadIbkrStatus();
    api.getBackupLimits().then(setBackupLimits).catch(() => {});
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !ibkrBusy) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, busy, ibkrBusy]);

  const parseEtfTickers = () =>
    etfTickersText
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

  const handleBackgroundFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMessage(null);
    try {
      await setBgCustomImage(file);
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load background image',
      });
    } finally {
      e.target.value = '';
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
    setIbkrBusy(true);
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
      setIbkrBusy(false);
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
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to disconnect IBKR' });
    } finally {
      setBusy(false);
    }
  };

  const handleExportBackup = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api.checkBackupExport();
      const link = document.createElement('a');
      link.href = '/api/backup/export';
      link.download = `wavy-trade-journal-backup-${getLocalTodayIso()}.wtj.ndjson`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to export backup' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      if (backupLimits) {
        const lower = file.name.toLowerCase();
        const isNdjson = lower.endsWith('.ndjson') || lower.endsWith('.jsonl');
        const maxAllowed = isNdjson
          ? backupLimits.maxBackupBytes
          : backupLimits.maxLegacyJsonBytes;
        if (file.size > maxAllowed) {
          throw new Error(
            `Backup file (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the ${(maxAllowed / (1024 * 1024)).toFixed(0)} MB supported limit.`
          );
        }
      }
      const res = await api.importBackup(file);
      await onUpdated();
      const chartNote = typeof res.images === 'number' ? `, ${res.images} charts` : '';
      setMessage({ type: 'ok', text: `Restored backup (${res.trades} trades${chartNote}).` });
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
        text:
          res.deletedTrades > 0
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
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Update check failed' });
    } finally {
      setBusy(false);
    }
  };

  const themeOptions: Array<{
    id: ThemeMode;
    label: string;
    sub: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'dark',
      label: 'Dark Mode',
      sub: 'Liquid Obsidian',
      icon: <Moon className="h-3.5 w-3.5" />,
    },
    {
      id: 'light',
      label: 'Light Mode',
      sub: 'Liquid Frost',
      icon: <Sun className="h-3.5 w-3.5" />,
    },
    {
      id: 'system',
      label: 'Auto (System)',
      sub: `Windows: ${systemTheme === 'light' ? 'Light' : 'Dark'}`,
      icon: <Monitor className="h-3.5 w-3.5" />,
    },
  ];

  const isLightPreview = resolvedTheme === 'light';

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
      onClick={() => !busy && !ibkrBusy && onClose()}
    >
      <div
        className="glass-modal flex h-[min(680px,86vh)] w-full max-w-3xl flex-col overflow-hidden rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Fixed Header + Segmented Tabs */}
        <div className="glass-modal-header shrink-0 border-b border-white/[0.08] px-6 py-4 backdrop-blur-xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold tracking-tight text-[#F5F5F7]">Settings</h2>
              <p className="text-xs text-[#8E8E93]">
                Appearance, theme, IBKR Flex sync &amp; local backups
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#8E8E93] transition-colors hover:bg-white/10 hover:text-[#F5F5F7]"
              aria-label="Close settings"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mt-3.5 inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => {
                setActiveTab('appearance');
                setMessage(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                activeTab === 'appearance'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              <Palette className="h-3.5 w-3.5" />
              <span>Appearance</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('ibkr');
                setMessage(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                activeTab === 'ibkr'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>IBKR Sync</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('data');
                setMessage(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                activeTab === 'data'
                  ? 'bg-white/[0.12] text-[#F5F5F7] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]'
                  : 'text-[#8E8E93] hover:text-[#F5F5F7]'
              }`}
            >
              <Database className="h-3.5 w-3.5" />
              <span>Backups &amp; Data</span>
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6 [scrollbar-gutter:stable]">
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

          {/* TAB 1: APPEARANCE */}
          {activeTab === 'appearance' && (
            <>
              {/* Theme Selector */}
              <div className="glass-subcard space-y-3 rounded-lg p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Theme
                  </h3>
                  <span className="text-[11px] text-[#636366]">
                    Active: {resolvedTheme === 'light' ? 'Light' : 'Dark'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {themeOptions.map((opt) => {
                    const selected = themeMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setThemeMode(opt.id)}
                        className={`flex items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                          selected
                            ? 'border-white/25 bg-white/[0.08]'
                            : 'border-white/[0.08] bg-black/30 hover:border-white/15 hover:bg-white/[0.04]'
                        }`}
                      >
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                            selected
                              ? 'border-white/20 bg-white/[0.12] text-[#F5F5F7]'
                              : 'border-white/[0.08] bg-white/[0.04] text-[#A1A1AA]'
                          }`}
                        >
                          {opt.icon}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[#F5F5F7]">{opt.label}</div>
                          <div className="truncate text-[11px] text-[#8E8E93]">{opt.sub}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Background & Panel Opacity */}
              <div className="glass-subcard space-y-3 rounded-lg p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Background &amp; Glass Panels
                  </h3>
                  <span className="text-[11px] text-[#636366]">Saved locally across restarts</span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setBgMode('default')}
                    className={`flex items-center gap-3 rounded-lg border p-2.5 text-left transition-colors ${
                      bgMode === 'default'
                        ? 'border-white/25 bg-white/[0.08]'
                        : 'border-white/[0.08] bg-black/30 hover:border-white/15 hover:bg-white/[0.04]'
                    }`}
                  >
                    <div
                      className="h-10 w-14 shrink-0 rounded-md border border-white/10"
                      style={{
                        backgroundColor: isLightPreview ? '#EEF1F6' : '#0A0A0C',
                        backgroundImage: isLightPreview
                          ? 'radial-gradient(ellipse 75% 60% at 50% 0%, rgba(255, 255, 255, 0.95) 0%, transparent 75%)'
                          : 'radial-gradient(ellipse 75% 60% at 50% 0%, rgba(255, 255, 255, 0.14) 0%, transparent 75%)',
                      }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#F5F5F7]">
                        {isLightPreview ? 'Default Frost' : 'Default Obsidian'}
                      </div>
                      <div className="text-[11px] text-[#8E8E93]">
                        {isLightPreview ? 'Clean light liquid glass' : 'Subtle dark liquid glass'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (bgImageUrl) {
                        setBgMode('custom');
                      } else {
                        bgFileRef.current?.click();
                      }
                    }}
                    className={`flex items-center gap-3 rounded-lg border p-2.5 text-left transition-colors ${
                      bgMode === 'custom'
                        ? 'border-white/25 bg-white/[0.08]'
                        : 'border-white/[0.08] bg-black/30 hover:border-white/15 hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="relative flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-white/10 bg-white/[0.04]">
                      {bgImageUrl ? (
                        <img
                          src={bgImageUrl}
                          alt=""
                          className={`h-full w-full object-cover ${bgSoftBlur ? 'scale-105 blur-[1.5px]' : ''}`}
                        />
                      ) : (
                        <ImageIcon className="h-4 w-4 text-[#8E8E93]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-[#F5F5F7]">Custom Image</div>
                      <div className="truncate text-[11px] text-[#8E8E93]">
                        {bgImageName || 'Choose a local photo'}
                      </div>
                    </div>
                  </button>
                </div>

                <input
                  ref={bgFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/avif"
                  className="hidden"
                  onChange={handleBackgroundFileChange}
                />

                {bgMode === 'custom' && (
                  <div className="space-y-3 rounded-lg border border-white/[0.08] bg-black/30 p-3">
                    {bgImageUrl ? (
                      <div className="relative h-28 w-full overflow-hidden rounded-lg border border-white/[0.1] bg-[#0A0A0C]">
                        <img
                          src={bgImageUrl}
                          alt="Background preview"
                          className={`h-full w-full object-cover transition-[filter,transform] duration-300 ease-out ${
                            bgSoftBlur ? 'scale-[1.03] blur-[3.5px]' : 'scale-100 blur-0'
                          }`}
                        />
                        <div
                          className="absolute inset-0 transition-opacity duration-300"
                          style={{
                            background: isLightPreview
                              ? bgSoftBlur
                                ? 'linear-gradient(180deg, rgba(244, 246, 250, 0.56) 0%, rgba(238, 241, 246, 0.44) 50%, rgba(244, 246, 250, 0.62) 100%)'
                                : 'linear-gradient(180deg, rgba(244, 246, 250, 0.30) 0%, rgba(238, 241, 246, 0.22) 50%, rgba(244, 246, 250, 0.36) 100%)'
                              : bgSoftBlur
                              ? 'linear-gradient(180deg, rgba(10, 10, 12, 0.56) 0%, rgba(16, 16, 20, 0.46) 50%, rgba(10, 10, 12, 0.64) 100%)'
                              : 'linear-gradient(180deg, rgba(10, 10, 12, 0.34) 0%, rgba(10, 10, 12, 0.28) 50%, rgba(10, 10, 12, 0.42) 100%)',
                          }}
                        />
                        <div className="absolute inset-0 flex items-center justify-center p-3">
                          <div className="glass-panel flex items-center gap-4 rounded-lg px-3.5 py-2 text-[11px]">
                            <div>
                              <div className="text-[9px] text-[#8E8E93]">Preview Glass Card</div>
                              <div className="font-semibold text-[#F5F5F7] tabular-nums">
                                <span className={getBlurClass(blurPortfolio, 'sm')}>
                                  {formatMoney(portfolio?.metrics.totalCapital ?? 0, currentBaseCurrency)}
                                </span>
                              </div>
                            </div>
                            <span className="h-5 w-px bg-white/10" />
                            <div className="text-[10px] text-[#A1A1AA]">
                              {bgSoftBlur ? 'Soft glass blur on' : 'Original sharpness'}
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-white/15 bg-black/25 text-xs text-[#8E8E93]">
                        No background image selected yet.
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={bgSoftBlur}
                        onClick={toggleBgSoftBlur}
                        className="flex items-center gap-2.5 text-left"
                      >
                        <span
                          aria-hidden="true"
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                            bgSoftBlur ? 'bg-[#30D158]' : 'bg-white/[0.14]'
                          }`}
                        >
                          <span
                            className={`h-3 w-3 rounded-full bg-white shadow transition-transform ${
                              bgSoftBlur ? 'translate-x-3' : 'translate-x-0'
                            }`}
                          />
                        </span>
                        <div>
                          <div className="text-xs font-medium text-[#F5F5F7]">Soft Glass Blur</div>
                          <div className="text-[11px] text-[#8E8E93]">
                            Gently frosts the image with a matching glass veil
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => bgFileRef.current?.click()}
                          className="btn-pro-ghost px-2.5 py-1.5 text-xs"
                        >
                          <ImageIcon className="h-3.5 w-3.5 text-[#A1A1AA]" />
                          {bgImageUrl ? 'Replace Image' : 'Choose Image'}
                        </button>
                        {bgImageUrl && (
                          <button
                            type="button"
                            onClick={() => void removeBgCustomImage()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF453A]/30 bg-[#FF453A]/10 px-2.5 py-1.5 text-xs font-medium text-[#FF6961] transition-colors hover:bg-[#FF453A]/20"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Remove
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-white/[0.08] bg-black/30 p-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-medium text-[#F5F5F7]">Panel Opacity</span>
                      <span className="ml-2 text-[11px] text-[#8E8E93]">
                        {panelOpacity === DEFAULT_PANEL_OPACITY
                          ? 'Default glass'
                          : panelOpacity <= 35
                          ? 'Ultra translucent'
                          : panelOpacity < DEFAULT_PANEL_OPACITY
                          ? 'More translucent'
                          : panelOpacity >= 96
                          ? isLightPreview
                            ? 'Solid frost'
                            : 'Solid obsidian'
                          : 'More opaque'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="text-[11px] font-medium text-[#D4D4D8]">{panelOpacity}%</span>
                      {panelOpacity !== DEFAULT_PANEL_OPACITY && (
                        <button
                          type="button"
                          onClick={() => setPanelOpacity(DEFAULT_PANEL_OPACITY)}
                          className="text-[11px] text-[#8E8E93] hover:text-[#F5F5F7] hover:underline"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="range"
                    min={MIN_PANEL_OPACITY}
                    max={MAX_PANEL_OPACITY}
                    step={1}
                    value={panelOpacity}
                    onChange={(e) => setPanelOpacity(Number(e.target.value))}
                    aria-label="Panel opacity"
                    className="w-full accent-white"
                  />
                  <div className="mt-0.5 flex justify-between text-[10px] tabular-nums text-[#636366]">
                    <span>{MIN_PANEL_OPACITY}% (Translucent)</span>
                    <button
                      type="button"
                      onClick={() => setPanelOpacity(DEFAULT_PANEL_OPACITY)}
                      className="text-[#8E8E93] hover:text-[#F5F5F7] hover:underline"
                    >
                      {DEFAULT_PANEL_OPACITY}% (Default)
                    </button>
                    <span>{MAX_PANEL_OPACITY}% (Opaque)</span>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* TAB 2: IBKR SYNC */}
          {activeTab === 'ibkr' && (
            <div className="glass-subcard space-y-3 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#30D158]" />
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    IBKR Flex Sync (Read-Only)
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
                  <label className="mb-1 block text-[11px] text-[#8E8E93]">
                    Core ETF Tickers ({portfolio?.config.etf_target_pct ?? 30}% Bucket)
                  </label>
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
                  disabled={busy || ibkrBusy || ((!flexToken.trim() || !queryId.trim()) && !ibkrStatus?.configured)}
                  className="btn-pro-primary px-3.5 py-1.5 text-xs"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${ibkrBusy ? 'animate-spin' : ''}`} /> Preview Live Sync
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
                      Base: <strong className="text-[#F5F5F7]">{ibkrPreview.baseCurrency || currentBaseCurrency}</strong> · NAV:{' '}
                      <strong className="text-[#F5F5F7]">
                        {formatMoney(ibkrPreview.navUsd, ibkrPreview.baseCurrency || currentBaseCurrency)}
                      </strong>{' '}
                      · Cash:{' '}
                      <strong className="text-[#F5F5F7]">
                        {formatMoney(ibkrPreview.cashUsd, ibkrPreview.baseCurrency || currentBaseCurrency)}
                      </strong>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 tabular-nums">
                    <div className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2">
                      <div className="text-[10px] text-[#8E8E93]">Total Capital</div>
                      <div className="font-semibold text-[#F5F5F7]">
                        {ibkrPreview.capitalUpdate.willUpdate
                          ? `${formatMoney(ibkrPreview.capitalUpdate.from, currentBaseCurrency)} → ${formatMoney(ibkrPreview.capitalUpdate.to, ibkrPreview.baseCurrency || currentBaseCurrency)}`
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
          )}

          {/* TAB 3: BACKUPS & DATA */}
          {activeTab === 'data' && (
            <>
              <div className="glass-subcard space-y-3 rounded-lg p-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Local SQLite Portability &amp; Backups
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportBackup}
                    disabled={busy}
                    className="btn-pro-ghost px-3 py-1.5 text-xs"
                  >
                    <Download className="h-3.5 w-3.5 text-[#A1A1AA]" /> Export Full Backup (incl. Charts)
                  </button>
                  <a
                    href="/api/backup/export-csv"
                    className="btn-pro-ghost px-3 py-1.5 text-xs"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-[#A1A1AA]" /> Export Trades CSV
                  </a>
                  {onOpenCsvImport && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenCsvImport();
                      }}
                      disabled={busy}
                      className="btn-pro-ghost px-3 py-1.5 text-xs"
                    >
                      <Upload className="h-3.5 w-3.5 text-[#30D158]" /> Import Broker CSV (IBKR / Trade Republic / Any)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={busy}
                    className="btn-pro-ghost px-3 py-1.5 text-xs"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#A1A1AA]" /> Import Backup (.ndjson / .json)
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".ndjson,.jsonl,.json,application/x-ndjson,application/json"
                    className="hidden"
                    onChange={handleImportBackup}
                  />
                </div>

                {backupLimits && (
                  <p className="text-[11px] text-[#8E8E93]">
                    Streams <span className="font-mono text-[#A1A1AA]">.wtj.ndjson</span> backups up to{' '}
                    {Math.round(backupLimits.maxBackupBytes / (1024 * 1024))} MB (legacy{' '}
                    <span className="font-mono text-[#A1A1AA]">.json</span> up to{' '}
                    {Math.round(backupLimits.maxLegacyJsonBytes / (1024 * 1024))} MB); max{' '}
                    {Math.round(backupLimits.maxImageBytes / (1024 * 1024))} MB per chart image.
                  </p>
                )}
              </div>

              <div className="glass-subcard space-y-3 rounded-lg p-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Sample Demo Trades
                </h3>
                <p className="text-xs text-[#8E8E93]">
                  Load demonstrative sample trades to explore analytics and calendar views without touching your real trades.
                </p>
                <div className="flex flex-wrap items-center gap-2">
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
                      disabled={
                        busy ||
                        updateState?.status === 'checking' ||
                        updateState?.status === 'downloading'
                      }
                      className="btn-pro-ghost px-3 py-1.5 text-xs"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Check for Updates
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
