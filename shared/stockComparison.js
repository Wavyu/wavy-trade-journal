import {
  DEFAULT_BASE_MAX_POS_PCT,
  DEFAULT_SWING_POOL_RISK_PCT,
  DEFAULT_TARGET_SIMULTANEOUS_STOCKS,
  calcBetaMaxPositionPct,
  calcBetaStopLossPct,
} from './positionSizing.js';
import {
  DEFAULT_MAX_OPEN_RISK_PCT,
  calcPortfolioRiskExposure,
} from './portfolioAnalytics.js';
import { matchSectorToSpdr } from './sectorRotation.js';

export const CORRELATION_WINDOW_DEFS = [
  { id: '5d', label: '5D', sessions: 6, minOverlap: 4 },
  { id: '1m', label: '1M', sessions: 22, minOverlap: 12 },
  { id: '3m', label: '3M', sessions: 64, minOverlap: 20 },
  { id: '6m', label: '6M', sessions: 127, minOverlap: 20 },
  { id: '1y', label: '1Y', sessions: 253, minOverlap: 20 },
];

export const DEFAULT_CORRELATION_WINDOW = '6m';
export const MAX_COMPARE_CANDIDATES = 8;

const PLACEHOLDER_SECTORS = new Set(['', 'general', 'uncategorized', 'unassigned']);

export function normalizeSectorKey(rawSector) {
  const clean = String(rawSector || '').trim().toLowerCase();
  if (!clean || PLACEHOLDER_SECTORS.has(clean)) return '';
  const spdr = matchSectorToSpdr(clean);
  return spdr ? spdr.toLowerCase() : clean;
}

export function calcDailyReturns(dateCloseSeries, maxSessions = null) {
  if (!Array.isArray(dateCloseSeries) || dateCloseSeries.length < 2) {
    return new Map();
  }
  const clean = dateCloseSeries
    .filter((pt) => pt && pt.date && Number.isFinite(Number(pt.close)) && Number(pt.close) > 0)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const sliced =
    maxSessions && Number.isFinite(maxSessions) && maxSessions > 1 && clean.length > maxSessions
      ? clean.slice(clean.length - maxSessions)
      : clean;

  const returns = new Map();
  for (let i = 1; i < sliced.length; i += 1) {
    const prev = Number(sliced[i - 1].close);
    const curr = Number(sliced[i].close);
    if (prev > 0 && curr > 0) {
      returns.set(String(sliced[i].date), (curr - prev) / prev);
    }
  }
  return returns;
}

export function calcPearsonFromReturnMaps(mapA, mapB, minOverlap = 20) {
  if (!(mapA instanceof Map) || !(mapB instanceof Map) || mapA.size === 0 || mapB.size === 0) {
    return { r: null, overlapDays: 0 };
  }

  const xs = [];
  const ys = [];
  for (const [date, valA] of mapA.entries()) {
    const valB = mapB.get(date);
    if (typeof valB === 'number' && Number.isFinite(valA) && Number.isFinite(valB)) {
      xs.push(valA);
      ys.push(valB);
    }
  }

  const n = xs.length;
  if (n < minOverlap) {
    return { r: null, overlapDays: n };
  }

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX <= 1e-12 || varY <= 1e-12) {
    return { r: null, overlapDays: n };
  }

  const rawR = cov / Math.sqrt(varX * varY);
  if (!Number.isFinite(rawR)) {
    return { r: null, overlapDays: n };
  }

  const clamped = Math.max(-1, Math.min(1, rawR));
  return { r: Number(clamped.toFixed(2)), overlapDays: n };
}

export function buildCorrelationMatrices(seriesByTicker, tickers) {
  const uniqueTickers = Array.from(
    new Set((tickers || []).map((t) => String(t || '').trim().toUpperCase()).filter(Boolean))
  );

  const matrices = {};
  for (const win of CORRELATION_WINDOW_DEFS) {
    const returnMaps = new Map();
    for (const ticker of uniqueTickers) {
      returnMaps.set(ticker, calcDailyReturns(seriesByTicker?.[ticker] || [], win.sessions));
    }

    const cells = {};
    for (const a of uniqueTickers) {
      cells[a] = {};
      const mapA = returnMaps.get(a);
      for (const b of uniqueTickers) {
        if (a === b) {
          cells[a][b] = { r: 1, overlapDays: mapA ? mapA.size : 0 };
        } else if (cells[b]?.[a]) {
          cells[a][b] = cells[b][a];
        } else {
          cells[a][b] = calcPearsonFromReturnMaps(mapA, returnMaps.get(b), win.minOverlap);
        }
      }
    }

    matrices[win.id] = {
      window: win.id,
      tickers: uniqueTickers,
      cells,
    };
  }

  return matrices;
}

