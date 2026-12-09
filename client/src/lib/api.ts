import type {
  IbkrConfigStatus,
  IbkrSyncResult,
  MarketRefreshResult,
  MarketSnapshot,
  MonthlyNote,
  PortfolioSummary,
  Trade,
  TradeFormData,
} from '../types/trading';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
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
    swing_target_pct?: number;
    etf_target_pct?: number;
    cash_target_pct?: number;
    base_max_pos_pct?: number;
    onboarding_completed?: boolean;
  }) =>
    request<PortfolioSummary>('/api/portfolio/config', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  addEtf: (data: { ticker: string; name: string; shares: number; avg_cost: number; value_usd: number; notes?: string }) =>
    request<PortfolioSummary>('/api/portfolio/etfs', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateEtf: (
    id: number,
    data: Partial<{ ticker: string; name: string; shares: number; avg_cost: number; value_usd: number; notes: string }>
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
    data: { execution_date: string; price: number; pct_of_remaining: number; notes?: string }
  ) =>
    request<Trade>(`/api/trades/${id}/partial-exit`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  emaBuyback: (
    id: number,
    data: { execution_date: string; price: number; amount_usd: number; ema_level: string; notes?: string }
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

  importBackup: (payload: unknown) =>
    request<{ imported: boolean; trades: number }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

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
};
