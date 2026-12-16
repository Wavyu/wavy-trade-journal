import type {
  BackupLimits,
  BenchmarkHistoryResponse,
  CsvBrokerHint,
  CsvImportCommitResponse,
  CsvImportPreviewResponse,
  FxRateResponse,
  IbkrConfigStatus,
  IbkrSyncResult,
  MarketRefreshResult,
  MarketSearchResult,
  MarketSnapshot,
  MonthlyNote,
  PortfolioSummary,
  Trade,
  TradeFormData,
} from '../types/trading';

export interface UiPreferences {
  blurPortfolio: boolean;
  blurPnl: boolean;
  themeMode: 'dark' | 'light' | 'system';
  backgroundMode: 'default' | 'custom';
  backgroundSoftBlur: boolean;
  backgroundImagePath: string | null;
  backgroundImageName: string | null;
  panelOpacity: number;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const { headers: customHeaders, ...restOptions } = options || {};
  const res = await fetch(url, {
    ...restOptions,
    headers: { 'Content-Type': 'application/json', ...(customHeaders || {}) },
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = `Request failed (${res.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed.error) msg = parsed.error;
    } catch {
      if (text) msg = text;
    }
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  getPortfolio: () => request<PortfolioSummary>('/api/portfolio'),
  updatePortfolioConfig: (data: {
    total_capital?: number;
    base_currency?: string;
    swing_target_pct?: number;
    etf_target_pct?: number;
    cash_target_pct?: number;
    base_max_pos_pct?: number;
    swing_risk_per_trade_pct?: number;
    target_simultaneous_stocks?: number;
    benchmark_ticker?: string;
    max_open_risk_pct?: number;
    onboarding_completed?: boolean;
  }) =>
    request<PortfolioSummary>('/api/portfolio/config', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  addEtf: (data: {
    ticker: string;
    name: string;
    currency?: string;
    fx_rate_to_base?: number;
    shares: number;
    avg_cost: number;
    value_usd: number;
    notes?: string;
  }) =>
    request<PortfolioSummary>('/api/portfolio/etfs', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateEtf: (
    id: number,
    data: Partial<{
      ticker: string;
      name: string;
      currency: string;
      fx_rate_to_base: number;
      shares: number;
      avg_cost: number;
      value_usd: number;
      notes: string;
    }>
  ) =>
    request<PortfolioSummary>(`/api/portfolio/etfs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteEtf: (id: number) =>
    request<PortfolioSummary>(`/api/portfolio/etfs/${id}`, { method: 'DELETE' }),

  getTrades: () => request<Trade[]>('/api/trades'),

  createTrade: (data: TradeFormData) =>
    request<Trade>('/api/trades', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateTrade: (id: number, data: Partial<Trade>) =>
    request<Trade>(`/api/trades/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteTrade: (id: number) =>
    request<{ deleted: boolean; id: number }>(`/api/trades/${id}`, { method: 'DELETE' }),

  partialExit: (
    id: number,
    data: { execution_date: string; price: number; pct_of_remaining: number; fees_usd?: number; fees_estimated?: boolean; notes?: string }
  ) =>
    request<Trade>(`/api/trades/${id}/partial-exit`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  emaBuyback: (
    id: number,
    data: { execution_date: string; price: number; amount_usd: number; ema_level: string; fees_usd?: number; fees_estimated?: boolean; notes?: string }
  ) =>
    request<Trade>(`/api/trades/${id}/buyback`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  closeTrade: (
    id: number,
    data: {
      exit_date: string;
      exit_price: number;
      exit_reason: string;
      sold_too_early: boolean;
      reversed_after_exit: boolean;
      lessons_learned: string;
      exit_chart_path?: string | null;
      exit_fees_usd?: number;
      fees_estimated?: boolean;
    }
  ) =>
    request<Trade>(`/api/trades/${id}/close`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  uploadImage: (dataUrl: string, filename = 'chart.png') =>
    request<{ path: string }>('/api/uploads', {
      method: 'POST',
      body: JSON.stringify({ dataUrl, filename }),
    }),

  getBackupLimits: () => request<BackupLimits>('/api/backup/limits'),

  checkBackupExport: () =>
    request<{ ok: boolean; totalBytes: number; maxBackupBytes: number; imageCount: number }>(
      '/api/backup/export?check=1'
    ),

  importBackup: (fileOrPayload: File | unknown) => {
    if (fileOrPayload instanceof File) {
      const lower = fileOrPayload.name.toLowerCase();
      const isNdjson = lower.endsWith('.ndjson') || lower.endsWith('.jsonl');
      return request<{ imported: boolean; trades: number; images?: number }>('/api/backup/import', {
        method: 'POST',
        headers: { 'Content-Type': isNdjson ? 'application/x-ndjson' : 'application/json' },
        body: fileOrPayload,
      });
    }
    return request<{ imported: boolean; trades: number; images?: number }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(fileOrPayload),
    });
  },

  loadDemo: () => request<{ loaded: boolean }>('/api/backup/load-demo', { method: 'POST' }),

  clearDemo: () => request<{ cleared: boolean; deletedTrades: number }>('/api/backup/clear-demo', { method: 'POST' }),

  reseed: () => request<{ reseeded: boolean }>('/api/backup/reseed', { method: 'POST' }),

  getIbkrConfig: () => request<IbkrConfigStatus>('/api/ibkr/config'),

  saveIbkrConfig: (data: {
    token?: string;
    queryId: string;
    etfTickers: string[];
    syncCapital: boolean;
    importClosedTrades: boolean;
  }) =>
    request<IbkrConfigStatus>('/api/ibkr/config', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteIbkrConfig: () => request<IbkrConfigStatus>('/api/ibkr/config', { method: 'DELETE' }),

  syncIbkr: (data?: {
    token?: string;
    queryId?: string;
    etfTickers?: string[];
    syncCapital?: boolean;
    importClosedTrades?: boolean;
    dryRun?: boolean;
  }) =>
    request<IbkrSyncResult>('/api/ibkr/sync', {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),

  importIbkrXml: (data: {
    xml: string;
    etfTickers?: string[];
    syncCapital?: boolean;
    importClosedTrades?: boolean;
    dryRun?: boolean;
  }) =>
    request<IbkrSyncResult>('/api/ibkr/import-xml', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getBenchmarkHistory: (params?: { ticker?: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.ticker) qs.set('ticker', params.ticker);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<BenchmarkHistoryResponse>(`/api/market/benchmark${suffix}`);
  },

  getFxRate: (from: string, to?: string) =>
    request<FxRateResponse>(
      `/api/market/fx?from=${encodeURIComponent(from)}${to ? `&to=${encodeURIComponent(to)}` : ''}`
    ),

  searchTickers: (q: string) =>
    request<{ results: MarketSearchResult[] }>(`/api/market/search?q=${encodeURIComponent(q)}`),

  lookupTicker: (ticker: string) =>
    request<MarketSnapshot>(`/api/market/lookup?ticker=${encodeURIComponent(ticker)}`),

  refreshActivePrices: () =>
    request<MarketRefreshResult>('/api/market/refresh-active', {
      method: 'POST',
    }),

  getMonthlyNotes: () => request<MonthlyNote[]>('/api/monthly-notes'),

  saveMonthlyNote: (monthKey: string, content: string) =>
    request<MonthlyNote>(`/api/monthly-notes/${encodeURIComponent(monthKey)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),

  getPreferences: () => request<UiPreferences>('/api/preferences'),

  updatePreferences: (
    data: Partial<
      Pick<
        UiPreferences,
        'blurPortfolio' | 'blurPnl' | 'themeMode' | 'backgroundMode' | 'backgroundSoftBlur' | 'panelOpacity'
      >
    >
  ) =>
    request<UiPreferences>('/api/preferences', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  uploadBackgroundImage: (file: File) =>
    request<UiPreferences>('/api/preferences/background', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name || 'background'),
      },
      body: file,
    }),

  deleteBackgroundImage: () =>
    request<UiPreferences>('/api/preferences/background', { method: 'DELETE' }),

  previewCsvImport: (data: {
    csvText: string;
    brokerHint?: CsvBrokerHint;
    columnMap?: Record<string, string>;
    resolveOnline?: boolean;
  }) =>
    request<CsvImportPreviewResponse>('/api/import/csv/preview', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  commitCsvImport: (trades: CsvImportPreviewResponse['trades']) =>
    request<CsvImportCommitResponse>('/api/import/csv/commit', {
      method: 'POST',
      body: JSON.stringify({ trades }),
    }),
};
