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
  status_label?: string;
  sl_hit?: boolean;
  isClosedHistory?: boolean;
  closedRoiPct?: number;
  roi_pct?: number;
  net_roi_pct?: number;
  summary_bucket?: 'PENDING' | 'ROI_10_PLUS' | 'ROI_5_PLUS' | 'BE_LOCK' | 'LOSS' | 'SL_5_NET' | 'SL_8_NET' | string;
  summaryBucket?: 'PENDING' | 'ROI_10_PLUS' | 'ROI_5_PLUS' | 'BE_LOCK' | 'LOSS' | 'SL_5_NET' | 'SL_8_NET' | string;
  hit_10_pct_roi?: boolean;
  hit10PctRoi?: boolean;
  sl_hit_before_10?: boolean;
  slHitBefore10?: boolean;
  lockedStatus?: 'WIN_10_ROI' | 'LOSS_SL';
  locked_status?: 'WIN_10_ROI' | 'LOSS_SL';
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

export const TEN_PERCENT_ROI_THRESHOLD = 5.5;
export const BE_TRIGGER_ROI_THRESHOLD = 3.2;
export const BE_LOCK_ROI_PCT = 0.2;
export const ROUND_TRIP_FEE_RATE = 0.001; // ~0.10% of notional round-trip trading fees
export const MAX_ACTIVE_TRADES = 0; // 0 = Unlimited simultaneous active trades

export function formatActiveCapLabel(cap?: number | null): string {
  return Number.isFinite(cap) && Number(cap) > 0 ? String(Math.round(Number(cap))) : 'Unlimited';
}

/**
 * Computes fee-adjusted NET leveraged ROI % for a given exit/target price relative to entry price.
 * Formula: ((priceMoveFraction - 0.001) * leverage * 100)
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
  const netMove = move - ROUND_TRIP_FEE_RATE;
  return netMove * lev * 100;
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
  const statusUpper = String(trade.status || '').toUpperCase();
  const statusLabelUpper = String(trade.status_label || '').toUpperCase();
  const bucketUpper = String(trade.summary_bucket || trade.summaryBucket || '').toUpperCase();
  if (bucketUpper === 'BE_LOCK' || bucketUpper === 'BREAKEVEN') {
    return false;
  }
  return Boolean(
    trade.stoppedOut ||
      trade.sl_hit ||
      bucketUpper === 'SL_5_NET' ||
      bucketUpper === 'SL_8_NET' ||
      statusUpper === 'STOPPED OUT' ||
      statusUpper === 'SL HIT' ||
      statusLabelUpper === 'SL HIT' ||
      statusLabelUpper === 'STOPPED OUT'
  );
}

/**
 * Canonical Target Win Qualification Rule (+5.5% Net ROI core, backward compatible
 * with historical ROI_10_PLUS records) shared across Home, Portfolio, History, and Analytics.
 */
export function isTenPercentWin(trade: TradeLike): boolean {
  const bucketUpper = String(trade.summary_bucket || trade.summaryBucket || '').toUpperCase();
  // Explicit authoritative ROI_10_PLUS / ROI_5_PLUS / hit_10_pct_roi always wins
  if (
    trade.hit_10_pct_roi === true ||
    trade.hit10PctRoi === true ||
    bucketUpper === 'ROI_10_PLUS' ||
    bucketUpper === 'ROI_5_PLUS'
  ) {
    return true;
  }

  // Authoritative SL_5_NET / SL_8_NET / LOSS / BE_LOCK / sl_hit_before_10 never count as target win
  const lockedNonWin =
    bucketUpper === 'SL_5_NET' ||
    bucketUpper === 'SL_8_NET' ||
    bucketUpper === 'LOSS' ||
    bucketUpper === 'BE_LOCK' ||
    bucketUpper === 'BREAKEVEN' ||
    trade.sl_hit_before_10 === true ||
    trade.slHitBefore10 === true ||
    trade.lockedStatus === 'LOSS_SL' ||
    trade.locked_status === 'LOSS_SL';
  if (lockedNonWin) {
    return false;
  }

  const netRoiVal = Number(trade.net_roi_pct ?? trade.roi_pct ?? trade.closedRoiPct ?? NaN);
  if (Number.isFinite(netRoiVal) && netRoiVal >= TEN_PERCENT_ROI_THRESHOLD) {
    return true;
  }

  const isStopped = isTradeStoppedOutRaw(trade);
  if (isStopped) {
    return false;
  }

  const bestTpHit = getBestTpHit(trade);
  if (bestTpHit && bestTpHit.roiPct >= TEN_PERCENT_ROI_THRESHOLD) {
    return true;
  }

  if (trade.isClosedHistory && Number.isFinite(trade.closedRoiPct)) {
    return Number(trade.closedRoiPct) >= TEN_PERCENT_ROI_THRESHOLD;
  }

  return false;
}

