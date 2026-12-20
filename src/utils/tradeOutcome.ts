export interface TradeTargetLike {
  level: number;
  label?: string;
  price?: number;
  expectedRoiPct?: number;
  hit?: boolean;
  hitAt?: number;
  hitAtMs?: number | null;
  hitRoiPct?: number;
}

export interface TradeLike {
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  leverageNum?: number;
  targets?: TradeTargetLike[];
  highestTpHit?: number;
  stoppedOut?: boolean;
  stoppedOutRoiPct?: number;
  status?: string;
  isClosedHistory?: boolean;
  closedRoiPct?: number;
}

export interface BestTpHitInfo {
  level: number;
  label: string;
  roiPct: number;
  price: number;
  hitAt?: number;
}

export type TradeOutcomeBucket = 'win10' | 'loss' | 'breakeven' | 'pending';

export interface TradeOutcomeClassification {
  bucket: TradeOutcomeBucket;
  isTenPercentWin: boolean;
  isStrictLoss: boolean;
  isBreakevenSmall: boolean;
  isPending: boolean;
  isStoppedOutRaw: boolean;
  hadRunnerStopOut: boolean;
  bestTpHit: BestTpHitInfo | null;
  displayRoiPct: number;
  badgeText: string;
  shortBadgeText: string;
}

export const TEN_PERCENT_ROI_THRESHOLD = 10.0;

/**
 * Computes leveraged ROI % for a given exit/target price relative to entry price.
 */
export function computeOutcomeRoiPct(
  direction: 'LONG' | 'SHORT',
  entryPrice: number,
  targetPrice: number,
  leverageNum = 1
): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(targetPrice) || targetPrice <= 0) {
    return 0;
  }
  const lev = Number.isFinite(leverageNum) && leverageNum > 0 ? leverageNum : 1;
  const move =
    direction === 'LONG'
      ? (targetPrice - entryPrice) / entryPrice
      : (entryPrice - targetPrice) / entryPrice;
  return move * lev * 100;
}

/**
 * Returns the highest-ROI TP target achieved by a trade, whether the remaining
 * runner later stopped out, hit breakeven, or is still running.
 */
export function getBestTpHit(trade: TradeLike): BestTpHitInfo | null {
  const targets = Array.isArray(trade.targets) ? trade.targets : [];
  const highestTpLevel = Number(trade.highestTpHit || 0);

  let hitTargets = targets.filter((t) => Boolean(t.hit));
  if (hitTargets.length === 0 && highestTpLevel >= 1) {
    hitTargets = targets.filter((t) => Number(t.level || 0) >= 1 && Number(t.level || 0) <= highestTpLevel);
  }

  if (hitTargets.length === 0) return null;

  let best: BestTpHitInfo | null = null;
  for (const t of hitTargets) {
    const level = Number(t.level || 1);
    const label = (t.label || `TP${level}`).toUpperCase();
    const price = Number(t.price || trade.entryPrice || 0);
    const roiPct = Number.isFinite(t.hitRoiPct)
      ? Number(t.hitRoiPct)
      : Number.isFinite(t.expectedRoiPct)
      ? Number(t.expectedRoiPct)
      : computeOutcomeRoiPct(trade.direction, trade.entryPrice, price, trade.leverageNum || 1);
    const hitAtRaw = t.hitAt ?? (t.hitAtMs !== null ? t.hitAtMs : undefined);
    const hitAt = Number.isFinite(hitAtRaw) ? Number(hitAtRaw) : undefined;

    if (!best || roiPct > best.roiPct || (roiPct === best.roiPct && level > best.level)) {
      best = { level, label, roiPct, price, hitAt };
    }
  }

  return best;
}

export function isTradeStoppedOutRaw(trade: TradeLike): boolean {
  return Boolean(trade.stoppedOut || trade.status === 'STOPPED OUT');
}

