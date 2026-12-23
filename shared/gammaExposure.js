export const DEFAULT_RISK_FREE_RATE = 0.0425;
export const DEFAULT_GEX_EXPIRATION_COUNT = 4;
export const DEFAULT_MAX_DISPLAY_STRIKES = 65;

const SQRT_2PI = Math.sqrt(2 * Math.PI);
const MIN_T_YEARS = 1 / 365;
const MIN_VALID_IV = 0.05;
const MAX_VALID_IV = 5.0;
const FALLBACK_IV = 0.35;
const CONTRACT_MULTIPLIER = 100;

export function normalPdf(x) {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

export function normalCdf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.2316419 * ax);
  const poly =
    t *
    (0.319381530 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const approx = 1 - normalPdf(ax) * poly;
  return sign === 1 ? approx : 1 - approx;
}

export function calcBlackScholesPrice(type, spot, strike, timeYears, rate, divYield, sigma) {
  if (
    !Number.isFinite(spot) ||
    !Number.isFinite(strike) ||
    !Number.isFinite(timeYears) ||
    !Number.isFinite(sigma) ||
    spot <= 0 ||
    strike <= 0 ||
    timeYears <= 0 ||
    sigma <= 0
  ) {
    return 0;
  }

  const sqrtT = Math.sqrt(timeYears);
  const d1 =
    (Math.log(spot / strike) + (rate - divYield + 0.5 * sigma * sigma) * timeYears) /
    (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const discQ = Math.exp(-divYield * timeYears);
  const discR = Math.exp(-rate * timeYears);

  if (type === 'call') {
    return Math.max(0, spot * discQ * normalCdf(d1) - strike * discR * normalCdf(d2));
  }
  return Math.max(0, strike * discR * normalCdf(-d2) - spot * discQ * normalCdf(-d1));
}

export function calcOptionGamma(spot, strike, timeYears, rate = DEFAULT_RISK_FREE_RATE, divYield = 0, sigma = 0.3) {
  if (
    !Number.isFinite(spot) ||
    !Number.isFinite(strike) ||
    !Number.isFinite(timeYears) ||
    !Number.isFinite(sigma) ||
    spot <= 0 ||
    strike <= 0 ||
    timeYears <= 0 ||
    sigma <= 0
  ) {
    return 0;
  }

  const sqrtT = Math.sqrt(timeYears);
  const denom = spot * sigma * sqrtT;
  if (!Number.isFinite(denom) || denom <= 0) return 0;

  const d1 =
    (Math.log(spot / strike) + (rate - divYield + 0.5 * sigma * sigma) * timeYears) /
    (sigma * sqrtT);

  const gamma = (Math.exp(-divYield * timeYears) * normalPdf(d1)) / denom;
  return Number.isFinite(gamma) && gamma > 0 ? gamma : 0;
}

export function solveImpliedVolatility(
  type,
  marketPrice,
  spot,
  strike,
  timeYears,
  rate = DEFAULT_RISK_FREE_RATE,
  divYield = 0
) {
  if (
    !Number.isFinite(marketPrice) ||
    marketPrice <= 0 ||
    !Number.isFinite(spot) ||
    spot <= 0 ||
    !Number.isFinite(strike) ||
    strike <= 0 ||
    !Number.isFinite(timeYears) ||
    timeYears <= 0
  ) {
    return null;
  }

  const discQ = Math.exp(-divYield * timeYears);
  const discR = Math.exp(-rate * timeYears);
  const intrinsic =
    type === 'call'
      ? Math.max(0, spot * discQ - strike * discR)
      : Math.max(0, strike * discR - spot * discQ);

  if (marketPrice <= intrinsic + 1e-4) {
    return null;
  }

  let lo = 0.02;
  let hi = MAX_VALID_IV;
  const priceLo = calcBlackScholesPrice(type, spot, strike, timeYears, rate, divYield, lo);
  const priceHi = calcBlackScholesPrice(type, spot, strike, timeYears, rate, divYield, hi);

  if (marketPrice < priceLo || marketPrice > priceHi) {
    return null;
  }

  for (let i = 0; i < 36; i += 1) {
    const mid = 0.5 * (lo + hi);
    const priceMid = calcBlackScholesPrice(type, spot, strike, timeYears, rate, divYield, mid);
    if (priceMid > marketPrice) {
      hi = mid;
    } else {
      lo = mid;
    }
  }

  const solved = 0.5 * (lo + hi);
  return solved >= 0.02 && solved <= MAX_VALID_IV ? solved : null;
}

export function calcTimeToExpiryYears(expirationEpochSec, nowMs = Date.now()) {
  const epoch = Number(expirationEpochSec);
  if (!Number.isFinite(epoch) || epoch <= 0) return MIN_T_YEARS;
  // Yahoo expiration epochs are UTC midnight of the expiry date; US equity options expire ~20:30 UTC (16:00 ET).
  const expiryCloseMs = epoch * 1000 + 20.5 * 3600 * 1000;
  const msRemaining = expiryCloseMs - nowMs;
  const years = msRemaining / (365 * 24 * 3600 * 1000);
  return Math.max(MIN_T_YEARS, years);
}

export function formatExpirationIso(expirationEpochSec) {
  const epoch = Number(expirationEpochSec);
  if (!Number.isFinite(epoch) || epoch <= 0) return '';
  return new Date(epoch * 1000).toISOString().slice(0, 10);
}

export function selectDefaultExpirations(expirationDates, nowMs = Date.now(), maxCount = DEFAULT_GEX_EXPIRATION_COUNT) {
  if (!Array.isArray(expirationDates) || expirationDates.length === 0) return [];
  const cutoffMs = nowMs - 2 * 3600 * 1000;
  const upcoming = Array.from(
    new Set(
      expirationDates
        .map((v) => Number(v))
        .filter((epoch) => Number.isFinite(epoch) && epoch > 0 && epoch * 1000 + 22 * 3600 * 1000 >= cutoffMs)
    )
  ).sort((a, b) => a - b);

  return upcoming.slice(0, Math.max(1, maxCount));
}

function median(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function sanitizeExpirationContracts(
  calls,
  puts,
  spotPrice,
  timeYears,
  rate = DEFAULT_RISK_FREE_RATE,
  divYield = 0
) {
  const prepared = [];
  let repairedCount = 0;

  const ingest = (list, type) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const strike = Number(raw?.strike);
      const oi = Number(raw?.openInterest ?? 0);
      const volume = Number(raw?.volume ?? 0);
      const cleanOi = Number.isFinite(oi) && oi > 0 ? oi : 0;
      const cleanVol = Number.isFinite(volume) && volume > 0 ? volume : 0;
      if (!Number.isFinite(strike) || strike <= 0) continue;
      if (cleanOi <= 0 && cleanVol <= 0) continue;

      const rawIv = Number(raw?.impliedVolatility);
      let iv = null;
      if (Number.isFinite(rawIv) && rawIv >= MIN_VALID_IV && rawIv <= MAX_VALID_IV) {
        iv = rawIv;
      } else {
        const bid = Number(raw?.bid ?? 0);
        const ask = Number(raw?.ask ?? 0);
        const last = Number(raw?.lastPrice ?? 0);
        const marketPrice =
          Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0
            ? (bid + ask) / 2
            : Number.isFinite(last) && last > 0
            ? last
            : 0;
        const solved = solveImpliedVolatility(type, marketPrice, spotPrice, strike, timeYears, rate, divYield);
        if (solved !== null) {
          iv = solved;
          repairedCount += 1;
        }
      }

      prepared.push({
        type,
        strike: Number(strike.toFixed(4)),
        oi: cleanOi,
        volume: cleanVol,
        iv,
        timeYears,
      });
    }
  };

  ingest(calls, 'call');
  ingest(puts, 'put');

  const atmIvs = prepared
    .filter((c) => c.iv !== null && Math.abs(c.strike - spotPrice) / spotPrice <= 0.12)
    .map((c) => c.iv);
  const allIvs = prepared.filter((c) => c.iv !== null).map((c) => c.iv);
  const fallbackIv = median(atmIvs) ?? median(allIvs) ?? FALLBACK_IV;

  for (const c of prepared) {
    if (c.iv === null) {
      c.iv = fallbackIv;
      repairedCount += 1;
    }
  }

  return { contracts: prepared, repairedCount, atmIv: Number(fallbackIv.toFixed(4)) };
}

