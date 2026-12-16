export const IBKR_FEE_PLAN_STORAGE_KEY = 'wtj_ibkr_fee_plan_v1';
export const DEFAULT_IBKR_FEE_PLAN = 'tiered';

const EU_SUFFIXES = ['.DE', '.PA', '.AS', '.MI', '.BR', '.MC', '.VI', '.HE', '.LI', '.IR'];

function detectIbkrMarket(currency, ticker) {
  const cur = String(currency || 'USD').trim().toUpperCase();
  const sym = String(ticker || '').trim().toUpperCase();

  if (cur === 'CHF' || sym.endsWith('.SW') || sym.endsWith('.VX')) return 'CH';
  if (cur === 'EUR' || EU_SUFFIXES.some((sfx) => sym.endsWith(sfx))) return 'EU';
  if (cur === 'GBP' || sym.endsWith('.L')) return 'UK';
  if (cur === 'USD') return 'US';
  return 'OTHER';
}

export function normalizeIbkrFeePlan(plan) {
  return String(plan || '').trim().toLowerCase() === 'fixed' ? 'fixed' : 'tiered';
}

export function estimateIbkrCommission({
  shares,
  tradeValue,
  currency = 'USD',
  ticker = '',
  plan = DEFAULT_IBKR_FEE_PLAN,
}) {
  const cleanCurrency = String(currency || 'USD').trim().toUpperCase() || 'USD';
  const cleanPlan = normalizeIbkrFeePlan(plan);
  const market = detectIbkrMarket(cleanCurrency, ticker);
  const val = Number(tradeValue);
  const sh = Number(shares);

  if (!Number.isFinite(val) || val <= 0) {
    return {
      fee: 0,
      roundTripFee: 0,
      currency: cleanCurrency,
      plan: cleanPlan,
      market,
      ruleLabel: '',
    };
  }

  let raw = 0;
  let ruleLabel = '';

  if (market === 'US') {
    if (cleanPlan === 'fixed') {
      const shareFee = Number.isFinite(sh) && sh > 0 ? sh * 0.005 : 0;
      raw = Math.min(val * 0.01, Math.max(1.0, shareFee));
      ruleLabel = 'IBKR Fixed US ($0.005/sh, min $1.00, max 1%)';
    } else {
      const shareFee = Number.isFinite(sh) && sh > 0 ? sh * 0.0035 : 0;
      raw = Math.min(val * 0.01, Math.max(0.35, shareFee));
      ruleLabel = 'IBKR Tiered US ($0.0035/sh, min $0.35, max 1%)';
    }
  } else if (market === 'CH') {
    if (cleanPlan === 'fixed') {
      raw = Math.max(5.0, val * 0.0005);
      ruleLabel = 'IBKR Fixed SIX (0.05%, min CHF 5.00)';
    } else {
      raw = Math.min(49.0, Math.max(1.5, val * 0.0005));
      ruleLabel = 'IBKR Tiered SIX (0.05%, min CHF 1.50, max CHF 49)';
    }
  } else if (market === 'EU') {
    if (cleanPlan === 'fixed') {
      raw = Math.max(3.0, val * 0.0005);
      ruleLabel = 'IBKR Fixed EU (0.05%, min €3.00)';
    } else {
      raw = Math.min(29.0, Math.max(1.25, val * 0.0005));
      ruleLabel = 'IBKR Tiered EU (0.05%, min €1.25, max €29)';
    }
  } else if (market === 'UK') {
    if (cleanPlan === 'fixed') {
      raw = Math.max(3.0, val * 0.0005);
      ruleLabel = 'IBKR Fixed UK (0.05%, min £3.00)';
    } else {
      raw = Math.min(29.0, Math.max(1.0, val * 0.0005));
      ruleLabel = 'IBKR Tiered UK (0.05%, min £1.00, max £29)';
    }
  } else {
    if (cleanPlan === 'fixed') {
      raw = Math.max(2.0, val * 0.0008);
      ruleLabel = `IBKR Fixed ${cleanCurrency} (0.08%, min 2.00)`;
    } else {
      raw = Math.max(1.0, val * 0.0005);
      ruleLabel = `IBKR Tiered ${cleanCurrency} (0.05%, min 1.00)`;
    }
  }

  const fee = Number(raw.toFixed(2));
  const roundTripFee = Number((fee * 2).toFixed(2));

  return {
    fee,
    roundTripFee,
    currency: cleanCurrency,
    plan: cleanPlan,
    market,
    ruleLabel,
  };
}