/**
 * Canonical "+10% ROI" Win Qualification Rule shared across Home, Portfolio,
 * History, Profile, and Analytics.
 *
 * A trade counts as a 10%+ ROI Win ONLY if:
 * 1) It hit at least one TP target with peak/realized ROI >= +10.0%
 *    (even if the remaining runner later hit SL or Breakeven), OR
 * 2) It closed (without a runner SL loss override) with final ROI >= +10.0%.
 */
export function isTenPercentWin(trade: TradeLike): boolean {
  const bestTpHit = getBestTpHit(trade);
  if (bestTpHit && bestTpHit.roiPct >= TEN_PERCENT_ROI_THRESHOLD) {
    return true;
  }

  const isStopped = isTradeStoppedOutRaw(trade);
  if (trade.isClosedHistory && !isStopped && Number.isFinite(trade.closedRoiPct)) {
    return Number(trade.closedRoiPct) >= TEN_PERCENT_ROI_THRESHOLD;
  }

  return false;
}

/**
 * Strictly classifies every trade into exactly one non-overlapping bucket:
 * - 'win10': Hit TP with ROI >= +10% (or closed >= +10%), even if runner later hit SL/BE
 * - 'loss': Hit SL without ever achieving a >= +10% TP hit, and closed negative
 * - 'breakeven': Closed between 0% and +9.99% ROI without reaching +10%
 * - 'pending': Open / monitoring trade not yet closed or qualified as a 10%+ win
 */
export function classifyTradeOutcome(trade: TradeLike): TradeOutcomeClassification {
  const bestTpHit = getBestTpHit(trade);
  const isStoppedOutRaw = isTradeStoppedOutRaw(trade);
  const win10 = isTenPercentWin(trade);

  if (win10) {
    const displayRoiPct =
      bestTpHit && bestTpHit.roiPct >= TEN_PERCENT_ROI_THRESHOLD
        ? bestTpHit.roiPct
        : Number(trade.closedRoiPct ?? bestTpHit?.roiPct ?? 0);
    const labelPrefix = bestTpHit ? `${bestTpHit.label} HIT` : 'CLOSED WIN';
    return {
      bucket: 'win10',
      isTenPercentWin: true,
      isStrictLoss: false,
      isBreakevenSmall: false,
      isPending: false,
      isStoppedOutRaw,
      hadRunnerStopOut: isStoppedOutRaw,
      bestTpHit,
      displayRoiPct,
      badgeText: `${labelPrefix} • +${displayRoiPct.toFixed(1)}% ROI`,
      shortBadgeText: `${labelPrefix} +${displayRoiPct.toFixed(1)}%`
    };
  }

  if (isStoppedOutRaw || trade.isClosedHistory) {
    const slFallbackRoi = -Math.abs(
      computeOutcomeRoiPct(trade.direction, trade.entryPrice, trade.stopLossPrice, trade.leverageNum || 1)
    );
    const resolvedClosedRoi = Number.isFinite(trade.closedRoiPct)
      ? Number(trade.closedRoiPct)
      : bestTpHit && !isStoppedOutRaw
      ? bestTpHit.roiPct
      : Number.isFinite(trade.stoppedOutRoiPct)
      ? Number(trade.stoppedOutRoiPct)
      : slFallbackRoi;

    if (resolvedClosedRoi >= 0 && resolvedClosedRoi < TEN_PERCENT_ROI_THRESHOLD) {
      const label = bestTpHit ? `${bestTpHit.label} HIT` : resolvedClosedRoi === 0 ? 'BREAKEVEN' : 'SMALL GAIN';
      return {
        bucket: 'breakeven',
        isTenPercentWin: false,
        isStrictLoss: false,
        isBreakevenSmall: true,
        isPending: false,
        isStoppedOutRaw,
        hadRunnerStopOut: isStoppedOutRaw,
        bestTpHit,
        displayRoiPct: resolvedClosedRoi,
        badgeText: `${label} • +${resolvedClosedRoi.toFixed(1)}% ROI`,
        shortBadgeText: `BE +${resolvedClosedRoi.toFixed(1)}%`
      };
    }

    return {
      bucket: 'loss',
      isTenPercentWin: false,
      isStrictLoss: true,
      isBreakevenSmall: false,
      isPending: false,
      isStoppedOutRaw,
      hadRunnerStopOut: false,
      bestTpHit,
      displayRoiPct: resolvedClosedRoi,
      badgeText: `STOPPED OUT • ${resolvedClosedRoi.toFixed(1)}% ROI`,
      shortBadgeText: 'STOPPED OUT'
    };
  }

  // Still open / monitoring (no SL hit, no >=10% TP hit yet)
  return {
    bucket: 'pending',
    isTenPercentWin: false,
    isStrictLoss: false,
    isBreakevenSmall: false,
    isPending: true,
    isStoppedOutRaw: false,
    hadRunnerStopOut: false,
    bestTpHit,
    displayRoiPct: bestTpHit?.roiPct ?? 0,
    badgeText: bestTpHit ? `${bestTpHit.label} HIT • +${bestTpHit.roiPct.toFixed(1)}% ROI` : 'MONITORING',
    shortBadgeText: bestTpHit ? `${bestTpHit.label} +${bestTpHit.roiPct.toFixed(1)}%` : 'MONITORING'
  };
}