export function calcGammaFlip(contracts, spotPrice, rate = DEFAULT_RISK_FREE_RATE, divYield = 0) {
  if (!Array.isArray(contracts) || contracts.length === 0 || !Number.isFinite(spotPrice) || spotPrice <= 0) {
    return null;
  }

  // Filter to contracts within ±65% of spot for fast, focused zero-gamma evaluation
  const relevant = contracts.filter(
    (c) => c.strike >= spotPrice * 0.35 && c.strike <= spotPrice * 1.65 && c.oi > 0 && c.iv > 0
  );
  if (relevant.length === 0) return null;

  const minSpot = spotPrice * 0.7;
  const maxSpot = spotPrice * 1.3;
  const steps = 120;
  const stepSize = (maxSpot - minSpot) / steps;

  const evalNetGex = (s) => {
    let total = 0;
    const scale = CONTRACT_MULTIPLIER * s * s * 0.01;
    for (let i = 0; i < relevant.length; i += 1) {
      const c = relevant[i];
      const gamma = calcOptionGamma(s, c.strike, c.timeYears, rate, divYield, c.iv);
      const sign = c.type === 'call' ? 1 : -1;
      total += sign * gamma * c.oi * scale;
    }
    return total;
  };

  let prevS = minSpot;
  let prevVal = evalNetGex(prevS);
  const crossings = [];

  for (let i = 1; i <= steps; i += 1) {
    const currS = minSpot + i * stepSize;
    const currVal = evalNetGex(currS);

    if (prevVal === 0) {
      crossings.push(prevS);
    } else if (currVal === 0) {
      crossings.push(currS);
    } else if ((prevVal < 0 && currVal > 0) || (prevVal > 0 && currVal < 0)) {
      const ratio = Math.abs(prevVal) / (Math.abs(prevVal) + Math.abs(currVal));
      crossings.push(prevS + ratio * (currS - prevS));
    }

    prevS = currS;
    prevVal = currVal;
  }

  if (crossings.length === 0) return null;

  let best = crossings[0];
  let bestDist = Math.abs(best - spotPrice);
  for (let i = 1; i < crossings.length; i += 1) {
    const dist = Math.abs(crossings[i] - spotPrice);
    if (dist < bestDist) {
      best = crossings[i];
      bestDist = dist;
    }
  }

  return Number(best.toFixed(2));
}

