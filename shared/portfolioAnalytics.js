export const DEFAULT_BENCHMARK_TICKER = 'SPY';
export const DEFAULT_MAX_OPEN_RISK_PCT = 12;
export const MIN_RELIABLE_SAMPLE_SIZE = 15;
export const PLACEHOLDER_SECTORS = new Set(['general', 'uncategorized', 'unassigned']);

const BENCHMARK_TICKER_RE = /^[A-Z0-9.^=-]{1,15}$/;

export function normalizeBenchmarkTicker(raw, fallback = DEFAULT_BENCHMARK_TICKER) {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (BENCHMARK_TICKER_RE.test(cleaned)) return cleaned;
  return fallback;
}

function toUtcDayMs(isoDate) {
  const str = String(isoDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  const ms = Date.parse(`${str}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

function calcDaysBetweenIso(startIso, endIso) {
  const start = toUtcDayMs(startIso);
  const end = toUtcDayMs(endIso);
  if (start === null || end === null) return 0;
  return Math.max(0, Math.round((end - start) / (1000 * 60 * 60 * 24)));
}

function getLocalTodayIsoFallback() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function calcPortfolioRiskExposure({
  activeTrades = [],
  swingTargetUsd = 0,
  totalCapital = 0,
  etfActualUsd = 0,
  maxOpenRiskPct = DEFAULT_MAX_OPEN_RISK_PCT,
}) {
  const realActive = (Array.isArray(activeTrades) ? activeTrades : []).filter((t) => {
    if (!t || t.is_demo || t.is_paper) return false;
    if (t.status !== undefined && t.status !== 'OPEN' && t.status !== 'PARTIAL') return false;
    return true;
  });

  let swingDeployedBase = 0;
  let weightedBetaNumerator = 0;
  let totalOpenRiskRaw = 0;

  for (const t of realActive) {
    const shares = Math.max(0, Number(t.remaining_shares) || 0);
    const entry = Number(t.entry_price) || 0;
    const stop = Number(t.stop_loss_price) || 0;
    const rawFx = Number(t.fx_rate_to_base);
    const fx = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;
    const deployedBase = shares * entry * fx;
    const rawBeta = Number(t.beta_1y);
    const beta = Number.isFinite(rawBeta) && rawBeta > 0 ? rawBeta : 1.0;

    swingDeployedBase += deployedBase;
    weightedBetaNumerator += deployedBase * beta;

    if (entry > 0 && stop > 0 && stop < entry && shares > 0) {
      totalOpenRiskRaw += (entry - stop) * shares * fx;
    }
  }

  const parsedPool = Number(swingTargetUsd);
  const poolUsd = Number.isFinite(parsedPool) && parsedPool > 0 ? parsedPool : 0;
  const parsedCapital = Number(totalCapital);
  const capUsd = Number.isFinite(parsedCapital) && parsedCapital > 0 ? parsedCapital : 0;
  const parsedEtf = Math.max(0, Number(etfActualUsd) || 0);
  const parsedMaxRisk = Number(maxOpenRiskPct);
  const clampedMaxOpenRiskPct = Math.max(
    1,
    Math.min(50, Number.isFinite(parsedMaxRisk) && parsedMaxRisk > 0 ? parsedMaxRisk : DEFAULT_MAX_OPEN_RISK_PCT)
  );

  const weightedSwingBeta =
    swingDeployedBase > 0 ? Number((weightedBetaNumerator / swingDeployedBase).toFixed(2)) : 0;
  const totalPortfolioBeta =
    capUsd > 0 ? Number(((weightedBetaNumerator + parsedEtf) / capUsd).toFixed(2)) : 0;
  const totalOpenRiskUsd = Number(totalOpenRiskRaw.toFixed(2));
  const totalOpenRiskPct =
    poolUsd > 0 ? Number(((totalOpenRiskUsd / poolUsd) * 100).toFixed(2)) : 0;
  const openRiskExceeded = totalOpenRiskPct > clampedMaxOpenRiskPct + 0.1;

  return {
    swingDeployedBase: Number(swingDeployedBase.toFixed(2)),
    weightedSwingBeta,
    totalPortfolioBeta,
    totalOpenRiskUsd,
    totalOpenRiskPct,
    maxOpenRiskPct: clampedMaxOpenRiskPct,
    openRiskExceeded,
  };
}

export function findClosestPriorBenchmarkClose(sortedPoints, isoDate, maxLookbackDays = 10) {
  if (!Array.isArray(sortedPoints) || sortedPoints.length === 0) return null;
  const targetIso = String(isoDate || '').trim().slice(0, 10);
  const targetMs = toUtcDayMs(targetIso);
  if (targetMs === null) return null;

  let lo = 0;
  let hi = sortedPoints.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const d = String(sortedPoints[mid]?.date || '').slice(0, 10);
    if (d <= targetIso) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (idx < 0) return null;
  const point = sortedPoints[idx];
  const pointMs = toUtcDayMs(point.date);
  const close = Number(point.close);
  if (pointMs === null || !Number.isFinite(close) || close <= 0) return null;
  const gapDays = (targetMs - pointMs) / (1000 * 60 * 60 * 24);
  if (gapDays > maxLookbackDays) return null;
  return close;
}

export function calcBenchmarkComparison(closedTrades = [], benchmarkPoints = [], startEquity = 0) {
  const trades = Array.isArray(closedTrades)
    ? [...closedTrades].sort(
        (a, b) =>
          String(a.exit_date || a.entry_date || '').localeCompare(
            String(b.exit_date || b.entry_date || '')
          ) || (Number(a.id) || 0) - (Number(b.id) || 0)
      )
    : [];

  const sortedPoints = (Array.isArray(benchmarkPoints) ? benchmarkPoints : [])
    .filter((p) => p && /^\d{4}-\d{2}-\d{2}/.test(String(p.date || '')) && Number(p.close) > 0)
    .map((p) => ({ date: String(p.date).slice(0, 10), close: Number(p.close) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byTradeId = {};
  const matchedAlphas = [];
  const matchedBenchReturns = [];
  const matchedActiveReturns = [];
  const benchmarkEquityCurve = [];

  let cumulativeBenchPnlBase = 0;
  let earliestEntryIso = null;
  let latestExitIso = null;

  for (const t of trades) {
    const entryIso = String(t.entry_date || '').trim().slice(0, 10);
    const exitIso = String(t.exit_date || t.entry_date || '').trim().slice(0, 10);
    const entryClose = findClosestPriorBenchmarkClose(sortedPoints, entryIso);
    const exitClose = findClosestPriorBenchmarkClose(sortedPoints, exitIso);

    const posSize = Number(t.position_size_usd) || 0;
    const rawFx = Number(t.fx_rate_to_base);
    const fx = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;
    const posBase = posSize * fx;
    const feesNative = Math.max(0, Number(t.fees_usd) || 0);
    const netPnlNative = (Number(t.realized_pnl_usd) || 0) - feesNative;
    const tradeNetReturnPct =
      posSize > 0 ? (netPnlNative / posSize) * 100 : Number(t.realized_pnl_pct) || 0;

    if (entryClose !== null && exitClose !== null && entryClose > 0) {
      const benchmarkReturnPct = ((exitClose - entryClose) / entryClose) * 100;
      const activeReturnPct = tradeNetReturnPct - benchmarkReturnPct;
      const rawBeta = Number(t.beta_1y);
      const beta = Number.isFinite(rawBeta) && rawBeta > 0 ? rawBeta : 1.0;
      const betaAdjustedAlphaPct = tradeNetReturnPct - beta * benchmarkReturnPct;
      const benchmarkPnlBase = (benchmarkReturnPct / 100) * posBase;

      byTradeId[t.id] = {
        benchmarkReturnPct: Number(benchmarkReturnPct.toFixed(2)),
        activeReturnPct: Number(activeReturnPct.toFixed(2)),
        betaAdjustedAlphaPct: Number(betaAdjustedAlphaPct.toFixed(2)),
        benchmarkPnlBase: Number(benchmarkPnlBase.toFixed(2)),
      };

      matchedAlphas.push(betaAdjustedAlphaPct);
      matchedBenchReturns.push(benchmarkReturnPct);
      matchedActiveReturns.push(activeReturnPct);
      cumulativeBenchPnlBase += benchmarkPnlBase;

      if (entryIso && (!earliestEntryIso || entryIso < earliestEntryIso)) earliestEntryIso = entryIso;
      if (exitIso && (!latestExitIso || exitIso > latestExitIso)) latestExitIso = exitIso;
    }

    benchmarkEquityCurve.push(
      sortedPoints.length === 0
        ? null
        : Number(((Number(startEquity) || 0) + cumulativeBenchPnlBase).toFixed(2))
    );
  }

  const matchedCount = matchedAlphas.length;
  const totalClosedCount = trades.length;
  const mean = (arr) => (arr.length > 0 ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);

  const avgBenchmarkReturnPct = matchedCount > 0 ? Number(mean(matchedBenchReturns).toFixed(2)) : 0;
  const avgActiveReturnPct = matchedCount > 0 ? Number(mean(matchedActiveReturns).toFixed(2)) : 0;
  const avgAlphaPct = matchedCount > 0 ? Number(mean(matchedAlphas).toFixed(2)) : 0;
  const beatBenchmarkRatePct =
    matchedCount > 0
      ? Number(((matchedActiveReturns.filter((v) => v > 0).length / matchedCount) * 100).toFixed(1))
      : 0;
  const positiveAlphaRatePct =
    matchedCount > 0
      ? Number(((matchedAlphas.filter((v) => v > 0).length / matchedCount) * 100).toFixed(1))
      : 0;

  let tStat = null;
  let informationRatio = null;
  if (matchedCount >= 3) {
    const m = mean(matchedAlphas);
    const variance =
      matchedAlphas.reduce((s, v) => s + (v - m) * (v - m), 0) / (matchedCount - 1);
    const std = Math.sqrt(variance);
    if (std > 1e-9) {
      const rawT = (m / std) * Math.sqrt(matchedCount);
      tStat = Number(rawT.toFixed(2));
      const spanDays =
        earliestEntryIso && latestExitIso ? calcDaysBetweenIso(earliestEntryIso, latestExitIso) : 0;
      const spanYears = Math.max(1 / 12, spanDays / 365.25);
      informationRatio = Number((rawT / Math.sqrt(spanYears)).toFixed(2));
    }
  }

  let irLabel = 'Insufficient Data';
  if (informationRatio !== null) {
    if (informationRatio >= 1.0) irLabel = 'Top-Tier';
    else if (informationRatio >= 0.5) irLabel = 'Solid Edge';
    else if (informationRatio > 0) irLabel = 'Modest Edge';
    else irLabel = 'Trailing';
  }

  return {
    byTradeId,
    matchedCount,
    totalClosedCount,
    avgBenchmarkReturnPct,
    avgActiveReturnPct,
    avgAlphaPct,
    beatBenchmarkRatePct,
    positiveAlphaRatePct,
    tStat,
    informationRatio,
    irLabel,
    isSampleReliable: matchedCount >= MIN_RELIABLE_SAMPLE_SIZE,
    benchmarkEquityCurve,
  };
}

export function calcPearsonCorrelation(xs, ys) {
  if (!Array.isArray(xs) || !Array.isArray(ys) || xs.length !== ys.length || xs.length < 3) {
    return null;
  }
  const n = xs.length;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) {
    const x = Number(xs[i]);
    const y = Number(ys[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    sumX += x;
    sumY += y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = Number(xs[i]) - meanX;
    const dy = Number(ys[i]) - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den <= 1e-12) return null;
  return Number((num / den).toFixed(3));
}

function getChecklistScore(trade) {
  const bools = [
    trade.htf_bounce_confirmed,
    trade.ltf_confluence,
    trade.no_body_cross_confirmed,
    trade.bounce_5pct_confirmed,
    trade.below_vrvp_poc,
    trade.below_3ema,
    trade.volume_absorption,
    trade.clear_low_vol_setup,
  ];
  return bools.reduce((sum, b) => sum + (b ? 1 : 0), 0);
}

function verdictFromIc(ic) {
  if (ic === null) return 'Too Few Trades';
  if (ic >= 0.1) return 'Strong';
  if (ic >= 0.05) return 'Helpful';
  if (ic > -0.05) return 'Neutral';
  return 'Drag';
}

export function calcSignalScorecard(closedTrades = [], alphaByTradeId = {}) {
  const trades = Array.isArray(closedTrades) ? closedTrades : [];
  const definitions = [
    {
      key: 'dd_score',
      label: 'DD Score (1–10)',
      extract: (t) => (Number.isFinite(Number(t.dd_score)) ? Number(t.dd_score) : null),
    },
    {
      key: 'rsi_oversold',
      label: 'Lower RSI(14) (Oversold)',
      extract: (t) => (Number.isFinite(Number(t.rsi_14)) ? -Number(t.rsi_14) : null),
    },
    {
      key: 'checklist_score',
      label: 'Strategy Checklist (0–8)',
      extract: (t) => getChecklistScore(t),
    },
    {
      key: 'historical_respects',
      label: 'Historical Respects',
      extract: (t) =>
        Number.isFinite(Number(t.historical_respects_count))
          ? Number(t.historical_respects_count)
          : null,
    },
    {
      key: 'beta_1y',
      label: '1-Year Beta',
      extract: (t) => (Number.isFinite(Number(t.beta_1y)) ? Number(t.beta_1y) : null),
    },
    {
      key: 'bounce_pct',
      label: 'Reversal Bounce %',
      extract: (t) => {
        const entry = Number(t.entry_price);
        const low = Number(t.local_low_price);
        if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(low) || low <= 0) {
          return null;
        }
        return ((entry - low) / low) * 100;
      },
    },
  ];

  return definitions.map((def) => {
    const pairs = [];
    const alphaXs = [];
    const alphaYs = [];

    for (const t of trades) {
      const val = def.extract(t);
      const r = Number(t.r_multiple);
      if (val === null || !Number.isFinite(val) || !Number.isFinite(r)) continue;
      const netPnl = (Number(t.realized_pnl_usd) || 0) - Math.max(0, Number(t.fees_usd) || 0);
      pairs.push({ x: val, r, win: netPnl > 0 });

      const alphaEntry = alphaByTradeId?.[t.id];
      if (alphaEntry && Number.isFinite(Number(alphaEntry.betaAdjustedAlphaPct))) {
        alphaXs.push(val);
        alphaYs.push(Number(alphaEntry.betaAdjustedAlphaPct));
      }
    }

    const sampleSize = pairs.length;
    const xs = pairs.map((p) => p.x);
    const rs = pairs.map((p) => p.r);
    const icR = calcPearsonCorrelation(xs, rs);
    const icAlpha = alphaXs.length >= 3 ? calcPearsonCorrelation(alphaXs, alphaYs) : null;

    let highAvgR = null;
    let lowAvgR = null;
    let highWinRate = null;
    let lowWinRate = null;

    if (sampleSize >= 2) {
      const sortedVals = [...xs].sort((a, b) => a - b);
      const mid = Math.floor(sortedVals.length / 2);
      const median =
        sortedVals.length % 2 === 1
          ? sortedVals[mid]
          : (sortedVals[mid - 1] + sortedVals[mid]) / 2;

      let highGroup = pairs.filter((p) => p.x >= median);
      let lowGroup = pairs.filter((p) => p.x < median);
      if (lowGroup.length === 0) {
        highGroup = pairs.filter((p) => p.x > median);
        lowGroup = pairs.filter((p) => p.x <= median);
      }

      if (highGroup.length > 0 && lowGroup.length > 0) {
        highAvgR = Number(
          (highGroup.reduce((s, p) => s + p.r, 0) / highGroup.length).toFixed(2)
        );
        lowAvgR = Number(
          (lowGroup.reduce((s, p) => s + p.r, 0) / lowGroup.length).toFixed(2)
        );
        highWinRate = Number(
          ((highGroup.filter((p) => p.win).length / highGroup.length) * 100).toFixed(1)
        );
        lowWinRate = Number(
          ((lowGroup.filter((p) => p.win).length / lowGroup.length) * 100).toFixed(1)
        );
      }
    }

    return {
      key: def.key,
      label: def.label,
      sampleSize,
      icR,
      icAlpha,
      highAvgR,
      lowAvgR,
      highWinRate,
      lowWinRate,
      verdict: verdictFromIc(icR),
      reliable: sampleSize >= MIN_RELIABLE_SAMPLE_SIZE,
    };
  });
}

export function calcHoldingWindowBuckets(closedTrades = [], alphaByTradeId = {}) {
  const trades = Array.isArray(closedTrades) ? closedTrades : [];
  const buckets = [
    { key: 'under_3d', label: '< 3d (Too Fast)', test: (d) => d < 3 },
    { key: 'core_3_14d', label: '3–14d (Core Swing)', test: (d) => d >= 3 && d <= 14 },
    { key: 'extended_15_45d', label: '15–45d (Extended)', test: (d) => d >= 15 && d <= 45 },
    { key: 'over_45d', label: '> 45d (Overheld)', test: (d) => d > 45 },
  ];

  return buckets.map((bucket) => {
    const group = trades.filter((t) => {
      const days = calcDaysBetweenIso(t.entry_date, t.exit_date || t.entry_date);
      return bucket.test(days);
    });
    const count = group.length;
    const wins = group.filter(
      (t) => (Number(t.realized_pnl_usd) || 0) - Math.max(0, Number(t.fees_usd) || 0) > 0
    ).length;
    const winRate = count > 0 ? Number(((wins / count) * 100).toFixed(1)) : 0;
    const avgReturnPct =
      count > 0
        ? Number(
            (
              group.reduce((s, t) => s + (Number(t.realized_pnl_pct) || 0), 0) / count
            ).toFixed(2)
          )
        : 0;
    const avgR =
      count > 0
        ? Number((group.reduce((s, t) => s + (Number(t.r_multiple) || 0), 0) / count).toFixed(2))
        : 0;
    const alphaVals = group
      .map((t) => alphaByTradeId?.[t.id]?.betaAdjustedAlphaPct)
      .filter((v) => Number.isFinite(Number(v)))
      .map(Number);
    const avgAlphaPct =
      alphaVals.length > 0
        ? Number((alphaVals.reduce((s, v) => s + v, 0) / alphaVals.length).toFixed(2))
        : null;

    return {
      key: bucket.key,
      label: bucket.label,
      trades: count,
      wins,
      winRate,
      avgReturnPct,
      avgR,
      avgAlphaPct,
    };
  });
}

export function calcIndependentBreadth(trades = []) {
  const realTrades = (Array.isArray(trades) ? trades : []).filter((t) => t && !t.is_demo);
  const n = realTrades.length;
  if (n === 0) {
    return {
      totalTrades: 0,
      independentBets: 0,
      overlapCount: 0,
      overlapPct: 0,
      annualizedBreadth: 0,
    };
  }

  const todayIso = getLocalTodayIsoFallback();
  const ranges = realTrades.map((t) => {
    const start = String(t.entry_date || '').trim().slice(0, 10) || todayIso;
    const end =
      t.status === 'CLOSED' && t.exit_date
        ? String(t.exit_date).trim().slice(0, 10)
        : todayIso;
    const normEnd = end < start ? start : end;
    const rawSector = String(t.sector || '').trim().toLowerCase();
    const sector = rawSector && !PLACEHOLDER_SECTORS.has(rawSector) ? rawSector : '';
    const corrGroup = String(t.correlation_group || '').trim().toLowerCase();
    return { start, end: normEnd, sector, corrGroup };
  });

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const a = ranges[i];
      const b = ranges[j];
      const datesOverlap = a.start <= b.end && b.start <= a.end;
      if (!datesOverlap) continue;
      const sameSector = Boolean(a.sector && b.sector && a.sector === b.sector);
      const sameGroup = Boolean(a.corrGroup && b.corrGroup && a.corrGroup === b.corrGroup);
      if (sameSector || sameGroup) {
        union(i, j);
      }
    }
  }

  const roots = new Set();
  for (let i = 0; i < n; i += 1) roots.add(find(i));
  const independentBets = roots.size;
  const overlapCount = n - independentBets;
  const overlapPct = Number(((overlapCount / n) * 100).toFixed(1));

  let minStart = ranges[0].start;
  let maxEnd = ranges[0].end;
  for (const r of ranges) {
    if (r.start < minStart) minStart = r.start;
    if (r.end > maxEnd) maxEnd = r.end;
  }
  const spanDays = Math.max(30, calcDaysBetweenIso(minStart, maxEnd));
  const annualizedBreadth = Number((independentBets * (365.25 / spanDays)).toFixed(1));

  return {
    totalTrades: n,
    independentBets,
    overlapCount,
    overlapPct,
    annualizedBreadth,
  };
}

export function calcCostAndTurnoverStats(
  closedTrades = [],
  allEligibleTrades = [],
  swingTargetUsd = 0
) {
  const closed = Array.isArray(closedTrades) ? closedTrades : [];
  const eligible = Array.isArray(allEligibleTrades) ? allEligibleTrades : closed;

  let totalGrossPnlBase = 0;
  let totalFeesBase = 0;
  let closedCapitalRotatedBase = 0;
  let minStart = null;
  let maxEnd = null;

  for (const t of closed) {
    const rawFx = Number(t.fx_rate_to_base);
    const fx = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;
    totalGrossPnlBase += (Number(t.realized_pnl_usd) || 0) * fx;
    totalFeesBase += Math.max(0, Number(t.fees_usd) || 0) * fx;
    closedCapitalRotatedBase += Math.max(0, Number(t.position_size_usd) || 0) * fx;

    const entryIso = String(t.entry_date || '').trim().slice(0, 10);
    const exitIso = String(t.exit_date || t.entry_date || '').trim().slice(0, 10);
    if (entryIso && (!minStart || entryIso < minStart)) minStart = entryIso;
    if (exitIso && (!maxEnd || exitIso > maxEnd)) maxEnd = exitIso;
  }

  let allOpenAndClosedFeesBase = 0;
  let slippageSampleCount = 0;
  let slippagePctSum = 0;
  let totalSlippageBase = 0;

  for (const t of eligible) {
    const rawFx = Number(t.fx_rate_to_base);
    const fx = Number.isFinite(rawFx) && rawFx > 0 ? rawFx : 1;
    allOpenAndClosedFeesBase += Math.max(0, Number(t.fees_usd) || 0) * fx;

    const planned = Number(t.planned_entry_price);
    const entry = Number(t.entry_price);
    const shares = Number(t.shares);
    if (Number.isFinite(planned) && planned > 0 && Number.isFinite(entry) && entry > 0) {
      slippageSampleCount += 1;
      slippagePctSum += ((entry - planned) / planned) * 100;
      if (Number.isFinite(shares) && shares > 0) {
        totalSlippageBase += (entry - planned) * shares * fx;
      }
    }
  }

  const totalNetPnlBase = totalGrossPnlBase - totalFeesBase;
  const feeDragPct =
    totalGrossPnlBase > 0 ? Number(((totalFeesBase / totalGrossPnlBase) * 100).toFixed(1)) : null;

  const poolUsd = Number(swingTargetUsd) || 0;
  const spanDays = minStart && maxEnd ? Math.max(30, calcDaysBetweenIso(minStart, maxEnd)) : 30;
  const annualizedTurnoverX =
    poolUsd > 0 && closed.length > 0
      ? Number(((closedCapitalRotatedBase / poolUsd) * (365.25 / spanDays)).toFixed(2))
      : 0;

  return {
    totalGrossPnlBase: Number(totalGrossPnlBase.toFixed(2)),
    totalFeesBase: Number(totalFeesBase.toFixed(2)),
    allOpenAndClosedFeesBase: Number(allOpenAndClosedFeesBase.toFixed(2)),
    totalNetPnlBase: Number(totalNetPnlBase.toFixed(2)),
    feeDragPct,
    slippageSampleCount,
    avgSlippagePct:
      slippageSampleCount > 0 ? Number((slippagePctSum / slippageSampleCount).toFixed(2)) : null,
    totalSlippageBase: Number(totalSlippageBase.toFixed(2)),
    closedCapitalRotatedBase: Number(closedCapitalRotatedBase.toFixed(2)),
    annualizedTurnoverX,
  };
}

function makeUniqueTickerLabel(ticker, seenMap) {
  const base = String(ticker || 'TRADE').trim().toUpperCase() || 'TRADE';
  const count = (seenMap.get(base) || 0) + 1;
  seenMap.set(base, count);
  return count > 1 ? `${base} #${count}` : base;
}

export function calcZonePredictionAccuracy(allEligibleTrades = [], closedTrades = []) {
  const closed = (Array.isArray(closedTrades) ? closedTrades : [])
    .filter((t) => t && Number(t.entry_price) > 0)
    .sort(
      (a, b) =>
        String(a.exit_date || a.entry_date || '').localeCompare(
          String(b.exit_date || b.entry_date || '')
        ) || (Number(a.id) || 0) - (Number(b.id) || 0)
    );

  const eligible = (Array.isArray(allEligibleTrades) ? allEligibleTrades : [])
    .filter((t) => t)
    .sort(
      (a, b) =>
        String(a.entry_date || '').localeCompare(String(b.entry_date || '')) ||
        (Number(a.id) || 0) - (Number(b.id) || 0)
    );

  const zoneDefs = [
    { key: 'poc', label: 'VRVP POC', field: 'vrvp_poc_price' },
    { key: 'safe', label: 'TP Safe', field: 'tp_safe_price' },
    { key: 'max', label: 'TP Max', field: 'tp_max_price' },
  ];

  const tpZones = {};

  for (const def of zoneDefs) {
    const points = [];
    const seen = new Map();
    const predictedVals = [];
    const actualVals = [];

    for (const t of closed) {
      const entryPrice = Number(t.entry_price);
      const targetPrice = Number(t[def.field]);
      if (!Number.isFinite(targetPrice) || targetPrice <= entryPrice) continue;

      const exitPrice = Number(t.exit_price) > 0 ? Number(t.exit_price) : Number(t.current_price) || 0;
      const partialPrices = Array.isArray(t.executions)
        ? t.executions
            .filter((ex) => ex && ex.execution_type === 'PARTIAL_EXIT' && Number(ex.price) > 0)
            .map((ex) => Number(ex.price))
        : [];
      const bestExitPrice = Math.max(exitPrice, ...partialPrices, 0);

      const actualReturnPct = Number.isFinite(Number(t.realized_pnl_pct))
        ? Number(t.realized_pnl_pct)
        : exitPrice > 0
        ? ((exitPrice - entryPrice) / entryPrice) * 100
        : 0;
      const predictedUpsidePct = ((targetPrice - entryPrice) / entryPrice) * 100;
      if (!Number.isFinite(predictedUpsidePct) || predictedUpsidePct <= 0) continue;

      const bestMovePct =
        bestExitPrice > 0 ? ((bestExitPrice - entryPrice) / entryPrice) * 100 : actualReturnPct;
      const capturePct = (actualReturnPct / predictedUpsidePct) * 100;
      const bestCapturePct = (bestMovePct / predictedUpsidePct) * 100;
      const hit = bestCapturePct >= 98;
      const statusBucket = hit ? 'hit' : actualReturnPct >= 0 ? 'partial' : 'loss';

      predictedVals.push(predictedUpsidePct);
      actualVals.push(actualReturnPct);

      points.push({
        id: Number(t.id) || 0,
        ticker: String(t.ticker || ''),
        label: makeUniqueTickerLabel(t.ticker, seen),
        currency: String(t.currency || 'USD').toUpperCase(),
        entryDate: String(t.entry_date || ''),
        exitDate: String(t.exit_date || t.entry_date || ''),
        entryPrice,
        targetPrice,
        exitPrice: bestExitPrice > 0 ? bestExitPrice : exitPrice,
        predictedUpsidePct: Number(predictedUpsidePct.toFixed(2)),
        actualReturnPct: Number(actualReturnPct.toFixed(2)),
        capturePct: Number(capturePct.toFixed(1)),
        hit,
        statusBucket,
        exitReason: String(t.exit_reason || 'Manual/Sentiment'),
      });
    }

    const count = points.length;
    const hitCount = points.filter((p) => p.hit).length;
    const hitRatePct = count > 0 ? Number(((hitCount / count) * 100).toFixed(1)) : null;
    const avgPredictedPct =
      count > 0
        ? Number((points.reduce((s, p) => s + p.predictedUpsidePct, 0) / count).toFixed(2))
        : null;
    const avgActualPct =
      count > 0
        ? Number((points.reduce((s, p) => s + p.actualReturnPct, 0) / count).toFixed(2))
        : null;
    const avgCapturePct =
      count > 0
        ? Number((points.reduce((s, p) => s + p.capturePct, 0) / count).toFixed(1))
        : null;
    const forecastIc = calcPearsonCorrelation(predictedVals, actualVals);

    tpZones[def.key] = {
      key: def.key,
      label: def.label,
      count,
      hitCount,
      hitRatePct,
      avgPredictedPct,
      avgActualPct,
      avgCapturePct,
      forecastIc,
      points,
    };
  }

  // Rebound Zone 1: L3 Target vs Local Bearish Low
  const l3Points = [];
  const l3Seen = new Map();
  for (const t of eligible) {
    const l3Price = Number(t.l3_price);
    const localLowPrice = Number(t.local_low_price);
    if (!Number.isFinite(l3Price) || l3Price <= 0 || !Number.isFinite(localLowPrice) || localLowPrice <= 0) {
      continue;
    }
    const errorPct = ((localLowPrice - l3Price) / l3Price) * 100;
    const bucket = Math.abs(errorPct) <= 3 ? 'nailed' : errorPct > 3 ? 'early' : 'overshot';
    l3Points.push({
      id: Number(t.id) || 0,
      ticker: String(t.ticker || ''),
      label: makeUniqueTickerLabel(t.ticker, l3Seen),
      currency: String(t.currency || 'USD').toUpperCase(),
      entryDate: String(t.entry_date || ''),
      l3Price,
      localLowPrice,
      entryPrice: Number(t.entry_price) || 0,
      errorPct: Number(errorPct.toFixed(2)),
      bucket,
    });
  }

  const l3Count = l3Points.length;
  const within3PctCount = l3Points.filter((p) => p.bucket === 'nailed').length;
  const within3PctRate =
    l3Count > 0 ? Number(((within3PctCount / l3Count) * 100).toFixed(1)) : null;
  const avgAbsErrorPct =
    l3Count > 0
      ? Number((l3Points.reduce((s, p) => s + Math.abs(p.errorPct), 0) / l3Count).toFixed(2))
      : null;
  const avgBiasPct =
    l3Count > 0
      ? Number((l3Points.reduce((s, p) => s + p.errorPct, 0) / l3Count).toFixed(2))
      : null;
  let biasLabel = 'No Data';
  if (avgBiasPct !== null) {
    if (Math.abs(avgBiasPct) <= 1.5) biasLabel = 'Spot on';
    else if (avgBiasPct > 1.5) biasLabel = 'Bounced above L3';
    else biasLabel = 'Dipped below L3';
  }

  // Rebound Zone 2: Entry Bounce vs +5% Rule
  const bouncePoints = [];
  const bounceSeen = new Map();
  for (const t of eligible) {
    const localLowPrice = Number(t.local_low_price);
    const entryPrice = Number(t.entry_price);
    if (!Number.isFinite(localLowPrice) || localLowPrice <= 0 || !Number.isFinite(entryPrice) || entryPrice <= 0) {
      continue;
    }
    const bouncePct = ((entryPrice - localLowPrice) / localLowPrice) * 100;
    const bucket = bouncePct >= 5 && bouncePct <= 9 ? 'sweet_spot' : bouncePct < 5 ? 'early' : 'chased';
    bouncePoints.push({
      id: Number(t.id) || 0,
      ticker: String(t.ticker || ''),
      label: makeUniqueTickerLabel(t.ticker, bounceSeen),
      currency: String(t.currency || 'USD').toUpperCase(),
      entryDate: String(t.entry_date || ''),
      localLowPrice,
      entryPrice,
      bouncePct: Number(bouncePct.toFixed(2)),
      bucket,
    });
  }

  const bounceCount = bouncePoints.length;
  const confirmedCount = bouncePoints.filter((p) => p.bouncePct >= 5).length;
  const confirmedRatePct =
    bounceCount > 0 ? Number(((confirmedCount / bounceCount) * 100).toFixed(1)) : null;
  const sweetSpotCount = bouncePoints.filter((p) => p.bucket === 'sweet_spot').length;
  const sweetSpotRatePct =
    bounceCount > 0 ? Number(((sweetSpotCount / bounceCount) * 100).toFixed(1)) : null;
  const avgBouncePct =
    bounceCount > 0
      ? Number((bouncePoints.reduce((s, p) => s + p.bouncePct, 0) / bounceCount).toFixed(2))
      : null;

  return {
    tpZones,
    rebound: {
      l3: {
        count: l3Count,
        within3PctCount,
        within3PctRate,
        avgAbsErrorPct,
        avgBiasPct,
        biasLabel,
        points: l3Points,
      },
      bounce: {
        count: bounceCount,
        confirmedCount,
        confirmedRatePct,
        sweetSpotCount,
        sweetSpotRatePct,
        avgBouncePct,
        points: bouncePoints,
      },
    },
  };
}