export function computeDecidedWinRatePct(trades: TradeLike[]): {
  wins: number;
  losses: number;
  breakeven: number;
  pending: number;
  decided: number;
  winRatePct: number;
} {
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let pending = 0;

  for (const trade of trades) {
    const c = classifyTradeOutcome(trade);
    if (c.isTenPercentWin) wins += 1;
    else if (c.isStrictLoss) losses += 1;
    else if (c.isBreakevenSmall) breakeven += 1;
    else pending += 1;
  }

  const decided = wins + losses;
  const winRatePct = decided > 0 ? (wins / decided) * 100 : 0;
  return { wins, losses, breakeven, pending, decided, winRatePct };
}

export const DEFAULT_PORTFOLIO_TIMEZONE = 'Asia/Dhaka';

export function resolveSafeTimeZone(raw?: string | null): string {
  const candidate = (raw || '').trim() || DEFAULT_PORTFOLIO_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'UTC';
  }
}

export function getTimezoneDateKey(
  ms: number = Date.now(),
  timeZone: string = DEFAULT_PORTFOLIO_TIMEZONE
): string {
  const tz = resolveSafeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === 'year')?.value || '1970';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

/**
 * Returns the exact UTC epoch millisecond boundaries [startOfDayMs, endOfDayMs]
 * for the calendar day containing `nowMs` inside `timeZone` (default Asia/Dhaka +06:00).
 */
export function getTimezoneDayBoundsMs(
  nowMs: number = Date.now(),
  timeZone: string = DEFAULT_PORTFOLIO_TIMEZONE
): { dateKey: string; startOfDayMs: number; endOfDayMs: number; timeZone: string } {
  const tz = resolveSafeTimeZone(timeZone);
  const dateKey = getTimezoneDateKey(nowMs, tz);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(new Date(nowMs));

  const getNum = (t: string, fallback = 0) => Number(parts.find((p) => p.type === t)?.value ?? fallback);
  let hour = getNum('hour');
  if (hour === 24) hour = 0;
  const minute = getNum('minute');
  const second = getNum('second');
  const year = getNum('year', 1970);
  const month = getNum('month', 1);
  const day = getNum('day', 1);

  const tzWallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const nowFloorSec = Math.floor(nowMs / 1000) * 1000;
  const offsetMs = tzWallAsUtc - nowFloorSec;

  const startOfDayMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - offsetMs;
  const endOfDayMs = Date.UTC(year, month - 1, day, 23, 59, 59, 999) - offsetMs;

  return { dateKey, startOfDayMs, endOfDayMs, timeZone: tz };
}

/**
 * Formats a timestamp like "20 Dec 2026, 12:14:05 PM" in the configured timezone.
 */