export function sliceDisplayStrikes(
  allRows,
  spotPrice,
  putWall,
  callWall,
  maxDisplayStrikes = DEFAULT_MAX_DISPLAY_STRIKES
) {
  if (!Array.isArray(allRows) || allRows.length === 0) return [];
  const active = allRows.filter((row) => Math.abs(row.callGex) > 0 || Math.abs(row.putGex) > 0);
  if (active.length <= maxDisplayStrikes) return active;

  // Find strike index closest to spotPrice
  let nearestIdx = 0;
  let nearestDist = Infinity;
  for (let i = 0; i < active.length; i += 1) {
    const dist = Math.abs(active[i].strike - spotPrice);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestIdx = i;
    }
  }

  const half = Math.floor(maxDisplayStrikes / 2);
  let start = Math.max(0, nearestIdx - half);
  let end = Math.min(active.length - 1, start + maxDisplayStrikes - 1);
  start = Math.max(0, end - maxDisplayStrikes + 1);

  // Gently widen to include Put Wall / Call Wall if they are within ±30% of spot
  const putIdx =
    putWall !== null && putWall >= spotPrice * 0.7
      ? active.findIndex((r) => r.strike === putWall)
      : -1;
  const callIdx =
    callWall !== null && callWall <= spotPrice * 1.3
      ? active.findIndex((r) => r.strike === callWall)
      : -1;

  if (putIdx !== -1 && putIdx < start) {
    start = Math.max(0, Math.min(start, putIdx));
  }
  if (callIdx !== -1 && callIdx > end) {
    end = Math.min(active.length - 1, Math.max(end, callIdx));
  }

  return active.slice(start, end + 1);
}