export function calcGammaSupportScore(gex, spotPrice) {
  if (!gex || !gex.available) {
    return { score: 50, label: 'No options GEX' };
  }

  let score = 50;
  if (gex.regime === 'POSITIVE') score += 18;
  else if (gex.regime === 'NEGATIVE') score -= 12;

  const spot = Number(spotPrice || gex.spotPrice || 0);
  if (gex.gammaFlip !== null && gex.gammaFlip !== undefined && spot > 0) {
    if (spot >= gex.gammaFlip) score += 15;
    else score -= 12;
  }

  if (gex.putWall !== null && gex.putWall !== undefined && spot > 0) {
    const distToPutPct = ((spot - gex.putWall) / spot) * 100;
    if (distToPutPct >= 0 && distToPutPct <= 5.5) {
      score += 12; // Sitting right above Put Wall support
    } else if (distToPutPct < 0) {
      score -= 10; // Already below Put Wall
    }
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const label =
    gex.regime === 'POSITIVE'
      ? gex.gammaFlip !== null && spot >= gex.gammaFlip
        ? '+GEX Above Flip'
        : '+GEX Stabilizing'
      : gex.gammaFlip !== null && spot < gex.gammaFlip
      ? '−GEX Below Flip'
      : '−GEX Volatile';

  return { score: clamped, label };
}

export function evaluateCandidateSetup(candidate, manualChecklist = {}, context = {}) {
  const swingTargetUsd = Number(context.swingTargetUsd ?? 27500) || 27500;
  const baseMaxPosPct = Number(context.baseMaxPosPct ?? DEFAULT_BASE_MAX_POS_PCT) || DEFAULT_BASE_MAX_POS_PCT;
  const riskPerTradePct =
    Number(context.riskPerTradePct ?? DEFAULT_SWING_POOL_RISK_PCT) || DEFAULT_SWING_POOL_RISK_PCT;
  const activeHoldings = Array.isArray(context.activeHoldings) ? context.activeHoldings : [];

  const marketCapM = Number(candidate.marketCapM ?? 0);
  const beta1y = Number(candidate.beta1y ?? 1.5) || 1.5;
  const rsi14 = candidate.rsi14 !== null && candidate.rsi14 !== undefined ? Number(candidate.rsi14) : null;
  const analystRating = candidate.analystRating || 'Neutral';
  const below3Ema = Boolean(candidate.below3Ema);
  const belowVrvpPoc = manualChecklist.below_vrvp_poc ?? true;
  const bounce5Pct = manualChecklist.bounce_5pct_confirmed ?? true;
  const marketStructure = manualChecklist.market_structure ?? 'BULLISH_ACCUM';
  const ddScore = Math.max(1, Math.min(10, Number(manualChecklist.dd_score ?? 7) || 7));
  const entryLineType = manualChecklist.entry_line_type ?? 'HTF_LTF_CONFLUENCE';
  const historicalRespects = Number(manualChecklist.historical_respects_count ?? 3);

  let passCount = 0;
  let warningCount = 0;
  let errorCount = 0;

  // 1. Market Cap >= $600M
  if (marketCapM >= 600) passCount += 1;
  else warningCount += 1;

  // 2. Beta > 1.1
  if (beta1y > 1.1) passCount += 1;
  else warningCount += 1;

  // 3. Analyst Rating Strong Buy
  if (analystRating === 'Strong Buy') passCount += 1;
  else warningCount += 1;

  // 4. RSI <= 45
  if (rsi14 !== null && rsi14 <= 45) passCount += 1;
  else warningCount += 1;

  // 5. Market Structure
  if (marketStructure === 'BEARISH_ACCUM') errorCount += 1;
  else if (marketStructure === 'BULLISH_ACCUM') passCount += 1;
  else warningCount += 1;

  // 6. +5% Reversal Bounce
  if (bounce5Pct) passCount += 1;
  else errorCount += 1;

  // 7. Entry Line Type
  if (entryLineType === 'HTF_LTF_CONFLUENCE' || entryLineType === 'HTF_MIN') passCount += 1;
  else warningCount += 1;

  // 8. Historical respects >= 3
  if (historicalRespects >= 3) passCount += 1;
  else warningCount += 1;

  // 9. VRVP POC & 3-EMA
  if (belowVrvpPoc && below3Ema) passCount += 1;
  else warningCount += 1;

  // 10. DD Score >= 6
  if (ddScore >= 6) passCount += 1;

  // 11. Active holding sector conflict
  const candSectorKey = normalizeSectorKey(candidate.sector);
  const conflictingOpenTickers = [];
  if (candSectorKey) {
    for (const active of activeHoldings) {
      if (normalizeSectorKey(active.sector) === candSectorKey) {
        conflictingOpenTickers.push(String(active.ticker || '').toUpperCase());
      }
    }
  }
  if (conflictingOpenTickers.length > 0) warningCount += 1;
  else passCount += 1;

  const totalScored = Math.max(1, passCount + warningCount + errorCount);
  const rawScore = ((passCount * 1.0 + warningCount * 0.4) / totalScored) * 100;
  const readinessScore = Math.max(0, Math.min(100, Math.round(rawScore - errorCount * 10)));

  const betaStopPct = calcBetaStopLossPct(beta1y);
  const betaMaxPct = calcBetaMaxPositionPct(beta1y, betaStopPct, baseMaxPosPct, riskPerTradePct);
  const betaMaxUsd = Number(((swingTargetUsd * betaMaxPct) / 100).toFixed(0));
  const gammaEval = calcGammaSupportScore(candidate.gex, candidate.currentPrice);

  return {
    ticker: String(candidate.ticker || '').toUpperCase(),
    readinessScore,
    passCount,
    warningCount,
    errorCount,
    isBearish: marketStructure === 'BEARISH_ACCUM',
    sectorKey: candSectorKey,
    conflictingOpenTickers: Array.from(new Set(conflictingOpenTickers)),
    beta1y,
    betaStopPct,
    betaMaxPct,
    betaMaxUsd,
    ddScore,
    below3Ema,
    belowVrvpPoc,
    bounce5Pct,
    marketStructure,
    gammaScore: gammaEval.score,
    gammaLabel: gammaEval.label,
  };
}

function generateCombinations(items, k) {
  const results = [];
  if (k <= 0 || k > items.length) return results;

  const current = [];
  const backtrack = (start) => {
    if (current.length === k) {
      results.push([...current]);
      return;
    }
    const remainingNeeded = k - current.length;
    for (let i = start; i <= items.length - remainingNeeded; i += 1) {
      current.push(items[i]);
      backtrack(i + 1);
      current.pop();
    }
  };
  backtrack(0);
  return results;
}

function getPairCorrelation(matrixCells, tickerA, tickerB) {
  const cell = matrixCells?.[tickerA]?.[tickerB] ?? matrixCells?.[tickerB]?.[tickerA];
  if (!cell || typeof cell.r !== 'number' || !Number.isFinite(cell.r)) return null;
  return cell.r;
}

export function rankPortfolioCombinations({
  candidates = [],
  manualChecklists = {},
  activeHoldings = [],
  correlationMatrices = {},
  portfolio = null,
  preferences = {},
}) {
  const validCandidates = (candidates || []).filter((c) => c && c.ticker && Number(c.currentPrice) > 0);
  if (validCandidates.length === 0) {
    return {
      evaluations: {},
      rankedCombos: [],
      bestCombo: null,
      slotsToFill: 0,
      remainingSlots: 0,
      targetSimultaneousStocks: DEFAULT_TARGET_SIMULTANEOUS_STOCKS,
    };
  }

  const swingTargetUsd = Number(portfolio?.metrics?.swingTargetUsd ?? 27500) || 27500;
  const totalCapital = Number(portfolio?.metrics?.totalCapital ?? swingTargetUsd) || swingTargetUsd;
  const etfActualUsd = Number(portfolio?.metrics?.etfActualUsd ?? 0) || 0;
  const baseMaxPosPct = Number(portfolio?.config?.base_max_pos_pct ?? DEFAULT_BASE_MAX_POS_PCT) || DEFAULT_BASE_MAX_POS_PCT;
  const riskPerTradePct =
    Number(portfolio?.config?.swing_risk_per_trade_pct ?? DEFAULT_SWING_POOL_RISK_PCT) ||
    DEFAULT_SWING_POOL_RISK_PCT;
  const maxOpenRiskPct =
    Number(portfolio?.config?.max_open_risk_pct ?? DEFAULT_MAX_OPEN_RISK_PCT) ||
    DEFAULT_MAX_OPEN_RISK_PCT;
  const targetSimultaneousStocks = Math.max(
    1,
    Math.min(
      20,
      Math.round(
        Number(portfolio?.config?.target_simultaneous_stocks ?? DEFAULT_TARGET_SIMULTANEOUS_STOCKS) ||
          DEFAULT_TARGET_SIMULTANEOUS_STOCKS
      )
    )
  );

  const realActive = (activeHoldings || []).filter((t) => !t.is_demo && !t.is_paper);
  const existingDeployedUsd = realActive.reduce((sum, t) => {
    const fx = Number(t.fx_rate_to_base) > 0 ? Number(t.fx_rate_to_base) : 1;
    return sum + Number(t.remaining_shares || 0) * Number(t.entry_price || 0) * fx;
  }, 0);
  const availablePoolUsd = Math.max(0, swingTargetUsd - existingDeployedUsd);
  const remainingSlots = Math.max(0, targetSimultaneousStocks - realActive.length);
  const defaultSlots = remainingSlots > 0 ? remainingSlots : 1;

  const requestedSlots = Number(preferences.slotsToFill ?? defaultSlots);
  const slotsToFill = Math.max(
    1,
    Math.min(validCandidates.length, Number.isFinite(requestedSlots) ? Math.round(requestedSlots) : defaultSlots)
  );

  const diversifySectors = preferences.diversifySectors !== false;
  const maxSwingPool = Boolean(preferences.maxSwingPool);
  const riskProfile =
    preferences.riskProfile === 'risk_off' || preferences.riskProfile === 'growth'
      ? preferences.riskProfile
      : 'balanced';
  const rawCorrPref = Number(preferences.correlationPreference ?? -1);
  const correlationPreference = Number.isFinite(rawCorrPref)
    ? Math.max(-1, Math.min(1, rawCorrPref))
    : -1;
  const correlationWindow = preferences.correlationWindow || DEFAULT_CORRELATION_WINDOW;
  const matrixCells =
    correlationMatrices?.[correlationWindow]?.cells ||
    correlationMatrices?.[DEFAULT_CORRELATION_WINDOW]?.cells ||
    {};

  // Evaluate each candidate individually
  const evalMap = {};
  for (const cand of validCandidates) {
    const t = String(cand.ticker).toUpperCase();
    evalMap[t] = evaluateCandidateSetup(cand, manualChecklists?.[t] || {}, {
      swingTargetUsd,
      baseMaxPosPct,
      riskPerTradePct,
      activeHoldings: realActive,
    });
  }

  const combos = generateCombinations(validCandidates, slotsToFill);
  const activeTickers = realActive.map((t) => String(t.ticker || '').toUpperCase()).filter(Boolean);
  const activeSectorKeys = realActive.map((t) => normalizeSectorKey(t.sector)).filter(Boolean);

  // Use available pool if we have room; otherwise evaluate against a virtual slot budget so comparisons remain meaningful even when pool is full
  const planningPoolUsd = availablePoolUsd > 0 ? availablePoolUsd : swingTargetUsd;

  const scoredCombos = combos.map((combo) => {
    const tickers = combo.map((c) => String(c.ticker).toUpperCase());
    const evals = tickers.map((t) => evalMap[t]);

    // 1. Allocate capital across the K picks respecting each stock's Beta cap
    const baseSlotUsd = planningPoolUsd / slotsToFill;
    const allocUsdByTicker = {};
    for (let i = 0; i < combo.length; i += 1) {
      const t = tickers[i];
      allocUsdByTicker[t] = Math.min(baseSlotUsd, evals[i].betaMaxUsd);
    }

    // Redistribute leftover capital (from Beta-capped stocks) to picks with remaining Beta headroom
    for (let pass = 0; pass < 3; pass += 1) {
      const used = tickers.reduce((sum, t) => sum + allocUsdByTicker[t], 0);
      const leftover = Math.max(0, planningPoolUsd - used);
      if (leftover < 1) break;
      const eligible = tickers.filter((t) => evalMap[t].betaMaxUsd - allocUsdByTicker[t] > 1);
      if (eligible.length === 0) break;
      const share = leftover / eligible.length;
      for (const t of eligible) {
        const room = evalMap[t].betaMaxUsd - allocUsdByTicker[t];
        allocUsdByTicker[t] += Math.min(room, share);
      }
    }

    const comboDeployedUsd = tickers.reduce((sum, t) => sum + allocUsdByTicker[t], 0);
    const projectedPoolDeployedUsd = existingDeployedUsd + (availablePoolUsd > 0 ? comboDeployedUsd : 0);
    const projectedPoolDeployedPct =
      swingTargetUsd > 0
        ? Number(((Math.min(swingTargetUsd, availablePoolUsd > 0 ? projectedPoolDeployedUsd : comboDeployedUsd) / swingTargetUsd) * 100).toFixed(1))
        : 0;
    const utilizationPct =
      planningPoolUsd > 0 ? Math.min(100, (comboDeployedUsd / planningPoolUsd) * 100) : 0;

    // 2. Projected portfolio open stop risk & weighted swing beta
    const syntheticTrades = combo.map((c, idx) => {
      const t = tickers[idx];
      const allocBase = allocUsdByTicker[t];
      const fx = Number(c.fxRateToBase) > 0 ? Number(c.fxRateToBase) : 1;
      const allocNative = allocBase / fx;
      const entry = Number(c.currentPrice);
      const stopPct = evals[idx].betaStopPct;
      const stopPrice = entry * (1 - stopPct / 100);
      return {
        status: 'OPEN',
        is_demo: false,
        is_paper: false,
        remaining_shares: entry > 0 ? allocNative / entry : 0,
        entry_price: entry,
        stop_loss_price: stopPrice,
        beta_1y: evals[idx].beta1y,
        fx_rate_to_base: fx,
      };
    });

    const projectedRisk = calcPortfolioRiskExposure({
      activeTrades: [...realActive, ...syntheticTrades],
      swingTargetUsd,
      totalCapital,
      etfActualUsd,
      maxOpenRiskPct,
    });

    // 3. Setup Readiness Score (0-100)
    const avgReadinessScore =
      evals.reduce((sum, e) => sum + e.readinessScore, 0) / Math.max(1, evals.length);
    const bearishCount = evals.filter((e) => e.isBearish).length;
    const setupScore = Math.max(0, Math.min(100, avgReadinessScore - bearishCount * 22));

    // 4. Sector Diversification Score (0-100)
    const sectorCounts = new Map();
    for (const sk of activeSectorKeys) {
      sectorCounts.set(sk, (sectorCounts.get(sk) || 0) + 1);
    }
    let sectorConflicts = 0;
    const comboSectorKeys = new Set();
    for (const e of evals) {
      if (e.sectorKey) {
        comboSectorKeys.add(e.sectorKey);
        const existingCount = sectorCounts.get(e.sectorKey) || 0;
        if (existingCount > 0) sectorConflicts += 1;
        sectorCounts.set(e.sectorKey, existingCount + 1);
      }
    }
    const sectorScore = Math.max(0, 100 - sectorConflicts * 36);

    // 5. Pairwise Return Correlation Score (0-100) driven by correlationPreference (-1..+1)
    const pairCorrs = [];
    for (let i = 0; i < tickers.length; i += 1) {
      for (let j = i + 1; j < tickers.length; j += 1) {
        const r = getPairCorrelation(matrixCells, tickers[i], tickers[j]);
        if (r !== null) pairCorrs.push(r);
      }
      for (const openTicker of activeTickers) {
        if (openTicker === tickers[i]) continue;
        const r = getPairCorrelation(matrixCells, tickers[i], openTicker);
        if (r !== null) pairCorrs.push(r);
      }
    }

    const avgPairwiseCorr =
      pairCorrs.length > 0
        ? Number((pairCorrs.reduce((sum, v) => sum + v, 0) / pairCorrs.length).toFixed(2))
        : null;
    const maxPairwiseCorr =
      pairCorrs.length > 0 ? Number(Math.max(...pairCorrs).toFixed(2)) : null;

    let correlationScore = 50;
    if (avgPairwiseCorr !== null && Math.abs(correlationPreference) > 0.01) {
      if (correlationPreference < 0) {
        // Wants Uncorrelated: r <= 0 -> 100, r = 0.5 -> 50, r >= 0.9 -> 10
        const avgPart = Math.max(0, Math.min(100, (1 - Math.max(0, avgPairwiseCorr)) * 100));
        const maxPenalty = maxPairwiseCorr !== null && maxPairwiseCorr > 0.65 ? (maxPairwiseCorr - 0.65) * 60 : 0;
        correlationScore = Math.max(0, Math.min(100, avgPart - maxPenalty));
      } else {
        // Wants More Correlated: r >= 0.85 -> 100, r = 0.4 -> 62, r <= -0.2 -> 10
        correlationScore = Math.max(0, Math.min(100, ((avgPairwiseCorr + 0.25) / 1.05) * 100));
      }
    }

    // 6. Capital Utilization Score (0-100)
    const utilizationScore = Number(utilizationPct.toFixed(1));

    // 7. Risk / Gamma Fit Score (0-100)
    const avgGammaScore =
      evals.reduce((sum, e) => sum + e.gammaScore, 0) / Math.max(1, evals.length);
    const avgDdScore = evals.reduce((sum, e) => sum + e.ddScore, 0) / Math.max(1, evals.length);
    const swingBeta = projectedRisk.weightedSwingBeta;

    let riskFitScore = 70;
    if (riskProfile === 'risk_off') {
      // Favor lower Beta (<= 1.4), strong DD (>= 6), positive GEX support, and low open stop risk
      const betaScore = Math.max(10, Math.min(100, 100 - Math.max(0, swingBeta - 1.0) * 42));
      const riskHeadroom = Math.max(
        0,
        Math.min(100, (1 - projectedRisk.totalOpenRiskPct / Math.max(1, maxOpenRiskPct * 1.25)) * 100)
      );
      const ddBonus = avgDdScore >= 6 ? 10 : -12;
      riskFitScore = Math.max(
        0,
        Math.min(100, betaScore * 0.4 + avgGammaScore * 0.35 + riskHeadroom * 0.25 + ddBonus)
      );
    } else if (riskProfile === 'growth') {
      // Favor active swing volatility (Beta 1.4-2.4) while keeping open risk disciplined
      const betaScore =
        swingBeta < 1.1
          ? 35
          : swingBeta <= 2.4
          ? 70 + ((swingBeta - 1.1) / 1.3) * 30
          : Math.max(40, 100 - (swingBeta - 2.4) * 28);
      riskFitScore = Math.max(0, Math.min(100, betaScore * 0.65 + avgGammaScore * 0.35));
    } else {
      // Balanced: strategy sweet spot Beta 1.15 - 1.95 + healthy GEX support
      const distFromIdeal =
        swingBeta < 1.15 ? 1.15 - swingBeta : swingBeta > 1.95 ? swingBeta - 1.95 : 0;
      const betaScore = Math.max(25, 100 - distFromIdeal * 45);
      riskFitScore = Math.max(0, Math.min(100, betaScore * 0.6 + avgGammaScore * 0.4));
    }

    if (projectedRisk.openRiskExceeded) {
      riskFitScore = Math.max(0, riskFitScore - (riskProfile === 'risk_off' ? 28 : 16));
    }

    // Dynamic weighted composite score (0-100)
    const corrWeight = pairCorrs.length > 0 ? Math.abs(correlationPreference) * 0.22 : 0;
    const wSetup = 0.42;
    const wSector = diversifySectors ? 0.18 : 0.04;
    const wUtil = maxSwingPool ? 0.22 : 0.05;
    const wRisk = riskProfile === 'risk_off' ? 0.22 : 0.14;
    const wTotal = wSetup + wSector + corrWeight + wUtil + wRisk;

    const fitScore = Math.max(
      0,
      Math.min(
        100,
        Math.round(
          (setupScore * wSetup +
            sectorScore * wSector +
            correlationScore * corrWeight +
            utilizationScore * wUtil +
            riskFitScore * wRisk) /
            wTotal
        )
      )
    );

    // Human-readable rationale & warnings
    const reasons = [];
    const warnings = [];

    reasons.push(`Avg Readiness ${Math.round(avgReadinessScore)}/100`);
    if (avgPairwiseCorr !== null) {
      const corrLabel =
        avgPairwiseCorr >= 0.65
          ? 'moves together'
          : avgPairwiseCorr >= 0.35
          ? 'moderate co-movement'
          : avgPairwiseCorr >= -0.25
          ? 'independent'
          : 'inverse hedge';
      reasons.push(`Avg corr r = ${avgPairwiseCorr.toFixed(2)} (${corrLabel})`);
    }
    if (sectorConflicts === 0 && comboSectorKeys.size > 0) {
      reasons.push(
        `${comboSectorKeys.size} distinct ${comboSectorKeys.size === 1 ? 'sector' : 'sectors'}`
      );
    } else if (sectorConflicts > 0) {
      warnings.push(`${sectorConflicts} sector overlap${sectorConflicts > 1 ? 's' : ''}`);
    }
    reasons.push(`Deploys ${Math.round(utilizationPct)}% of open swing pool`);

    if (projectedRisk.openRiskExceeded) {
      warnings.push(
        `Combined open stop risk ${projectedRisk.totalOpenRiskPct}% exceeds ${maxOpenRiskPct}% cap`
      );
    }
    if (bearishCount > 0) {
      warnings.push('Contains Bearish Accumulation setup (DO NOT BUY rule)');
    }

    const allocations = combo.map((c, idx) => {
      const t = tickers[idx];
      const baseUsd = Math.round(allocUsdByTicker[t]);
      const fx = Number(c.fxRateToBase) > 0 ? Number(c.fxRateToBase) : 1;
      const nativeUsd = Math.round(baseUsd / fx);
      const pctOfPool = swingTargetUsd > 0 ? Number(((baseUsd / swingTargetUsd) * 100).toFixed(1)) : 0;
      return {
        ticker: t,
        recommendedBaseUsd: baseUsd,
        recommendedNativeUsd: nativeUsd,
        pctOfSwingPool: pctOfPool,
        betaStopPct: evals[idx].betaStopPct,
        betaMaxPct: evals[idx].betaMaxPct,
        readinessScore: evals[idx].readinessScore,
      };
    });

    return {
      id: tickers.join('+'),
      tickers,
      fitScore,
      avgReadinessScore: Math.round(avgReadinessScore),
      allocations,
      comboDeployedUsd: Math.round(comboDeployedUsd),
      utilizationPct: Math.round(utilizationPct),
      projectedPoolDeployedPct,
      projectedSwingBeta: projectedRisk.weightedSwingBeta,
      projectedOpenRiskPct: projectedRisk.totalOpenRiskPct,
      maxOpenRiskPct: projectedRisk.maxOpenRiskPct,
      openRiskExceeded: projectedRisk.openRiskExceeded,
      avgPairwiseCorr,
      maxPairwiseCorr,
      sectorConflicts,
      uniqueSectorCount: comboSectorKeys.size,
      avgGammaScore: Math.round(avgGammaScore),
      reasons,
      warnings,
    };
  });

  scoredCombos.sort((a, b) => {
    if (b.fitScore !== a.fitScore) return b.fitScore - a.fitScore;
    if (b.avgReadinessScore !== a.avgReadinessScore) return b.avgReadinessScore - a.avgReadinessScore;
    return b.utilizationPct - a.utilizationPct;
  });

  return {
    evaluations: evalMap,
    rankedCombos: scoredCombos,
    bestCombo: scoredCombos[0] || null,
    slotsToFill,
    remainingSlots,
    targetSimultaneousStocks,
  };
}