export function formatLiveTimestamp(
  ms: number = Date.now(),
  timeZone: string = DEFAULT_PORTFOLIO_TIMEZONE
): string {
  const tz = resolveSafeTimeZone(timeZone);
  const d = new Date(ms);
  const datePart = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(d);
  const timePart = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(d);
  return `${datePart}, ${timePart}`;
}

export interface TimestampedTradeLike extends TradeLike {
  createdAtMs?: number;
  trackingStartedAtMs?: number;
  lastCheckedAtMs?: number;
  entryHitAt?: number;
  stoppedOutAt?: number;
  stoppedOutAtMs?: number;
}

export function getSignalLatestActivityMs(trade: TimestampedTradeLike): number {
  const targets = Array.isArray(trade.targets) ? trade.targets : [];
  const targetHits = targets.map((t) => Number(t.hitAtMs ?? t.hitAt ?? 0)).filter(Number.isFinite);
  return Math.max(
    0,
    Number(trade.createdAtMs || 0) || 0,
    Number(trade.trackingStartedAtMs || 0) || 0,
    Number(trade.lastCheckedAtMs || 0) || 0,
    Number(trade.entryHitAt || 0) || 0,
    Number(trade.stoppedOutAtMs || 0) || 0,
    Number(trade.stoppedOutAt || 0) || 0,
    ...targetHits
  );
}

/**
 * Returns true if the signal was created OR updated within [startOfDayMs, endOfDayMs].
 */
export function isSignalWithinDayBounds(
  trade: TimestampedTradeLike,
  startOfDayMs: number,
  endOfDayMs: number
): boolean {
  const created = Number(trade.createdAtMs || 0);
  if (Number.isFinite(created) && created >= startOfDayMs && created <= endOfDayMs) {
    return true;
  }
  const latest = getSignalLatestActivityMs(trade);
  return Number.isFinite(latest) && latest >= startOfDayMs && latest <= endOfDayMs;
}

/**
 * Classifies a trade for Today's Live Portfolio Summary into exactly one
 * non-overlapping bucket using both realized/TP outcomes and live mark price ROI.
 *
 * - 'win10': Canonical TP >= +10% win (or closed >= +10%), OR open trade with live ROI >= +10%
 * - 'loss': Strict SL loss without >= +10% TP win, OR open trade with live ROI < 0%
 * - 'breakeven': Closed between 0% and +9.99% ROI without reaching +10%
 * - 'pending': Open/monitoring trade with live ROI between 0% and +9.99% (or awaiting price tick)
 */
export function classifyTodayLiveTrade(
  trade: TradeLike,
  livePrice?: number | null
): {
  bucket: TradeOutcomeBucket;
  liveRoiPct: number | null;
  outcome: TradeOutcomeClassification;
} {
  const outcome = classifyTradeOutcome(trade);
  const validLive = Number.isFinite(livePrice) && Number(livePrice) > 0 ? Number(livePrice) : null;
  const liveRoiPct =
    validLive !== null
      ? computeOutcomeRoiPct(trade.direction, trade.entryPrice, validLive, trade.leverageNum || 1)
      : null;

  if (outcome.isTenPercentWin) {
    return { bucket: 'win10', liveRoiPct, outcome };
  }
  if (outcome.isStrictLoss) {
    return { bucket: 'loss', liveRoiPct, outcome };
  }
  if (outcome.isBreakevenSmall) {
    return { bucket: 'breakeven', liveRoiPct, outcome };
  }

  // Open / monitoring trade: classify dynamically by real-time mark ROI vs entry price
  if (liveRoiPct !== null) {
    if (liveRoiPct >= TEN_PERCENT_ROI_THRESHOLD) {
      return { bucket: 'win10', liveRoiPct, outcome };
    }
    if (liveRoiPct < 0) {
      return { bucket: 'loss', liveRoiPct, outcome };
    }
  }

  return { bucket: 'pending', liveRoiPct, outcome };
}
