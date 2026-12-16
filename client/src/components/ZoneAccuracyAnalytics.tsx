import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { Crosshair, Target } from 'lucide-react';
import {
  calcZonePredictionAccuracy,
  formatDateEu,
  formatPct,
  formatPrice,
  type BounceReboundPoint,
  type L3ReboundPoint,
  type TpZoneKey,
  type TpZonePoint,
} from '../lib/strategy';
import type { Trade } from '../types/trading';

interface ZoneAccuracyAnalyticsProps {
  trades: Trade[];
  closedTrades: Trade[];
}

const TOOLTIP_STYLE = {
  backgroundColor: 'var(--tooltip-bg)',
  border: '1px solid var(--tooltip-border)',
  borderRadius: '10px',
  fontSize: '12px',
  color: 'var(--tooltip-text)',
  boxShadow: 'var(--tooltip-shadow)',
};

function TpScatterTooltip({
  active,
  payload,
  zoneLabel,
}: {
  active?: boolean;
  payload?: Array<{ payload?: TpZonePoint }>;
  zoneLabel: string;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const d = payload[0].payload;
  return (
    <div style={TOOLTIP_STYLE} className="px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold text-[#F5F5F7]">{d.ticker}</span>
        <span className="text-[10px] text-[#8E8E93]">{formatDateEu(d.exitDate)}</span>
      </div>
      <div className="mt-1.5 space-y-1 text-[11px] tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Entry → {zoneLabel}:</span>
          <span className="text-[#D4D4D8]">
            {formatPrice(d.entryPrice, d.currency)} → {formatPrice(d.targetPrice, d.currency)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Best / Exit Price:</span>
          <span className="text-[#F5F5F7]">{formatPrice(d.exitPrice, d.currency)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Predicted Upside:</span>
          <span className="text-[#60A5FA]">{formatPct(d.predictedUpsidePct, true)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Actual Return:</span>
          <span
            className={`font-semibold ${
              d.actualReturnPct >= 0 ? 'text-[#30D158]' : 'text-[#FF453A]'
            }`}
          >
            {formatPct(d.actualReturnPct, true)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Target Capture:</span>
          <span className={d.hit ? 'font-semibold text-[#30D158]' : 'text-[#D4D4D8]'}>
            {d.capturePct.toFixed(1)}% {d.hit ? '· Hit' : ''}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Exit Reason:</span>
          <span className="text-[#A1A1AA]">{d.exitReason}</span>
        </div>
      </div>
    </div>
  );
}

function L3BarTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: L3ReboundPoint }>;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const d = payload[0].payload;
  return (
    <div style={TOOLTIP_STYLE} className="px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold text-[#F5F5F7]">{d.ticker}</span>
        <span className="text-[10px] text-[#8E8E93]">{formatDateEu(d.entryDate)}</span>
      </div>
      <div className="mt-1.5 space-y-1 text-[11px] tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Predicted L3:</span>
          <span className="text-[#D4D4D8]">{formatPrice(d.l3Price, d.currency)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Actual Local Low:</span>
          <span className="text-[#F5F5F7]">{formatPrice(d.localLowPrice, d.currency)}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">L3 Miss:</span>
          <span
            className={`font-semibold ${
              d.bucket === 'nailed'
                ? 'text-[#30D158]'
                : d.bucket === 'early'
                ? 'text-[#E5B84B]'
                : 'text-[#FF453A]'
            }`}
          >
            {formatPct(d.errorPct, true)}{' '}
            {d.bucket === 'nailed'
              ? '(Spot on)'
              : d.bucket === 'early'
              ? '(Bounced early)'
              : '(Dipped below L3)'}
          </span>
        </div>
      </div>
    </div>
  );
}

function BounceBarTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: BounceReboundPoint }>;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const d = payload[0].payload;
  return (
    <div style={TOOLTIP_STYLE} className="px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold text-[#F5F5F7]">{d.ticker}</span>
        <span className="text-[10px] text-[#8E8E93]">{formatDateEu(d.entryDate)}</span>
      </div>
      <div className="mt-1.5 space-y-1 text-[11px] tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Local Low → Entry:</span>
          <span className="text-[#D4D4D8]">
            {formatPrice(d.localLowPrice, d.currency)} → {formatPrice(d.entryPrice, d.currency)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#8E8E93]">Entry Bounce:</span>
          <span
            className={`font-semibold ${
              d.bucket === 'sweet_spot'
                ? 'text-[#30D158]'
                : d.bucket === 'early'
                ? 'text-[#FF453A]'
                : 'text-[#E5B84B]'
            }`}
          >
            {formatPct(d.bouncePct, true)}{' '}
            {d.bucket === 'sweet_spot'
              ? '(Sweet spot 5–9%)'
              : d.bucket === 'early'
              ? '(< +5% rule)'
              : '(Chased > 9%)'}
          </span>
        </div>
      </div>
    </div>
  );
}

export function ZoneAccuracyAnalytics({ trades, closedTrades }: ZoneAccuracyAnalyticsProps) {
  const accuracy = useMemo(
    () => calcZonePredictionAccuracy(trades, closedTrades),
    [trades, closedTrades]
  );

  const [selectedTpZone, setSelectedTpZone] = useState<TpZoneKey>('safe');
  const [reboundMode, setReboundMode] = useState<'l3' | 'bounce'>('l3');

  useEffect(() => {
    if (accuracy.tpZones[selectedTpZone]?.count > 0) return;
    if (accuracy.tpZones.safe.count > 0) setSelectedTpZone('safe');
    else if (accuracy.tpZones.poc.count > 0) setSelectedTpZone('poc');
    else if (accuracy.tpZones.max.count > 0) setSelectedTpZone('max');
  }, [accuracy.tpZones, selectedTpZone]);

  useEffect(() => {
    if (reboundMode === 'l3' && accuracy.rebound.l3.count === 0 && accuracy.rebound.bounce.count > 0) {
      setReboundMode('bounce');
    }
  }, [accuracy.rebound.l3.count, accuracy.rebound.bounce.count, reboundMode]);

  const activeZone = accuracy.tpZones[selectedTpZone];

  const scatterGroups = useMemo(() => {
    const hit: TpZonePoint[] = [];
    const partial: TpZonePoint[] = [];
    const loss: TpZonePoint[] = [];
    for (const pt of activeZone.points) {
      if (pt.statusBucket === 'hit') hit.push(pt);
      else if (pt.statusBucket === 'partial') partial.push(pt);
      else loss.push(pt);
    }
    return { hit, partial, loss };
  }, [activeZone.points]);

  const scatterDomains = useMemo(() => {
    const pts = activeZone.points;
    if (pts.length === 0) {
      return { xMax: 30, yMin: -10, yMax: 30, diagMax: 30 };
    }
    const maxPred = Math.max(...pts.map((p) => p.predictedUpsidePct), 10);
    const maxAct = Math.max(...pts.map((p) => p.actualReturnPct), 10);
    const minAct = Math.min(...pts.map((p) => p.actualReturnPct), 0);
    const xMax = Math.ceil(maxPred * 1.15);
    const yMax = Math.ceil(Math.max(maxAct, maxPred) * 1.15);
    const yMin = minAct < 0 ? Math.floor(minAct * 1.15) : 0;
    const diagMax = Math.min(xMax, yMax);
    return { xMax, yMin, yMax, diagMax };
  }, [activeZone.points]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Left: TP Zone Prediction Accuracy */}
      <div className="glass-panel rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Target className="h-4 w-4 text-[#30D158]" />
            <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
              TP Zone Prediction Accuracy
            </h3>
          </div>
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5 text-[11px]">
            {(
              [
                ['safe', 'TP Safe'],
                ['max', 'TP Max'],
                ['poc', 'VRVP POC'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedTpZone(key)}
                className={`rounded-md px-2 py-0.5 transition-colors ${
                  selectedTpZone === key
                    ? 'bg-white/[0.12] font-medium text-[#F5F5F7]'
                    : 'text-[#8E8E93] hover:text-[#D4D4D8]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-1 text-xs text-[#8E8E93]">
          Predicted upside vs actual return — dots on or above the blue dashed line reached your {activeZone.label} zone.
        </p>

        {/* 4-stat summary strip */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 tabular-nums">
          <div className="glass-subcard rounded-lg px-2.5 py-2">
            <div className="text-[10px] text-[#8E8E93]">VRVP POC Hit</div>
            <div className="mt-0.5 text-sm font-semibold text-[#F5F5F7]">
              {accuracy.tpZones.poc.hitRatePct !== null
                ? `${accuracy.tpZones.poc.hitRatePct}%`
                : '—'}
            </div>
            <div className="text-[10px] text-[#636366]">
              {accuracy.tpZones.poc.hitCount}/{accuracy.tpZones.poc.count} trades
            </div>
          </div>
          <div className="glass-subcard rounded-lg px-2.5 py-2">
            <div className="text-[10px] text-[#8E8E93]">TP Safe Hit</div>
            <div className="mt-0.5 text-sm font-semibold text-[#30D158]">
              {accuracy.tpZones.safe.hitRatePct !== null
                ? `${accuracy.tpZones.safe.hitRatePct}%`
                : '—'}
            </div>
            <div className="text-[10px] text-[#636366]">
              {accuracy.tpZones.safe.hitCount}/{accuracy.tpZones.safe.count} trades
            </div>
          </div>
          <div className="glass-subcard rounded-lg px-2.5 py-2">
            <div className="text-[10px] text-[#8E8E93]">TP Max Hit</div>
            <div className="mt-0.5 text-sm font-semibold text-[#D4D4D8]">
              {accuracy.tpZones.max.hitRatePct !== null
                ? `${accuracy.tpZones.max.hitRatePct}%`
                : '—'}
            </div>
            <div className="text-[10px] text-[#636366]">
              {accuracy.tpZones.max.hitCount}/{accuracy.tpZones.max.count} trades
            </div>
          </div>
          <div className="glass-subcard rounded-lg px-2.5 py-2">
            <div className="text-[10px] text-[#8E8E93]">Avg Capture · IC</div>
            <div className="mt-0.5 text-sm font-semibold text-[#60A5FA]">
              {activeZone.avgCapturePct !== null ? `${activeZone.avgCapturePct}%` : '—'}
            </div>
            <div className="text-[10px] text-[#636366]">
              {activeZone.forecastIc !== null
                ? `IC ${activeZone.forecastIc >= 0 ? '+' : ''}${activeZone.forecastIc.toFixed(2)}`
                : 'Need 3+ trades'}
            </div>
          </div>
        </div>

        <div className="mt-3 h-56 w-full">
          {activeZone.count === 0 ? (
            <div className="glass-subcard flex h-full items-center justify-center rounded-lg px-4 text-center text-xs text-[#8E8E93]">
              Close trades with {activeZone.label} logged to graph how closely exits reach your target zones.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  dataKey="predictedUpsidePct"
                  name="Predicted Upside %"
                  domain={[0, scatterDomains.xMax]}
                  stroke="#8E8E93"
                  fontSize={11}
                  tickFormatter={(v: number) => `+${v}%`}
                />
                <YAxis
                  type="number"
                  dataKey="actualReturnPct"
                  name="Actual Return %"
                  domain={[scatterDomains.yMin, scatterDomains.yMax]}
                  stroke="#8E8E93"
                  fontSize={11}
                  tickFormatter={(v: number) => `${v >= 0 ? '+' : ''}${v}%`}
                />
                <ZAxis range={[85, 85]} />
                <Tooltip
                  content={<TpScatterTooltip zoneLabel={activeZone.label} />}
                  cursor={{ stroke: 'rgba(255, 255, 255, 0.2)', strokeDasharray: '3 3' }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.16)" />
                <ReferenceLine
                  segment={[
                    { x: 0, y: 0 },
                    { x: scatterDomains.diagMax, y: scatterDomains.diagMax },
                  ]}
                  stroke="#60A5FA"
                  strokeDasharray="4 4"
                />
                <Scatter name="Hit Target" data={scatterGroups.hit} fill="#30D158" />
                <Scatter name="Profit Below TP" data={scatterGroups.partial} fill="#E5B84B" />
                <Scatter name="Loss / Stopped" data={scatterGroups.loss} fill="#FF453A" />
              </ScatterChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Right: Rebound Zone & Bounce Timing Accuracy */}
      <div className="glass-panel rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Crosshair className="h-4 w-4 text-[#60A5FA]" />
            <h3 className="text-sm font-semibold tracking-tight text-[#F5F5F7]">
              Rebound Zone &amp; Bounce Accuracy
            </h3>
          </div>
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setReboundMode('l3')}
              className={`rounded-md px-2 py-0.5 transition-colors ${
                reboundMode === 'l3'
                  ? 'bg-white/[0.12] font-medium text-[#F5F5F7]'
                  : 'text-[#8E8E93] hover:text-[#D4D4D8]'
              }`}
            >
              L3 vs Low
            </button>
            <button
              type="button"
              onClick={() => setReboundMode('bounce')}
              className={`rounded-md px-2 py-0.5 transition-colors ${
                reboundMode === 'bounce'
                  ? 'bg-white/[0.12] font-medium text-[#F5F5F7]'
                  : 'text-[#8E8E93] hover:text-[#D4D4D8]'
              }`}
            >
              Entry Bounce (+5%)
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs text-[#8E8E93]">
          {reboundMode === 'l3'
            ? 'How close the real bearish low landed to your L1→L2→L3 buy zone (±3% green band = spot on).'
            : 'Entry bounce off the local low — green bars (5–9%) nailed the +5% reversal confirmation without chasing.'}
        </p>

        {reboundMode === 'l3' ? (
          <>
            <div className="mt-3 grid grid-cols-3 gap-2 tabular-nums">
              <div className="glass-subcard rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-[#8E8E93]">Within ±3% of L3</div>
                <div className="mt-0.5 text-sm font-semibold text-[#30D158]">
                  {accuracy.rebound.l3.within3PctRate !== null
                    ? `${accuracy.rebound.l3.within3PctRate}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[#636366]">
                  {accuracy.rebound.l3.within3PctCount}/{accuracy.rebound.l3.count} setups
                </div>
              </div>
              <div className="glass-subcard rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-[#8E8E93]">Avg Miss Distance</div>
                <div className="mt-0.5 text-sm font-semibold text-[#F5F5F7]">
                  {accuracy.rebound.l3.avgAbsErrorPct !== null
                    ? `±${accuracy.rebound.l3.avgAbsErrorPct}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[#636366]">Absolute gap to L3</div>
              </div>
              <div className="glass-subcard rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-[#8E8E93]">Trendline Bias</div>
                <div className="mt-0.5 truncate text-sm font-semibold text-[#D4D4D8]">
                  {accuracy.rebound.l3.biasLabel}
                </div>
                <div className="text-[10px] text-[#636366]">
                  {accuracy.rebound.l3.avgBiasPct !== null
                    ? `Avg ${formatPct(accuracy.rebound.l3.avgBiasPct, true)}`
                    : 'Need L3 + Low'}
                </div>
              </div>
            </div>

            <div className="mt-3 h-56 w-full">
              {accuracy.rebound.l3.count === 0 ? (
                <div className="glass-subcard flex h-full items-center justify-center rounded-lg px-4 text-center text-xs text-[#8E8E93]">
                  Log both <strong className="mx-1 text-[#D4D4D8]">L3 Target</strong> (under + Log L1/H1/L2/H2/L3 prices) and <strong className="mx-1 text-[#D4D4D8]">Local Bearish Low</strong> on trades to measure L3 rebound accuracy.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={accuracy.rebound.l3.points}>
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                    <XAxis dataKey="label" stroke="#8E8E93" fontSize={11} />
                    <YAxis
                      stroke="#8E8E93"
                      fontSize={11}
                      tickFormatter={(v: number) => `${v >= 0 ? '+' : ''}${v}%`}
                    />
                    <Tooltip
                      content={<L3BarTooltip />}
                      cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                    />
                    <ReferenceLine y={0} stroke="rgba(255,255,255,0.28)" />
                    <ReferenceLine y={3} stroke="#30D158" strokeDasharray="3 3" strokeOpacity={0.45} />
                    <ReferenceLine y={-3} stroke="#30D158" strokeDasharray="3 3" strokeOpacity={0.45} />
                    <Bar dataKey="errorPct" name="Low vs L3 (%)" radius={[4, 4, 0, 0]}>
                      {accuracy.rebound.l3.points.map((pt) => (
                        <Cell
                          key={pt.id}
                          fill={
                            pt.bucket === 'nailed'
                              ? '#30D158'
                              : pt.bucket === 'early'
                              ? '#E5B84B'
                              : '#FF453A'
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-3 gap-2 tabular-nums">
              <div className="glass-subcard rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-[#8E8E93]">+5% Rule Met</div>
                <div className="mt-0.5 text-sm font-semibold text-[#30D158]">
                  {accuracy.rebound.bounce.confirmedRatePct !== null
                    ? `${accuracy.rebound.bounce.confirmedRatePct}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[#636366]">
                  {accuracy.rebound.bounce.confirmedCount}/{accuracy.rebound.bounce.count} trades
                </div>
              </div>
              <div className="glass-subcard rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-[#8E8E93]">Sweet Spot (5–9%)</div>
                <div className="mt-0.5 text-sm font-semibold text-[#F5F5F7]">
                  {accuracy.rebound.bounce.sweetSpotRatePct !== null
                    ? `${accuracy.rebound.bounce.sweetSpotRatePct}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[#636366]">
                  {accuracy.rebound.bounce.sweetSpotCount} crisp entries
                </div>
              </div>
              <div className="glass-subcard rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-[#8E8E93]">Avg Entry Bounce</div>
                <div className="mt-0.5 text-sm font-semibold text-[#D4D4D8]">
                  {accuracy.rebound.bounce.avgBouncePct !== null
                    ? formatPct(accuracy.rebound.bounce.avgBouncePct, true)
                    : '—'}
                </div>
                <div className="text-[10px] text-[#636366]">Off local low</div>
              </div>
            </div>

            <div className="mt-3 h-56 w-full">
              {accuracy.rebound.bounce.count === 0 ? (
                <div className="glass-subcard flex h-full items-center justify-center rounded-lg px-4 text-center text-xs text-[#8E8E93]">
                  Log <strong className="mx-1 text-[#D4D4D8]">Local Bearish Low</strong> on your setups to track +5% reversal entry discipline.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={accuracy.rebound.bounce.points}>
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
                    <XAxis dataKey="label" stroke="#8E8E93" fontSize={11} />
                    <YAxis
                      stroke="#8E8E93"
                      fontSize={11}
                      tickFormatter={(v: number) => `+${v}%`}
                    />
                    <Tooltip
                      content={<BounceBarTooltip />}
                      cursor={{ fill: 'rgba(255, 255, 255, 0.03)' }}
                    />
                    <ReferenceLine y={5} stroke="#30D158" strokeDasharray="4 4" />
                    <ReferenceLine y={9} stroke="#E5B84B" strokeDasharray="3 3" strokeOpacity={0.55} />
                    <Bar dataKey="bouncePct" name="Entry Bounce (%)" radius={[4, 4, 0, 0]}>
                      {accuracy.rebound.bounce.points.map((pt) => (
                        <Cell
                          key={pt.id}
                          fill={
                            pt.bucket === 'sweet_spot'
                              ? '#30D158'
                              : pt.bucket === 'early'
                              ? '#FF453A'
                              : '#E5B84B'
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