/**
 * Strictly classifies every trade into exactly one non-overlapping bucket:
 * - 'win10': Hit net ROI >= +10% or CLOSED with summary_bucket='ROI_10_PLUS'
 * - 'loss': Hit SL without ever achieving a >= +10% net ROI win
 * - 'breakeven': Closed between 0% and +9.99% net ROI without reaching +10%
 * - 'pending': Open / monitoring trade not yet closed or qualified as a +10% net win
 */
export function classifyTradeOutcome(trade: TradeLike): TradeOutcomeClassification {
  const bestTpHit = getBestTpHit(trade);
  const isStoppedOutRaw = isTradeStoppedOutRaw(trade);
  const win10 = isTenPercentWin(trade);

  const bucketUpper = String(trade.summary_bucket || trade.summaryBucket || '').toUpperCase();

  if (bucketUpper === 'BE_LOCK' || bucketUpper === 'BREAKEVEN') {
    const beRoi = Number(trade.net_roi_pct ?? trade.roi_pct ?? trade.closedRoiPct ?? BE_LOCK_ROI_PCT);
    const displayBe = Number.isFinite(beRoi) && beRoi >= 0 ? beRoi : BE_LOCK_ROI_PCT;
    return {
      bucket: 'breakeven',
      isTenPercentWin: false,
      isStrictLoss: false,
      isBreakevenSmall: true,
      isPending: false,
      isStoppedOutRaw: false,
      hadRunnerStopOut: false,
      bestTpHit,
      displayRoiPct: displayBe,
      badgeText: `BE LOCK • +${displayBe.toFixed(1)}% NET`,
      shortBadgeText: `BE +${displayBe.toFixed(1)}%`
    };
  }

  if (win10) {
    const netRoiVal = Number(trade.net_roi_pct ?? trade.roi_pct ?? trade.closedRoiPct ?? NaN);
    const displayRoiPct =
      Number.isFinite(netRoiVal) && netRoiVal >= TEN_PERCENT_ROI_THRESHOLD
        ? netRoiVal
        : bestTpHit && bestTpHit.roiPct >= TEN_PERCENT_ROI_THRESHOLD
        ? bestTpHit.roiPct
        : Number(trade.closedRoiPct ?? bestTpHit?.roiPct ?? TEN_PERCENT_ROI_THRESHOLD);
    const labelPrefix = bestTpHit ? `${bestTpHit.label} HIT` : '+5.5% NET PROFIT';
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
      badgeText: `${labelPrefix} • +${displayRoiPct.toFixed(1)}% NET`,
      shortBadgeText: `+${displayRoiPct.toFixed(1)}% NET`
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
      const label = bestTpHit ? `${bestTpHit.label} HIT` : resolvedClosedRoi === 0 ? 'BREAKEVEN' : 'BE LOCK';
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
 * Canonical YYYY-MM-DD date key strictly in Asia/Dhaka (+06:00) shared across all tabs.
 */
export function getDhakaDateKey(ms: number = Date.now()): string {
  return getTimezoneDateKey(ms, DEFAULT_PORTFOLIO_TIMEZONE);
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

export type LockedOutcomeStatus = 'WIN_10_ROI' | 'LOSS_SL' | 'PENDING';

export interface TimestampedTradeLike extends TradeLike {
  createdAtMs?: number;
  createdAt?: string | number;
  created_at?: string | number;
  generatedAtMs?: number;
  trackingStartedAtMs?: number;
  lastCheckedAtMs?: number;
  entryHitAt?: number;
  stoppedOutAt?: number;
  stoppedOutAtMs?: number;
  highestPriceSinceSignal?: number;
  lowestPriceSinceSignal?: number;
  lockedStatus?: 'WIN_10_ROI' | 'LOSS_SL';
  locked_status?: 'WIN_10_ROI' | 'LOSS_SL';
  lockedAtMs?: number;
  lockedPrice?: number;
  lockedRoiPct?: number;
  date_key?: string;
  dateKey?: string;
  hit_10_pct_roi?: boolean;
  hit10PctRoi?: boolean;
  hit_10_pct_at?: string | null;
  hit10PctAt?: string | null;
  sl_hit_before_10?: boolean;
  slHitBefore10?: boolean;
  summary_bucket?: 'PENDING' | 'ROI_10_PLUS' | 'ROI_5_PLUS' | 'BE_LOCK' | 'LOSS' | 'SL_5_NET' | 'SL_8_NET' | string;
  summaryBucket?: 'PENDING' | 'ROI_10_PLUS' | 'ROI_5_PLUS' | 'BE_LOCK' | 'LOSS' | 'SL_5_NET' | 'SL_8_NET' | string;
  sl_after_10?: boolean;
  slAfter10?: boolean;
}

export function resolveSignalCreatedAtMs(trade: TimestampedTradeLike): number {
  const candidates = [
    trade.createdAtMs,
    trade.generatedAtMs,
    trade.createdAt,
    trade.created_at
  ];
  for (const raw of candidates) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw < 1e12 ? raw * 1000 : raw;
    }
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

export function getSignalLatestActivityMs(trade: TimestampedTradeLike): number {
  const targets = Array.isArray(trade.targets) ? trade.targets : [];
  const targetHits = targets.map((t) => Number(t.hitAtMs ?? t.hitAt ?? 0)).filter(Number.isFinite);
  return Math.max(
    0,
    resolveSignalCreatedAtMs(trade),
    Number(trade.trackingStartedAtMs || 0) || 0,
    Number(trade.lastCheckedAtMs || 0) || 0,
    Number(trade.entryHitAt || 0) || 0,
    Number(trade.stoppedOutAtMs || 0) || 0,
    Number(trade.stoppedOutAt || 0) || 0,
    ...targetHits
  );
}

/**
 * Returns true ONLY if the signal's generation timestamp (`createdAt` / `createdAtMs`)
 * falls strictly within [startOfDayMs, endOfDayMs] (00:00:00.000 to 23:59:59.999 BST UTC+6).
 * Signals generated on previous days are NEVER leaked into today's counts even if updated today.
 */
export function isSignalWithinDayBounds(
  trade: TimestampedTradeLike,
  startOfDayMs: number,
  endOfDayMs: number
): boolean {
  const rawDateKey = typeof trade.date_key === 'string' && trade.date_key.trim()
    ? trade.date_key.trim()
    : typeof trade.dateKey === 'string' && trade.dateKey.trim()
    ? trade.dateKey.trim()
    : null;
  if (rawDateKey) {
    const midDayKey = getTimezoneDateKey(
      startOfDayMs + Math.floor((endOfDayMs - startOfDayMs) / 2),
      DEFAULT_PORTFOLIO_TIMEZONE
    );
    if (rawDateKey === midDayKey) return true;
  }
  const created = resolveSignalCreatedAtMs(trade);
  return Number.isFinite(created) && created > 0 && created >= startOfDayMs && created <= endOfDayMs;
}

/**
 * Returns true ONLY if the signal's generation timestamp (`createdAt`) matches `dateKey`
 * in `timeZone` (default `Asia/Dhaka`, BST UTC+6).
 */
export function isSignalCreatedOnDateKey(
  trade: TimestampedTradeLike,
  dateKey: string,
  timeZone: string = DEFAULT_PORTFOLIO_TIMEZONE
): boolean {
  const created = resolveSignalCreatedAtMs(trade);
  if (!Number.isFinite(created) || created <= 0) return false;
  return getTimezoneDateKey(created, timeZone) === dateKey;
}

/**
 * Exact fee-adjusted leverage-based +10% NET ROI target price formula:
 * - Required price movement (%) = (0.10 / leverage) + ROUND_TRIP_FEE_RATE (0.001)
 * - LONG:  entryPrice * (1 + moveFraction)
 * - SHORT: entryPrice * (1 - moveFraction)
 */
export function computeTenPercentTargetPrice(
  direction: 'LONG' | 'SHORT',
  entryPrice: number,
  leverageNum: number = 1
): number {
  const ep = Number(entryPrice);
  const lev = Number.isFinite(leverageNum) && leverageNum > 0 ? Number(leverageNum) : 1;
  if (!Number.isFinite(ep) || ep <= 0) return 0;
  const moveFraction = TEN_PERCENT_ROI_THRESHOLD / 100 / lev + ROUND_TRIP_FEE_RATE;
  return direction === 'LONG' ? ep * (1 + moveFraction) : ep * (1 - moveFraction);
}

export interface LockedOutcomeEvaluation {
  status: LockedOutcomeStatus;
  bucket: 'win10' | 'loss' | 'pending';
  target10Price: number;
  liveRoiPct: number | null;
  lockedAtMs?: number;
  lockedPrice?: number;
  lockedRoiPct?: number;
  justLocked: boolean;
  outcome: TradeOutcomeClassification;
}

/**
 * Strict, permanent-lock evaluator for Today's Portfolio Summary (4 cards:
 * TOTAL COINS = 10%+ ROI + LOSS COINS + PENDING).
 *
 * Precedence:
 * 1) Already-locked status (`WIN_10_ROI` or `LOSS_SL`) is immutable — price reversals NEVER flip it.
 * 2) Previously achieved TP hit with ROI >= +10.0% locks as `WIN_10_ROI`.
 * 3) Live/tracked price crossing exact leverage-based 10% ROI target price before SL locks `WIN_10_ROI`.
 * 4) SL hit (raw `stoppedOut` or live/tracked price reaching `stopLossPrice`) before 10% ROI locks `LOSS_SL`.
 * 5) Otherwise remains `PENDING` (even if floating ROI is temporarily negative or between 0% and +9.99%).
 */
export function evaluateLockedTenPercentOutcome(
  trade: TimestampedTradeLike,
  livePrice?: number | null,
  nowMs: number = Date.now()
): LockedOutcomeEvaluation {
  const outcome = classifyTradeOutcome(trade);
  const lev = Number.isFinite(trade.leverageNum) && Number(trade.leverageNum) > 0 ? Number(trade.leverageNum) : 1;
  const target10Price = computeTenPercentTargetPrice(trade.direction, trade.entryPrice, lev);
  const validLive = Number.isFinite(livePrice) && Number(livePrice) > 0 ? Number(livePrice) : null;
  const liveRoiPct =
    validLive !== null
      ? computeOutcomeRoiPct(trade.direction, trade.entryPrice, validLive, lev)
      : null;

  // 1. Authoritative permanent locks MUST be evaluated BEFORE live price checks.
  //    Never allow live price rebounds to flip closed SL_5_NET / LOSS / sl_hit_before_10 into WIN_10_ROI.
  const existingLock = trade.lockedStatus ?? trade.locked_status;
  const bucketUpper = String(trade.summary_bucket || trade.summaryBucket || '').toUpperCase();

  const stickyWin10Explicit = Boolean(
    trade.hit_10_pct_roi === true ||
      trade.hit10PctRoi === true ||
      bucketUpper === 'ROI_10_PLUS' ||
      bucketUpper === 'ROI_5_PLUS'
  );
  if (!stickyWin10Explicit && (bucketUpper === 'BE_LOCK' || bucketUpper === 'BREAKEVEN')) {
    const beRoi = Number(trade.net_roi_pct ?? trade.roi_pct ?? trade.closedRoiPct ?? BE_LOCK_ROI_PCT);
    return {
      status: 'PENDING',
      bucket: 'pending',
      target10Price,
      liveRoiPct,
      lockedAtMs: trade.lockedAtMs ?? trade.stoppedOutAtMs,
      lockedPrice: trade.lockedPrice ?? (trade.stopLossPrice || undefined),
      lockedRoiPct: Number.isFinite(beRoi) ? beRoi : BE_LOCK_ROI_PCT,
      justLocked: false,
      outcome
    };
  }
  const stickyLossBefore10 = Boolean(
    !stickyWin10Explicit &&
      (existingLock === 'LOSS_SL' ||
        trade.sl_hit_before_10 === true ||
        trade.slHitBefore10 === true ||
        bucketUpper === 'LOSS' ||
        bucketUpper === 'SL_5_NET' ||
        bucketUpper === 'SL_8_NET' ||
        isTradeStoppedOutRaw(trade))
  );
  if (stickyLossBefore10) {
    const slFallback = -Math.abs(computeOutcomeRoiPct(trade.direction, trade.entryPrice, trade.stopLossPrice, lev));
    const savedLossRoi = Number(trade.net_roi_pct ?? trade.roi_pct ?? NaN);
    return {
      status: 'LOSS_SL',
      bucket: 'loss',
      target10Price,
      liveRoiPct,
      lockedAtMs: trade.lockedAtMs ?? trade.stoppedOutAt ?? trade.stoppedOutAtMs,
      lockedPrice: trade.lockedPrice ?? (trade.stopLossPrice || undefined),
      lockedRoiPct:
        trade.lockedRoiPct ??
        (Number.isFinite(trade.stoppedOutRoiPct)
          ? Number(trade.stoppedOutRoiPct)
          : Number.isFinite(savedLossRoi) && savedLossRoi < 0
          ? savedLossRoi
          : slFallback),
      justLocked: false,
      outcome
    };
  }

  const stickyHit10 = Boolean(
    stickyWin10Explicit ||
      existingLock === 'WIN_10_ROI' ||
      Number(trade.net_roi_pct ?? trade.roi_pct ?? 0) >= TEN_PERCENT_ROI_THRESHOLD
  );
  if (stickyHit10) {
    const parsedHit10Ms =
      trade.lockedAtMs ??
      (trade.hit_10_pct_at ? Date.parse(trade.hit_10_pct_at) : undefined) ??
      (trade.hit10PctAt ? Date.parse(trade.hit10PctAt) : undefined);
    return {
      status: 'WIN_10_ROI',
      bucket: 'win10',
      target10Price,
      liveRoiPct,
      lockedAtMs: Number.isFinite(parsedHit10Ms) ? parsedHit10Ms : undefined,
      lockedPrice: trade.lockedPrice ?? (target10Price || undefined),
      lockedRoiPct: trade.lockedRoiPct ?? Math.max(TEN_PERCENT_ROI_THRESHOLD, outcome.displayRoiPct || TEN_PERCENT_ROI_THRESHOLD),
      justLocked: false,
      outcome
    };
  }

  // 2. Canonical TP >= +10% win achieved before SL -> permanently lock WIN_10_ROI
  if (outcome.isTenPercentWin) {
    return {
      status: 'WIN_10_ROI',
      bucket: 'win10',
      target10Price,
      liveRoiPct,
      lockedAtMs: outcome.bestTpHit?.hitAt || nowMs,
      lockedPrice: outcome.bestTpHit?.price || target10Price,
      lockedRoiPct: Math.max(TEN_PERCENT_ROI_THRESHOLD, outcome.displayRoiPct),
      justLocked: true,
      outcome
    };
  }

  const isLong = trade.direction === 'LONG';
  const entry = Number(trade.entryPrice || 0);
  const sl = Number(trade.stopLossPrice || 0);

  // Use recorded post-signal extremes (if available) plus live mark price
  const hasHigh = Number.isFinite(trade.highestPriceSinceSignal) && Number(trade.highestPriceSinceSignal) > 0;
  const hasLow = Number.isFinite(trade.lowestPriceSinceSignal) && Number(trade.lowestPriceSinceSignal) > 0;
  const highRef = Math.max(hasHigh ? Number(trade.highestPriceSinceSignal) : 0, validLive ?? 0);
  const lowRef =
    hasLow && validLive !== null
      ? Math.min(Number(trade.lowestPriceSinceSignal), validLive)
      : hasLow
      ? Number(trade.lowestPriceSinceSignal)
      : validLive ?? 0;

  // 3. Explicit raw Stop Loss hit (without prior 10%+ TP win)
  const rawSlHit = isTradeStoppedOutRaw(trade);
  const hitWin10ByPrice =
    entry > 0 &&
    target10Price > 0 &&
    (isLong
      ? highRef >= target10Price
      : lowRef > 0 && lowRef <= target10Price);
  const hitSlByPrice =
    entry > 0 &&
    sl > 0 &&
    (isLong
      ? lowRef > 0 && lowRef <= sl
      : highRef >= sl);

  // If raw stopped out AND didn't previously record a 10% TP win -> LOSS_SL
  if (rawSlHit) {
    const slRoi = Number.isFinite(trade.stoppedOutRoiPct)
      ? Number(trade.stoppedOutRoiPct)
      : -Math.abs(computeOutcomeRoiPct(trade.direction, entry, sl, lev));
    return {
      status: 'LOSS_SL',
      bucket: 'loss',
      target10Price,
      liveRoiPct,
      lockedAtMs: trade.stoppedOutAt || trade.stoppedOutAtMs || nowMs,
      lockedPrice: sl,
      lockedRoiPct: slRoi,
      justLocked: true,
      outcome
    };
  }

  // Live/extreme check: only run when a caller explicitly provides a live price override.
  // When called with livePrice = null (authoritative DB classification), rely strictly on DB locks/flags.
  if (validLive !== null && hitSlByPrice && !hitWin10ByPrice) {
    const slRoi = -Math.abs(computeOutcomeRoiPct(trade.direction, entry, sl, lev));
    return {
      status: 'LOSS_SL',
      bucket: 'loss',
      target10Price,
      liveRoiPct,
      lockedAtMs: nowMs,
      lockedPrice: sl,
      lockedRoiPct: slRoi,
      justLocked: true,
      outcome
    };
  }
  if (validLive !== null && hitWin10ByPrice && !hitSlByPrice) {
    const winPrice = (isLong ? validLive >= target10Price : validLive <= target10Price)
      ? validLive
      : target10Price;
    const winRoi = Math.max(
      TEN_PERCENT_ROI_THRESHOLD,
      computeOutcomeRoiPct(trade.direction, entry, winPrice, lev)
    );
    return {
      status: 'WIN_10_ROI',
      bucket: 'win10',
      target10Price,
      liveRoiPct,
      lockedAtMs: nowMs,
      lockedPrice: target10Price,
      lockedRoiPct: winRoi,
      justLocked: true,
      outcome
    };
  }
  if (validLive !== null && hitSlByPrice && hitWin10ByPrice) {
    const slRoi = -Math.abs(computeOutcomeRoiPct(trade.direction, entry, sl, lev));
    return {
      status: 'LOSS_SL',
      bucket: 'loss',
      target10Price,
      liveRoiPct,
      lockedAtMs: nowMs,
      lockedPrice: sl,
      lockedRoiPct: slRoi,
      justLocked: true,
      outcome
    };
  }

  // 4. Strictly PENDING until either exact 10% ROI target or Stop Loss is hit
  return {
    status: 'PENDING',
    bucket: 'pending',
    target10Price,
    liveRoiPct,
    justLocked: false,
    outcome
  };
}

/**
 * Classifies a trade for Today's Live Portfolio Summary into strictly one of 3
 * non-overlapping buckets matching the 4 Home cards:
 *   TOTAL COINS = 10%+ ROI ('win10') + LOSS COINS ('loss') + PENDING ('pending')
 */
export function classifyTodayLiveTrade(
  trade: TimestampedTradeLike,
  livePrice?: number | null
): {
  bucket: TradeOutcomeBucket;
  status: LockedOutcomeStatus;
  liveRoiPct: number | null;
  target10Price: number;
  outcome: TradeOutcomeClassification;
  justLocked: boolean;
  lockedPrice?: number;
  lockedRoiPct?: number;
  lockedAtMs?: number;
} {
  const evalResult = evaluateLockedTenPercentOutcome(trade, livePrice);
  return {
    bucket: evalResult.bucket,
    status: evalResult.status,
    liveRoiPct: evalResult.liveRoiPct,
    target10Price: evalResult.target10Price,
    outcome: evalResult.outcome,
    justLocked: evalResult.justLocked,
    lockedPrice: evalResult.lockedPrice,
    lockedRoiPct: evalResult.lockedRoiPct,
    lockedAtMs: evalResult.lockedAtMs
  };
}