export function computeGammaExposure({
  ticker,
  spotPrice,
  currency = 'USD',
  dividendYield = 0,
  expirations = [],
  allExpirationEpochs = [],
  scope = 'near4',
  selectedExpiration = null,
  rate = DEFAULT_RISK_FREE_RATE,
  nowMs = Date.now(),
  maxDisplayStrikes = DEFAULT_MAX_DISPLAY_STRIKES,
}) {
  const cleanTicker = String(ticker || '').trim().toUpperCase();
  const cleanSpot = Number(spotPrice);
  const cleanDiv = Number.isFinite(Number(dividendYield)) && Number(dividendYield) >= 0 && Number(dividendYield) < 0.25
    ? Number(dividendYield)
    : 0;

  const availableExpirations = Array.from(
    new Set((allExpirationEpochs || []).map((e) => Number(e)).filter((e) => Number.isFinite(e) && e > 0))
  )
    .sort((a, b) => a - b)
    .slice(0, 12)
    .map((epoch) => ({
      epoch,
      date: formatExpirationIso(epoch),
    }));

  if (!Number.isFinite(cleanSpot) || cleanSpot <= 0 || !Array.isArray(expirations) || expirations.length === 0) {
    return {
      available: false,
      ticker: cleanTicker,
      currency,
      spotPrice: Number.isFinite(cleanSpot) ? cleanSpot : 0,
      scope,
      selectedExpiration,
      usedExpirations: [],
      availableExpirations,
      callWall: null,
      putWall: null,
      gammaFlip: null,
      totalCallGex: 0,
      totalPutGex: 0,
      totalNetGex: 0,
      totalCallOi: 0,
      totalPutOi: 0,
      regime: 'NEUTRAL',
      strikes: [],
      ivRepairedCount: 0,
      fetchedAt: new Date(nowMs).toISOString(),
      reason: 'No US options chain available for this ticker',
    };
  }

  const allContracts = [];
  const usedExpirations = [];
  let ivRepairedCount = 0;

  for (const exp of expirations) {
    const epoch = Number(exp?.expirationEpoch);
    if (!Number.isFinite(epoch) || epoch <= 0) continue;
    const timeYears = calcTimeToExpiryYears(epoch, nowMs);
    const { contracts, repairedCount } = sanitizeExpirationContracts(
      exp.calls || [],
      exp.puts || [],
      cleanSpot,
      timeYears,
      rate,
      cleanDiv
    );
    ivRepairedCount += repairedCount;
    if (contracts.length > 0) {
      usedExpirations.push({ epoch, date: formatExpirationIso(epoch) });
      for (const c of contracts) allContracts.push(c);
    }
  }

  if (allContracts.length === 0) {
    return {
      available: false,
      ticker: cleanTicker,
      currency,
      spotPrice: Number(cleanSpot.toFixed(4)),
      scope,
      selectedExpiration,
      usedExpirations,
      availableExpirations,
      callWall: null,
      putWall: null,
      gammaFlip: null,
      totalCallGex: 0,
      totalPutGex: 0,
      totalNetGex: 0,
      totalCallOi: 0,
      totalPutOi: 0,
      regime: 'NEUTRAL',
      strikes: [],
      ivRepairedCount,
      fetchedAt: new Date(nowMs).toISOString(),
      reason: 'No open interest found across upcoming option expirations',
    };
  }

  const strikeMap = new Map();
  const scale = CONTRACT_MULTIPLIER * cleanSpot * cleanSpot * 0.01;
  let totalCallGex = 0;
  let totalPutGex = 0;
  let totalCallOi = 0;
  let totalPutOi = 0;

  for (const c of allContracts) {
    const gamma = calcOptionGamma(cleanSpot, c.strike, c.timeYears, rate, cleanDiv, c.iv);
    const gex = gamma * c.oi * scale;

    let row = strikeMap.get(c.strike);
    if (!row) {
      row = {
        strike: c.strike,
        callGex: 0,
        putGex: 0,
        netGex: 0,
        aggregateGex: 0,
        callOi: 0,
        putOi: 0,
        callVolume: 0,
        putVolume: 0,
      };
      strikeMap.set(c.strike, row);
    }

    if (c.type === 'call') {
      row.callGex += gex;
      row.callOi += c.oi;
      row.callVolume += c.volume;
      totalCallGex += gex;
      totalCallOi += c.oi;
    } else {
      row.putGex -= gex;
      row.putOi += c.oi;
      row.putVolume += c.volume;
      totalPutGex -= gex;
      totalPutOi += c.oi;
    }
  }

  const allRows = Array.from(strikeMap.values())
    .map((row) => ({
      strike: row.strike,
      callGex: Math.round(row.callGex),
      putGex: Math.round(row.putGex),
      netGex: Math.round(row.callGex + row.putGex),
      aggregateGex: Math.round(Math.abs(row.callGex) + Math.abs(row.putGex)),
      callOi: row.callOi,
      putOi: row.putOi,
      callVolume: row.callVolume,
      putVolume: row.putVolume,
    }))
    .sort((a, b) => a.strike - b.strike);

  // Call Wall: highest positive Call GEX at or above 98% of spot (fallback: global highest)
  const callCandidates = allRows.filter((r) => r.strike >= cleanSpot * 0.98 && r.callGex > 0);
  const callPool = callCandidates.length > 0 ? callCandidates : allRows.filter((r) => r.callGex > 0);
  const callWallRow = callPool.reduce(
    (best, row) => (!best || row.callGex > best.callGex ? row : best),
    null
  );

  // Put Wall: largest negative Put GEX at or below 102% of spot (fallback: global most negative)
  const putCandidates = allRows.filter((r) => r.strike <= cleanSpot * 1.02 && r.putGex < 0);
  const putPool = putCandidates.length > 0 ? putCandidates : allRows.filter((r) => r.putGex < 0);
  const putWallRow = putPool.reduce(
    (best, row) => (!best || row.putGex < best.putGex ? row : best),
    null
  );

  const callWall = callWallRow ? callWallRow.strike : null;
  const putWall = putWallRow ? putWallRow.strike : null;
  const gammaFlip = calcGammaFlip(allContracts, cleanSpot, rate, cleanDiv);
  const totalNetGex = Math.round(totalCallGex + totalPutGex);
  const regime = totalNetGex > 0 ? 'POSITIVE' : totalNetGex < 0 ? 'NEGATIVE' : 'NEUTRAL';

  const displayStrikes = sliceDisplayStrikes(
    allRows,
    cleanSpot,
    putWall,
    callWall,
    maxDisplayStrikes
  );

  return {
    available: true,
    ticker: cleanTicker,
    currency,
    spotPrice: Number(cleanSpot.toFixed(4)),
    scope,
    selectedExpiration,
    usedExpirations,
    availableExpirations,
    callWall,
    putWall,
    gammaFlip,
    totalCallGex: Math.round(totalCallGex),
    totalPutGex: Math.round(totalPutGex),
    totalNetGex,
    totalCallOi,
    totalPutOi,
    regime,
    strikes: displayStrikes,
    ivRepairedCount,
    fetchedAt: new Date(nowMs).toISOString(),
  };
}
