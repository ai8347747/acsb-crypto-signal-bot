#!/usr/bin/env python3
"""
SuperTenEngine — Unified Dual-Layer Python Engine for ACSB SUPER TEN indicators.

Processes OHLCV (primary + 1H + 4H), BTC benchmark candles, AggTrades/CVD,
 derivatives context, and top-20 L2 Orderbook snapshots over stdin/stdout JSONL.

Implements all 10 institutional indicators:
  1. tr_supertrend      — Supertrend (ATR 10, 3) with candle-close 0.15*ATR(10) buffer
  2. tr_adx             — ADX (14) +DI/-DI regime gate (<20 mask, >25 rising boost)
  3. osc_rsi_14         — RSI (14) + EMA(5) crossover + regular divergence + 72/28 guards
  4. osc_ttm_squeeze    — TTM Squeeze BB(20,2.0) vs KC(20,1.5 ATR) + linreg momentum fire
  5. of_session_vwap    — Session VWAP & ±2σ bands + Z-score mean-reversion caution
  6. of_cvd             — CVD rolling 5/10-bar slope vs price slope absorption divergence
  7. smc_fvg            — Unmitigated FVGs (<50% mitigated) + 0.3% proximity boost
  8. smc_mtf_align      — MTF 1H & 4H EMA(21/50) + Supertrend hard alignment (+15% boost)
  9. ml_btc_dump_guard  — BTC 1-bar (<=-0.8%) / 4-bar (<=-1.8%) drop + >=1.8x vol spike veto
 10. ml_obi_dom         — AccurateOBIEngine (distance-weighted OBI, EMA5, Z20, OFI, micro-price, spoof, spread, 3-tick)

Plus Master Confluence & Dynamic Risk Engine:
  - 8 directional indicators weighted by dyn_weight (0.5x–3.0x; default 1.0x if <5 outcomes)
  - LONG if weighted >= +65%, >= 5/8 agree, MTF + BTC Dump Guard + RSI guard pass
  - SHORT if weighted <= -65%, >= 5/8 agree, MTF + RSI guard pass
  - Dynamic risk levels: SL = 1.5*ATR(14), TP1 = exact +10% ROI for leverage, TP2 = 1:2.5 R:R
"""

from collections import deque
from datetime import datetime, timezone
import json
import math
import os
import sys
import time
from typing import Any, Deque, Dict, List, Optional, Tuple

from obi_engine import AccurateOBIEngine

SUPER_TEN_DIRECTIONAL_IDS = [
    "tr_supertrend",
    "tr_adx",
    "osc_rsi_14",
    "osc_ttm_squeeze",
    "of_session_vwap",
    "of_cvd",
    "smc_fvg",
    "ml_obi_dom",
]

SUPER_TEN_ALL_IDS = SUPER_TEN_DIRECTIONAL_IDS + [
    "smc_mtf_align",
    "ml_btc_dump_guard",
]


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        x = float(val)
        return x if math.isfinite(x) else default
    except (TypeError, ValueError):
        return default


def _parse_bars(raw: Any) -> List[Dict[str, float]]:
    bars: List[Dict[str, float]] = []
    if not isinstance(raw, list):
        return bars
    for row in raw:
        if isinstance(row, dict):
            o = _safe_float(row.get("open", row.get("o", 0)))
            h = _safe_float(row.get("high", row.get("h", 0)))
            l = _safe_float(row.get("low", row.get("l", 0)))
            c = _safe_float(row.get("close", row.get("c", 0)))
            v = _safe_float(row.get("volume", row.get("v", 0)))
            t = _safe_float(row.get("openTime", row.get("time", row.get("t", 0))))
            tb = _safe_float(row.get("takerBuyBaseVol", row.get("taker_buy_vol", -1)), -1.0)
        elif isinstance(row, (list, tuple)) and len(row) >= 6:
            t = _safe_float(row[0])
            o = _safe_float(row[1])
            h = _safe_float(row[2])
            l = _safe_float(row[3])
            c = _safe_float(row[4])
            v = _safe_float(row[5])
            tb = _safe_float(row[9], -1.0) if len(row) >= 10 else -1.0
        else:
            continue
        if c > 0 and h > 0 and l > 0:
            bars.append({
                "openTime": t,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": max(0.0, v),
                "takerBuyBaseVol": tb,
            })
    return bars


def _ema_series(values: List[float], period: int) -> List[float]:
    if not values:
        return []
    p = max(1, int(period))
    k = 2.0 / (p + 1.0)
    out = [values[0]]
    for v in values[1:]:
        out.append(v * k + out[-1] * (1.0 - k))
    return out


def _sma_series(values: List[float], period: int) -> List[float]:
    n = len(values)
    p = max(1, int(period))
    out: List[float] = []
    acc = 0.0
    for i, v in enumerate(values):
        acc += v
        if i >= p:
            acc -= values[i - p]
            out.append(acc / p)
        else:
            out.append(acc / (i + 1))
    return out


def _true_ranges(bars: List[Dict[str, float]]) -> List[float]:
    if not bars:
        return []
    trs = [bars[0]["high"] - bars[0]["low"]]
    for i in range(1, len(bars)):
        prev_c = bars[i - 1]["close"]
        h = bars[i]["high"]
        l = bars[i]["low"]
        trs.append(max(h - l, abs(h - prev_c), abs(l - prev_c)))
    return trs


def _wilder_atr_series(bars: List[Dict[str, float]], period: int) -> List[float]:
    trs = _true_ranges(bars)
    if not trs:
        return []
    p = max(1, int(period))
    out: List[float] = []
    avg = trs[0]
    for i, tr in enumerate(trs):
        if i == 0:
            avg = tr
        elif i < p:
            avg = (avg * i + tr) / (i + 1)
        else:
            avg = (avg * (p - 1) + tr) / p
        out.append(avg)
    return out


def _ols_slope(values: List[float]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    x_mean = (n - 1) / 2.0
    y_mean = sum(values) / n
    num = sum((i - x_mean) * (y - y_mean) for i, y in enumerate(values))
    den = sum((i - x_mean) ** 2 for i in range(n))
    return num / den if den > 1e-12 else 0.0


def _linreg_end(values: List[float]) -> Tuple[float, float]:
    n = len(values)
    if n < 2:
        return (values[-1] if values else 0.0), 0.0
    x_mean = (n - 1) / 2.0
    y_mean = sum(values) / n
    num = sum((i - x_mean) * (y - y_mean) for i, y in enumerate(values))
    den = sum((i - x_mean) ** 2 for i in range(n))
    slope = num / den if den > 1e-12 else 0.0
    intercept = y_mean - slope * x_mean
    return intercept + slope * (n - 1), slope


def _calc_supertrend(bars: List[Dict[str, float]], atr_period: int = 10, mult: float = 3.0, buffer_atr_mult: float = 0.15) -> Dict[str, Any]:
    if len(bars) < atr_period + 2:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "trend": "NEUTRAL",
            "supertrend_line": bars[-1]["close"] if bars else 0.0,
            "atr10": 0.0,
            "buffer_required": 0.0,
            "distance_from_band": 0.0,
            "breakout_confirmed": False,
            "confidence": 0,
        }

    atrs = _wilder_atr_series(bars, atr_period)
    final_upper = 0.0
    final_lower = 0.0
    bull = True
    flipped = False
    breakout_confirmed = False

    for i, bar in enumerate(bars):
        hl2 = (bar["high"] + bar["low"]) / 2.0
        atr = atrs[i]
        basic_upper = hl2 + mult * atr
        basic_lower = hl2 - mult * atr

        if i == 0:
            final_upper = basic_upper
            final_lower = basic_lower
            bull = bar["close"] >= hl2
            continue

        prev_c = bars[i - 1]["close"]
        prev_upper = final_upper
        prev_lower = final_lower

        final_upper = basic_upper if (basic_upper < prev_upper or prev_c > prev_upper) else prev_upper
        final_lower = basic_lower if (basic_lower > prev_lower or prev_c < prev_lower) else prev_lower

        buf = buffer_atr_mult * atr
        was_bull = bull
        if not bull and bar["close"] > prev_upper + buf:
            bull = True
            flipped = True
            breakout_confirmed = True
        elif bull and bar["close"] < prev_lower - buf:
            bull = False
            flipped = True
            breakout_confirmed = True
        else:
            flipped = False
            if i == len(bars) - 1:
                breakout_confirmed = (
                    (bar["close"] > final_lower + buf) if bull else (bar["close"] < final_upper - buf)
                )

    last_c = bars[-1]["close"]
    last_atr = atrs[-1]
    buf_req = buffer_atr_mult * last_atr
    line = final_lower if bull else final_upper
    dist = (last_c - line) if bull else (line - last_c)
    dist_in_atr = dist / (last_atr + 1e-12)

    if breakout_confirmed or dist > buf_req:
        sig = "BULLISH" if bull else "BEARISH"
        vote = 1 if bull else -1
        conf = int(min(100, max(50, 52 + abs(dist_in_atr) * 14 + (15 if flipped else 0))))
    else:
        sig = "NEUTRAL"
        vote = 0
        conf = int(min(45, max(20, 25 + abs(dist_in_atr) * 10)))

    return {
        "signal": sig,
        "vote": vote,
        "trend": "BULLISH" if bull else "BEARISH",
        "supertrend_line": round(line, 8),
        "atr10": round(last_atr, 8),
        "buffer_required": round(buf_req, 8),
        "distance_from_band": round(dist, 8),
        "distance_in_atr": round(dist_in_atr, 3),
        "flipped": flipped,
        "breakout_confirmed": breakout_confirmed,
        "confidence": conf,
    }


def _calc_adx(bars: List[Dict[str, float]], period: int = 14) -> Dict[str, Any]:
    if len(bars) < period + 2:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "adx": 0.0,
            "adx_prev": 0.0,
            "plus_di": 0.0,
            "minus_di": 0.0,
            "adx_rising": False,
            "regime_gate": "CHOP_MASK",
            "boosted": False,
            "confidence": 0,
        }

    trs = _true_ranges(bars)
    plus_dm = [0.0]
    minus_dm = [0.0]
    for i in range(1, len(bars)):
        up = bars[i]["high"] - bars[i - 1]["high"]
        dn = bars[i - 1]["low"] - bars[i]["low"]
        plus_dm.append(up if (up > dn and up > 0) else 0.0)
        minus_dm.append(dn if (dn > up and dn > 0) else 0.0)

    sm_tr = sum(trs[1 : period + 1])
    sm_p = sum(plus_dm[1 : period + 1])
    sm_m = sum(minus_dm[1 : period + 1])
    dx_list: List[float] = []
    plus_di = 0.0
    minus_di = 0.0

    for i in range(period + 1, len(bars)):
        sm_tr = sm_tr - (sm_tr / period) + trs[i]
        sm_p = sm_p - (sm_p / period) + plus_dm[i]
        sm_m = sm_m - (sm_m / period) + minus_dm[i]
        plus_di = 100.0 * (sm_p / (sm_tr + 1e-12))
        minus_di = 100.0 * (sm_m / (sm_tr + 1e-12))
        dx = 100.0 * (abs(plus_di - minus_di) / (plus_di + minus_di + 1e-12))
        dx_list.append(dx)

    if not dx_list:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "adx": 0.0,
            "adx_prev": 0.0,
            "plus_di": round(plus_di, 2),
            "minus_di": round(minus_di, 2),
            "adx_rising": False,
            "regime_gate": "CHOP_MASK",
            "boosted": False,
            "confidence": 0,
        }

    adx_series: List[float] = []
    avg_dx = dx_list[0]
    for i, dx in enumerate(dx_list):
        if i < period:
            avg_dx = (avg_dx * i + dx) / (i + 1)
        else:
            avg_dx = (avg_dx * (period - 1) + dx) / period
        adx_series.append(avg_dx)

    adx_val = adx_series[-1]
    adx_prev = adx_series[-2] if len(adx_series) >= 2 else adx_val
    adx_rising = adx_val > adx_prev

    if adx_val < 20.0:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "adx": round(adx_val, 2),
            "adx_prev": round(adx_prev, 2),
            "plus_di": round(plus_di, 2),
            "minus_di": round(minus_di, 2),
            "adx_rising": adx_rising,
            "regime_gate": "CHOP_MASK",
            "boosted": False,
            "confidence": int(min(35, adx_val * 1.5)),
        }

    di_diff = plus_di - minus_di
    boosted = adx_val > 25.0 and adx_rising
    sig = "BULLISH" if di_diff > 0 else ("BEARISH" if di_diff < 0 else "NEUTRAL")
    vote = 1 if di_diff > 0 else (-1 if di_diff < 0 else 0)
    base_conf = min(85.0, 45.0 + (adx_val - 20.0) * 1.8 + min(15.0, abs(di_diff) * 0.6))
    conf = int(min(100, base_conf + (15 if boosted else 0)))

    return {
        "signal": sig,
        "vote": vote,
        "adx": round(adx_val, 2),
        "adx_prev": round(adx_prev, 2),
        "plus_di": round(plus_di, 2),
        "minus_di": round(minus_di, 2),
        "adx_rising": adx_rising,
        "regime_gate": "STRONG_TREND" if boosted else "PASS",
        "boosted": boosted,
        "confidence": conf,
    }


def _calc_rsi_module(bars: List[Dict[str, float]], period: int = 14) -> Dict[str, Any]:
    closes = [b["close"] for b in bars]
    if len(closes) < period + 5:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "rsi": 50.0,
            "rsi_ema5": 50.0,
            "cross": "NONE",
            "divergence": "NONE",
            "block_new_long": False,
            "block_new_short": False,
            "guard_flag": "CLEAR",
            "confidence": 0,
        }

    gains = [0.0]
    losses = [0.0]
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(max(0.0, diff))
        losses.append(max(0.0, -diff))

    avg_g = sum(gains[1 : period + 1]) / period
    avg_l = sum(losses[1 : period + 1]) / period
    rsi_series: List[float] = []
    for i in range(period + 1, len(closes)):
        avg_g = (avg_g * (period - 1) + gains[i]) / period
        avg_l = (avg_l * (period - 1) + losses[i]) / period
        if avg_l <= 1e-12:
            rsi_series.append(100.0)
        else:
            rs = avg_g / avg_l
            rsi_series.append(100.0 - (100.0 / (1.0 + rs)))

    ema5 = _ema_series(rsi_series, 5)
    rsi_val = rsi_series[-1]
    rsi_prev = rsi_series[-2]
    ema_val = ema5[-1]
    ema_prev = ema5[-2]

    cross = "NONE"
    if rsi_prev <= ema_prev and rsi_val > ema_val:
        cross = "BULL_CROSS"
    elif rsi_prev >= ema_prev and rsi_val < ema_val:
        cross = "BEAR_CROSS"

    # Regular divergence detection across recent 25 bars (split into two halves)
    divergence = "NONE"
    win = min(24, len(rsi_series))
    if win >= 12:
        half = win // 2
        c_slice = closes[-win:]
        r_slice = rsi_series[-win:]
        p_low1, p_low2 = min(c_slice[:half]), min(c_slice[half:])
        r_low1, r_low2 = min(r_slice[:half]), min(r_slice[half:])
        p_high1, p_high2 = max(c_slice[:half]), max(c_slice[half:])
        r_high1, r_high2 = max(r_slice[:half]), max(r_slice[half:])
        if p_low2 < p_low1 * 0.999 and r_low2 > r_low1 + 2.0:
            divergence = "REGULAR_BULL_DIV"
        elif p_high2 > p_high1 * 1.001 and r_high2 < r_high1 - 2.0:
            divergence = "REGULAR_BEAR_DIV"

    block_new_long = rsi_val > 72.0
    block_new_short = rsi_val < 28.0
    guard_flag = "OVERBOUGHT_BLOCK_LONG" if block_new_long else ("OVERSOLD_BLOCK_SHORT" if block_new_short else "CLEAR")

    if block_new_long:
        sig, vote, conf = "BEARISH", -1 if divergence == "REGULAR_BEAR_DIV" else 0, int(min(90, 55 + (rsi_val - 72.0) * 2.0))
        if vote == 0:
            sig = "NEUTRAL"
    elif block_new_short:
        sig, vote, conf = "BULLISH", 1 if divergence == "REGULAR_BULL_DIV" else 0, int(min(90, 55 + (28.0 - rsi_val) * 2.0))
        if vote == 0:
            sig = "NEUTRAL"
    elif divergence == "REGULAR_BULL_DIV" or (cross == "BULL_CROSS" and rsi_val < 68.0) or (rsi_val > ema_val and rsi_val >= 52.0):
        sig, vote = "BULLISH", 1
        conf = int(min(95, 52 + abs(rsi_val - ema_val) * 4.0 + (15 if divergence == "REGULAR_BULL_DIV" else 0) + (10 if cross == "BULL_CROSS" else 0)))
    elif divergence == "REGULAR_BEAR_DIV" or (cross == "BEAR_CROSS" and rsi_val > 32.0) or (rsi_val < ema_val and rsi_val <= 48.0):
        sig, vote = "BEARISH", -1
        conf = int(min(95, 52 + abs(rsi_val - ema_val) * 4.0 + (15 if divergence == "REGULAR_BEAR_DIV" else 0) + (10 if cross == "BEAR_CROSS" else 0)))
    else:
        sig, vote, conf = "NEUTRAL", 0, int(min(45, max(20, abs(rsi_val - 50.0) * 2.0)))

    return {
        "signal": sig,
        "vote": vote,
        "rsi": round(rsi_val, 2),
        "rsi_ema5": round(ema_val, 2),
        "cross": cross,
        "divergence": divergence,
        "block_new_long": block_new_long,
        "block_new_short": block_new_short,
        "guard_flag": guard_flag,
        "confidence": conf,
    }


def _calc_ttm_squeeze(bars: List[Dict[str, float]], length: int = 20) -> Dict[str, Any]:
    if len(bars) < length + 5:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "state": "NO_SQUEEZE",
            "squeeze_on": False,
            "squeeze_fire": False,
            "linreg_momentum": 0.0,
            "linreg_slope": 0.0,
            "bb_width": 0.0,
            "kc_width": 0.0,
            "confidence": 0,
        }

    closes = [b["close"] for b in bars]
    sma = _sma_series(closes, length)
    ema = _ema_series(closes, length)
    atr20 = _wilder_atr_series(bars, length)

    sqz_states: List[bool] = []
    bb_upper_last = bb_lower_last = kc_upper_last = kc_lower_last = 0.0

    for i in range(length - 1, len(bars)):
        sl = closes[i - length + 1 : i + 1]
        m = sma[i]
        std = math.sqrt(sum((x - m) ** 2 for x in sl) / length)
        bb_u = m + 2.0 * std
        bb_l = m - 2.0 * std
        kc_u = ema[i] + 1.5 * atr20[i]
        kc_l = ema[i] - 1.5 * atr20[i]
        sqz_states.append(bb_u < kc_u and bb_l > kc_l)
        if i == len(bars) - 1:
            bb_upper_last, bb_lower_last = bb_u, bb_l
            kc_upper_last, kc_lower_last = kc_u, kc_l

    squeeze_on = sqz_states[-1]
    prev_squeeze = sqz_states[-2] if len(sqz_states) >= 2 else False
    squeeze_fire = prev_squeeze and (not squeeze_on)

    # TTM Linear Regression Momentum Oscillator
    deltas: List[float] = []
    for i in range(len(bars) - length, len(bars)):
        hh = max(b["high"] for b in bars[max(0, i - length + 1) : i + 1])
        ll = min(b["low"] for b in bars[max(0, i - length + 1) : i + 1])
        mid_avg = (((hh + ll) / 2.0) + sma[i]) / 2.0
        deltas.append(bars[i]["close"] - mid_avg)

    linreg_val, linreg_slope = _linreg_end(deltas)
    last_c = bars[-1]["close"] or 1.0
    norm_mom = (linreg_val / last_c) * 100.0
    norm_slope = (linreg_slope / last_c) * 100.0

    state = "SQUEEZE_FIRE" if squeeze_fire else ("SQUEEZE_ON" if squeeze_on else "NO_SQUEEZE")
    if squeeze_fire:
        sig = "BULLISH" if (linreg_val > 0 and linreg_slope >= 0) else ("BEARISH" if (linreg_val < 0 and linreg_slope <= 0) else "NEUTRAL")
        vote = 1 if sig == "BULLISH" else (-1 if sig == "BEARISH" else 0)
        conf = int(min(98, 75 + min(23, abs(norm_mom) * 12)))
    elif squeeze_on:
        sig, vote, conf = "NEUTRAL", 0, 35
    elif linreg_val > 0 and linreg_slope > 0:
        sig, vote = "BULLISH", 1
        conf = int(min(85, 50 + abs(norm_mom) * 10))
    elif linreg_val < 0 and linreg_slope < 0:
        sig, vote = "BEARISH", -1
        conf = int(min(85, 50 + abs(norm_mom) * 10))
    else:
        sig, vote, conf = "NEUTRAL", 0, 30

    return {
        "signal": sig,
        "vote": vote,
        "state": state,
        "squeeze_on": squeeze_on,
        "squeeze_fire": squeeze_fire,
        "linreg_momentum": round(norm_mom, 4),
        "linreg_slope": round(norm_slope, 4),
        "bb_width": round(bb_upper_last - bb_lower_last, 6),
        "kc_width": round(kc_upper_last - kc_lower_last, 6),
        "confidence": conf,
    }


def _calc_session_vwap(bars: List[Dict[str, float]]) -> Dict[str, Any]:
    if not bars:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "vwap": 0.0,
            "sd": 0.0,
            "upper_2s": 0.0,
            "lower_2s": 0.0,
            "z_score": 0.0,
            "mean_reversion_caution": False,
            "caution_flag": "CLEAR",
            "confidence": 0,
        }

    # Group current UTC day session; fallback to rolling 96 bars if session < 3 bars
    last_t = bars[-1]["openTime"]
    session_bars: List[Dict[str, float]] = []
    if last_t > 0:
        ts_sec = last_t / 1000.0 if last_t > 1e11 else last_t
        day_key = datetime.fromtimestamp(ts_sec, tz=timezone.utc).date()
        for b in bars:
            bt = b["openTime"] / 1000.0 if b["openTime"] > 1e11 else b["openTime"]
            if datetime.fromtimestamp(bt, tz=timezone.utc).date() == day_key:
                session_bars.append(b)
    if len(session_bars) < 3:
        session_bars = bars[-min(96, len(bars)) :]

    tot_pv = 0.0
    tot_v = 0.0
    typs: List[Tuple[float, float]] = []
    for b in session_bars:
        typ = (b["high"] + b["low"] + b["close"]) / 3.0
        vol = b["volume"] if b["volume"] > 0 else 1.0
        tot_pv += typ * vol
        tot_v += vol
        typs.append((typ, vol))

    vwap = tot_pv / (tot_v + 1e-12)
    var = sum(v * (tp - vwap) ** 2 for tp, v in typs) / (tot_v + 1e-12)
    sd = math.sqrt(max(0.0, var))
    upper_2s = vwap + 2.0 * sd
    lower_2s = vwap - 2.0 * sd
    last_c = bars[-1]["close"]
    z_score = (last_c - vwap) / (sd + 1e-12)

    mean_rev_caution = abs(z_score) >= 2.0
    caution_flag = "OVEREXTENDED_HIGH_CAUTION" if z_score >= 2.0 else ("OVEREXTENDED_LOW_CAUTION" if z_score <= -2.0 else "CLEAR")

    if mean_rev_caution:
        # Beyond ±2σ: flag mean-reversion caution instead of chasing trend
        sig, vote = "NEUTRAL", 0
        conf = int(min(85, 50 + (abs(z_score) - 2.0) * 20))
    elif z_score > 0.25:
        sig, vote = "BULLISH", 1
        conf = int(min(88, 52 + abs(z_score) * 18))
    elif z_score < -0.25:
        sig, vote = "BEARISH", -1
        conf = int(min(88, 52 + abs(z_score) * 18))
    else:
        sig, vote = "NEUTRAL", 0
        conf = 30

    return {
        "signal": sig,
        "vote": vote,
        "vwap": round(vwap, 8),
        "sd": round(sd, 8),
        "upper_1s": round(vwap + sd, 8),
        "lower_1s": round(vwap - sd, 8),
        "upper_2s": round(upper_2s, 8),
        "lower_2s": round(lower_2s, 8),
        "z_score": round(z_score, 3),
        "mean_reversion_caution": mean_rev_caution,
        "caution_flag": caution_flag,
        "session_bars": len(session_bars),
        "confidence": conf,
    }


def _calc_cvd(bars: List[Dict[str, float]], agg_trades: Any = None) -> Dict[str, Any]:
    if len(bars) < 12:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "cvd": 0.0,
            "cvd_slope_5": 0.0,
            "cvd_slope_10": 0.0,
            "price_slope_5": 0.0,
            "price_slope_10": 0.0,
            "absorption_divergence": "NONE",
            "confidence": 0,
        }

    # Bar-level deltas from real takerBuyBaseVol when available, else signed candle body proxy
    deltas: List[float] = []
    for b in bars:
        tb = b["takerBuyBaseVol"]
        vol = b["volume"]
        if tb >= 0 and vol > 0:
            deltas.append(tb - max(0.0, vol - tb))
        else:
            rng = max(1e-12, b["high"] - b["low"])
            deltas.append(vol * ((b["close"] - b["open"]) / rng))

    # Include recent live aggTrades delta nudge on the current bar if provided
    agg_delta = 0.0
    if isinstance(agg_trades, list) and agg_trades:
        for tr in agg_trades[-200:]:
            if isinstance(tr, dict):
                q = _safe_float(tr.get("qty", tr.get("q", 0)))
                ibm = bool(tr.get("isBuyerMaker", tr.get("m", False)))
                agg_delta += -q if ibm else q

    cvd_series: List[float] = []
    running = 0.0
    for d in deltas:
        running += d
        cvd_series.append(running)
    if agg_delta != 0.0:
        cvd_series[-1] += agg_delta

    closes = [b["close"] for b in bars]
    avg_abs_delta = max(1e-9, sum(abs(d) for d in deltas[-20:]) / min(20, len(deltas)))
    last_c = closes[-1] or 1.0

    cvd_slope_5 = _ols_slope(cvd_series[-5:]) / avg_abs_delta
    cvd_slope_10 = _ols_slope(cvd_series[-10:]) / avg_abs_delta
    price_slope_5 = (_ols_slope(closes[-5:]) / last_c) * 100.0
    price_slope_10 = (_ols_slope(closes[-10:]) / last_c) * 100.0

    absorption_div = "NONE"
    if (price_slope_5 < -0.02 and cvd_slope_5 > 0.15) or (price_slope_10 < -0.02 and cvd_slope_10 > 0.15):
        absorption_div = "BULLISH_ABSORPTION_DIV"
    elif (price_slope_5 > 0.02 and cvd_slope_5 < -0.15) or (price_slope_10 > 0.02 and cvd_slope_10 < -0.15):
        absorption_div = "BEARISH_ABSORPTION_DIV"

    if absorption_div == "BULLISH_ABSORPTION_DIV":
        sig, vote, conf = "BULLISH", 1, int(min(94, 65 + min(29, abs(cvd_slope_5) * 20)))
    elif absorption_div == "BEARISH_ABSORPTION_DIV":
        sig, vote, conf = "BEARISH", -1, int(min(94, 65 + min(29, abs(cvd_slope_5) * 20)))
    elif cvd_slope_5 > 0.12 and cvd_slope_10 > 0.0:
        sig, vote, conf = "BULLISH", 1, int(min(85, 52 + min(33, abs(cvd_slope_5) * 18)))
    elif cvd_slope_5 < -0.12 and cvd_slope_10 < 0.0:
        sig, vote, conf = "BEARISH", -1, int(min(85, 52 + min(33, abs(cvd_slope_5) * 18)))
    else:
        sig, vote, conf = "NEUTRAL", 0, 32

    return {
        "signal": sig,
        "vote": vote,
        "cvd": round(cvd_series[-1], 2),
        "agg_delta_live": round(agg_delta, 4),
        "cvd_slope_5": round(cvd_slope_5, 3),
        "cvd_slope_10": round(cvd_slope_10, 3),
        "price_slope_5": round(price_slope_5, 4),
        "price_slope_10": round(price_slope_10, 4),
        "absorption_divergence": absorption_div,
        "confidence": conf,
    }


def _calc_unmitigated_fvg(bars: List[Dict[str, float]]) -> Dict[str, Any]:
    if len(bars) < 5:
        return {
            "signal": "NEUTRAL",
            "vote": 0,
            "active_bull_count": 0,
            "active_bear_count": 0,
            "nearest_fvg": None,
            "proximity_boost": False,
            "confidence": 0,
        }

    last_c = bars[-1]["close"]
    scan_start = max(2, len(bars) - 60)
    active_fvgs: List[Dict[str, Any]] = []

    for i in range(scan_start, len(bars)):
        c0 = bars[i - 2]
        c2 = bars[i]

        # Bullish FVG: low[i] > high[i-2]
        if c2["low"] > c0["high"]:
            low_b = c0["high"]
            high_b = c2["low"]
            gap = high_b - low_b
            if gap / (last_c + 1e-12) >= 0.0005:
                max_pen = 0.0
                for j in range(i + 1, len(bars)):
                    if bars[j]["low"] < high_b:
                        pen = min(high_b - bars[j]["low"], gap)
                        if pen > max_pen:
                            max_pen = pen
                mit_pct = (max_pen / gap) * 100.0
                if mit_pct < 50.0:
                    dist_pct = 0.0 if (low_b <= last_c <= high_b) else min(abs(last_c - low_b), abs(last_c - high_b)) / (last_c + 1e-12) * 100.0
                    active_fvgs.append({
                        "type": "BULL",
                        "low": round(low_b, 8),
                        "high": round(high_b, 8),
                        "mid": round((low_b + high_b) / 2.0, 8),
                        "mitigation_pct": round(mit_pct, 1),
                        "distance_pct": round(dist_pct, 3),
                    })

        # Bearish FVG: high[i] < low[i-2]
        if c2["high"] < c0["low"]:
            low_b = c2["high"]
            high_b = c0["low"]
            gap = high_b - low_b
            if gap / (last_c + 1e-12) >= 0.0005:
                max_pen = 0.0
                for j in range(i + 1, len(bars)):
                    if bars[j]["high"] > low_b:
                        pen = min(bars[j]["high"] - low_b, gap)
                        if pen > max_pen:
                            max_pen = pen
                mit_pct = (max_pen / gap) * 100.0
                if mit_pct < 50.0:
                    dist_pct = 0.0 if (low_b <= last_c <= high_b) else min(abs(last_c - low_b), abs(last_c - high_b)) / (last_c + 1e-12) * 100.0
                    active_fvgs.append({
                        "type": "BEAR",
                        "low": round(low_b, 8),
                        "high": round(high_b, 8),
                        "mid": round((low_b + high_b) / 2.0, 8),
                        "mitigation_pct": round(mit_pct, 1),
                        "distance_pct": round(dist_pct, 3),
                    })

    bull_count = sum(1 for f in active_fvgs if f["type"] == "BULL")
    bear_count = sum(1 for f in active_fvgs if f["type"] == "BEAR")
    nearest = min(active_fvgs, key=lambda f: f["distance_pct"]) if active_fvgs else None
    proximity_boost = bool(nearest and nearest["distance_pct"] <= 0.3)

    if nearest and proximity_boost:
        sig = "BULLISH" if nearest["type"] == "BULL" else "BEARISH"
        vote = 1 if nearest["type"] == "BULL" else -1
        conf = int(min(92, 68 + max(0.0, (0.3 - nearest["distance_pct"]) * 60.0)))
    elif bull_count > bear_count:
        sig, vote, conf = "BULLISH", 1, int(min(72, 48 + (bull_count - bear_count) * 6))
    elif bear_count > bull_count:
        sig, vote, conf = "BEARISH", -1, int(min(72, 48 + (bear_count - bull_count) * 6))
    else:
        sig, vote, conf = "NEUTRAL", 0, 28

    return {
        "signal": sig,
        "vote": vote,
        "active_bull_count": bull_count,
        "active_bear_count": bear_count,
        "nearest_fvg": nearest,
        "proximity_boost": proximity_boost,
        "confidence": conf,
    }


def _eval_tf_trend(bars: List[Dict[str, float]]) -> Dict[str, Any]:
    if len(bars) < 25:
        return {"trend": "NEUTRAL", "ema21": 0.0, "ema50": 0.0, "supertrend": "NEUTRAL"}
    closes = [b["close"] for b in bars]
    ema21 = _ema_series(closes, 21)[-1]
    ema50 = _ema_series(closes, min(50, len(closes)))[-1]
    st = _calc_supertrend(bars, atr_period=10, mult=3.0, buffer_atr_mult=0.15)
    st_trend = st["trend"]
    if ema21 > ema50 and st_trend == "BULLISH":
        trend = "BULLISH"
    elif ema21 < ema50 and st_trend == "BEARISH":
        trend = "BEARISH"
    elif ema21 > ema50:
        trend = "LEAN_BULL"
    elif ema21 < ema50:
        trend = "LEAN_BEAR"
    else:
        trend = "NEUTRAL"
    return {
        "trend": trend,
        "ema21": round(ema21, 8),
        "ema50": round(ema50, 8),
        "supertrend": st_trend,
    }


def _calc_mtf_alignment(bars_1h: List[Dict[str, float]], bars_4h: List[Dict[str, float]]) -> Dict[str, Any]:
    t1 = _eval_tf_trend(bars_1h)
    t4 = _eval_tf_trend(bars_4h)

    b1_bull = t1["trend"] in ("BULLISH", "LEAN_BULL")
    b1_bear = t1["trend"] in ("BEARISH", "LEAN_BEAR")
    b4_bull = t4["trend"] in ("BULLISH", "LEAN_BULL")
    b4_bear = t4["trend"] in ("BEARISH", "LEAN_BEAR")

    both_bull = t1["trend"] == "BULLISH" and t4["trend"] == "BULLISH"
    both_bear = t1["trend"] == "BEARISH" and t4["trend"] == "BEARISH"

    blocks_long = t4["trend"] == "BEARISH" or (t1["trend"] == "BEARISH" and b4_bear)
    blocks_short = t4["trend"] == "BULLISH" or (t1["trend"] == "BULLISH" and b4_bull)

    if both_bull:
        sig, aligned, boost_pct, conf = "BULLISH", "BULLISH", 15, 92
    elif both_bear:
        sig, aligned, boost_pct, conf = "BEARISH", "BEARISH", 15, 92
    elif b1_bull and b4_bull:
        sig, aligned, boost_pct, conf = "BULLISH", "BULLISH", 10, 74
    elif b1_bear and b4_bear:
        sig, aligned, boost_pct, conf = "BEARISH", "BEARISH", 10, 74
    else:
        sig, aligned, boost_pct, conf = "NEUTRAL", "MIXED", 0, 35

    return {
        "signal": sig,
        "aligned": aligned,
        "boost_pct": boost_pct,
        "blocks_long": blocks_long,
        "blocks_short": blocks_short,
        "tf_1h": t1,
        "tf_4h": t4,
        "confidence": conf,
    }


def _calc_btc_dump_guard(btc_bars: List[Dict[str, float]]) -> Dict[str, Any]:
    if len(btc_bars) < 6:
        return {
            "signal": "NEUTRAL",
            "state": "CLEAR",
            "veto_long": False,
            "veto_short": False,
            "drop_1bar_pct": 0.0,
            "drop_4bar_pct": 0.0,
            "vol_ratio": 1.0,
            "confidence": 20,
        }

    curr = btc_bars[-1]
    prev1 = btc_bars[-2]
    prev4 = btc_bars[-5]
    drop_1bar = ((curr["close"] - prev1["close"]) / (prev1["close"] + 1e-12)) * 100.0
    drop_4bar = ((curr["close"] - prev4["close"]) / (prev4["close"] + 1e-12)) * 100.0

    hist_vols = [b["volume"] for b in btc_bars[-21:-1]]
    avg_vol = sum(hist_vols) / max(1, len(hist_vols))
    vol_ratio = curr["volume"] / (avg_vol + 1e-12) if avg_vol > 0 else 1.0

    veto_long = (drop_1bar <= -0.60 or drop_4bar <= -1.25) and vol_ratio >= 1.25
    veto_short = (drop_1bar >= 0.55 or drop_4bar >= 1.10) and vol_ratio >= 1.10
    state = "VETOED" if (veto_long or veto_short) else "CLEAR"
    sig = "BEARISH" if veto_long else ("BULLISH" if veto_short else ("BULLISH" if drop_4bar >= 0 else "BEARISH"))
    conf = int(min(98, 70 + abs(min(drop_1bar, drop_4bar)) * 12)) if (veto_long or veto_short) else 75

    return {
        "signal": sig,
        "state": state,
        "veto_long": veto_long,
        "veto_short": veto_short,
        "drop_1bar_pct": round(drop_1bar, 3),
        "drop_4bar_pct": round(drop_4bar, 3),
        "vol_ratio": round(vol_ratio, 2),
        "confidence": conf,
    }


class SuperTenEngine:
    def __init__(self, max_outcomes: int = 50) -> None:
        self.obi_engine = AccurateOBIEngine()
        self._outcomes: Dict[str, Deque[int]] = {
            ind_id: deque(maxlen=max_outcomes) for ind_id in SUPER_TEN_ALL_IDS
        }

    def record_outcome(self, indicator_id: str, outcome: Any) -> float:
        ind_id = indicator_id if indicator_id in self._outcomes else "ml_obi_dom"
        if ind_id == "ml_obi_dom":
            return self.obi_engine.record_outcome(outcome)
        try:
            val = 1 if float(outcome) >= 0.5 else 0
            self._outcomes[ind_id].append(val)
        except (TypeError, ValueError):
            pass
        return self.get_dyn_weight(ind_id)

    DEFAULT_DYN_WEIGHTS = {
        "tr_supertrend": 1.25,
        "of_cvd": 1.25,
        "smc_mtf_align": 1.25,
        "osc_rsi_14": 0.80,
    }

    def get_dyn_weight(self, indicator_id: str) -> float:
        base_w = float(self.DEFAULT_DYN_WEIGHTS.get(indicator_id, 1.0))
        if indicator_id == "ml_obi_dom":
            return self.obi_engine.get_dyn_weight()
        q = self._outcomes.get(indicator_id)
        if not q or len(q) < 5:
            return round(base_w, 2)
        win_rate = sum(q) / len(q)
        raw = (0.5 + (win_rate * 2.5)) * base_w
        return round(max(0.5, min(3.0, raw)), 2)

    def evaluate(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        symbol = str(payload.get("symbol", "BTCUSDT")).upper()
        bars = _parse_bars(payload.get("candles_primary", payload.get("bars", [])))
        bars_1h = _parse_bars(payload.get("candles_1h", bars))
        bars_4h = _parse_bars(payload.get("candles_4h", bars_1h))
        btc_bars = _parse_bars(payload.get("btc_candles_primary", bars if symbol == "BTCUSDT" else []))
        agg_trades = payload.get("agg_trades", [])

        # 1..9 OHLCV / MTF / BTC modules
        st = _calc_supertrend(bars, atr_period=10, mult=3.0, buffer_atr_mult=0.15)
        adx = _calc_adx(bars, period=14)
        rsi = _calc_rsi_module(bars, period=14)
        ttm = _calc_ttm_squeeze(bars, length=20)
        vwap = _calc_session_vwap(bars)
        cvd = _calc_cvd(bars, agg_trades)
        fvg = _calc_unmitigated_fvg(bars)
        mtf = _calc_mtf_alignment(bars_1h, bars_4h)
        btc_guard = _calc_btc_dump_guard(btc_bars if btc_bars else bars)

        # 10. Orderbook Imbalance (OBI) via AccurateOBIEngine
        ob_raw = payload.get("orderbook") or {}
        obi_out = self.obi_engine.update({
            "symbol": symbol,
            "bids": ob_raw.get("bids", payload.get("bids", [])),
            "asks": ob_raw.get("asks", payload.get("asks", [])),
            "btc_dump_guard": btc_guard["veto_long"],
            "spot_perp_basis": payload.get("spot_perp_basis", payload.get("spotPerpBasis", 0.0)),
            "beta_support": payload.get("beta_support", payload.get("betaSupport", 0.0)),
            "oi_support": payload.get("oi_support", payload.get("oiSupport", 0.0)),
            "ema_period": payload.get("ema_period"),
            "z_threshold": payload.get("z_threshold"),
            "ts": payload.get("ts", time.time()),
        })
        obi_vote = 1 if obi_out["signal"] == "LONG" else (-1 if obi_out["signal"] == "SHORT" else 0)
        obi_sig = "BULLISH" if obi_vote == 1 else ("BEARISH" if obi_vote == -1 else "NEUTRAL")

        # Attach dynamic weight & reading summaries to every indicator
        def _attach(ind_id: str, obj: Dict[str, Any], summary: str, status: str = "ACTIVE") -> Dict[str, Any]:
            dw = self.get_dyn_weight(ind_id)
            return {
                **obj,
                "id": ind_id,
                "status": status,
                "dyn_weight": dw,
                "summary": summary,
            }

        mtf_boost_str = f" +{mtf['boost_pct']}%" if mtf["boost_pct"] > 0 else ""

        indicators: Dict[str, Dict[str, Any]] = {
            "tr_supertrend": _attach(
                "tr_supertrend",
                st,
                f"ST {st['trend']} · Line {st['supertrend_line']:.2f} · Buf {st['buffer_required']:.4f}",
            ),
            "tr_adx": _attach(
                "tr_adx",
                adx,
                f"ADX {adx['adx']:.1f} (+DI {adx['plus_di']:.1f} / -DI {adx['minus_di']:.1f}) · {adx['regime_gate']}",
            ),
            "osc_rsi_14": _attach(
                "osc_rsi_14",
                rsi,
                f"RSI {rsi['rsi']:.1f} / EMA5 {rsi['rsi_ema5']:.1f} · {rsi['divergence'] if rsi['divergence'] != 'NONE' else rsi['guard_flag']}",
            ),
            "osc_ttm_squeeze": _attach(
                "osc_ttm_squeeze",
                ttm,
                f"{ttm['state']} · Mom {ttm['linreg_momentum']:+.3f} · Slope {ttm['linreg_slope']:+.4f}",
            ),
            "of_session_vwap": _attach(
                "of_session_vwap",
                vwap,
                f"VWAP {vwap['vwap']:.2f} · Z {vwap['z_score']:+.2f}σ · {vwap['caution_flag']}",
            ),
            "of_cvd": _attach(
                "of_cvd",
                cvd,
                f"CVD 5s {cvd['cvd_slope_5']:+.2f} / 10s {cvd['cvd_slope_10']:+.2f} · {cvd['absorption_divergence']}",
            ),
            "smc_fvg": _attach(
                "smc_fvg",
                fvg,
                f"Bull {fvg['active_bull_count']} / Bear {fvg['active_bear_count']} FVG{' · PROX BOOST' if fvg['proximity_boost'] else ''}",
            ),
            "smc_mtf_align": _attach(
                "smc_mtf_align",
                mtf,
                f"1H {mtf['tf_1h']['trend']} / 4H {mtf['tf_4h']['trend']} · {mtf['aligned']}{mtf_boost_str}",
            ),
            "ml_btc_dump_guard": _attach(
                "ml_btc_dump_guard",
                btc_guard,
                f"BTC 1b {btc_guard['drop_1bar_pct']:+.2f}% / 4b {btc_guard['drop_4bar_pct']:+.2f}% · Vol {btc_guard['vol_ratio']:.2f}x · {btc_guard['state']}",
            ),
            "ml_obi_dom": _attach(
                "ml_obi_dom",
                {**obi_out, "vote": obi_vote, "signal": obi_sig, "obi_signal": obi_out["signal"]},
                f"OBI EMA {obi_out['obi_ema']:+.3f} · Z {obi_out['z_score']:+.2f} · {obi_out['reason']}",
                status="DATA_UNAVAILABLE" if obi_out.get("reason") == "EMPTY_ORDERBOOK" else "ACTIVE",
            ),
        }

        # Master Confluence Scoring Engine (8 directional indicators)
        total_weight = 0.0
        weighted_sum = 0.0
        agree_long = 0
        agree_short = 0

        for ind_id in SUPER_TEN_DIRECTIONAL_IDS:
            ind_obj = indicators[ind_id]
            w = float(ind_obj["dyn_weight"])
            v = int(ind_obj.get("vote", 0))
            total_weight += w
            weighted_sum += v * w
            if v == 1:
                agree_long += 1
            elif v == -1:
                agree_short += 1

        raw_score_pct = (weighted_sum / total_weight) * 100.0 if total_weight > 0 else 0.0
        mtf_boost_applied = False
        boosted_score_pct = raw_score_pct

        if raw_score_pct > 0 and mtf["aligned"] == "BULLISH" and mtf["boost_pct"] > 0:
            boosted_score_pct = min(100.0, raw_score_pct + mtf["boost_pct"])
            mtf_boost_applied = True
        elif raw_score_pct < 0 and mtf["aligned"] == "BEARISH" and mtf["boost_pct"] > 0:
            boosted_score_pct = max(-100.0, raw_score_pct - mtf["boost_pct"])
            mtf_boost_applied = True

        # Determine final direction + lifecycle status_label + veto flags
        direction = "NEUTRAL"
        status_label = "PENDING"
        veto_reasons: List[str] = []

        # Precompute 4 Hard Veto Filter metrics directly from primary bars
        vwap_z = _safe_float(vwap.get("z_score", 0.0))
        st_dist_atr = abs(_safe_float(st.get("distance_in_atr", 0.0)))
        rsi_val = _safe_float(rsi.get("rsi", 50.0))

        # Candle volume ratio vs previous 20-bar average (fallback to btc_guard vol_ratio if insufficient bars)
        if len(bars) >= 21:
            prev_vols = [_safe_float(b.get("volume", 0.0)) for b in bars[-21:-1]]
            avg_prev_vol = sum(prev_vols) / len(prev_vols) if prev_vols else 0.0
            last_vol = max(_safe_float(bars[-1].get("volume", 0.0)), _safe_float(bars[-2].get("volume", 0.0)))
            vol_ratio = (last_vol / avg_prev_vol) if avg_prev_vol > 0 else 1.0
        else:
            vol_ratio = _safe_float(btc_guard.get("vol_ratio", 1.0), 1.0)

        # EMA Ribbon (9/21/55) no-conflict check
        ema_ribbon_bias = "NEUTRAL"
        if len(bars) >= 25:
            closes_p = [b["close"] for b in bars]
            e9 = _ema_series(closes_p, 9)[-1]
            e21 = _ema_series(closes_p, 21)[-1]
            e55 = _ema_series(closes_p, min(55, len(closes_p)))[-1]
            last_px = closes_p[-1]
            if (e9 > e21 and e21 > e55) or (last_px > e21 and e9 > e21):
                ema_ribbon_bias = "BULLISH"
            elif (e9 < e21 and e21 < e55) or (last_px < e21 and e9 < e21):
                ema_ribbon_bias = "BEARISH"

        # Safety filter: count opposing directional votes + opposing guard warnings
        opposing_long = agree_short + (1 if btc_guard["veto_long"] else 0) + (1 if mtf["blocks_long"] else 0) + (1 if rsi["block_new_long"] else 0)
        opposing_short = agree_long + (1 if btc_guard.get("veto_short") else 0) + (1 if mtf["blocks_short"] else 0) + (1 if rsi["block_new_short"] else 0)

        def _apply_common_vetoes(side: str) -> None:
            if abs(vwap_z) > 1.35:
                veto_reasons.append(f"VWAP_STRETCH_VETO ({vwap_z:+.2f}σ > ±1.35σ)")
            if st_dist_atr > 2.2:
                veto_reasons.append(f"SUPERTREND_ATR_STRETCH_VETO ({st_dist_atr:.2f} ATR > 2.2)")
            if vol_ratio < 0.90:
                veto_reasons.append(f"MIN_VOLUME_RATIO_VETO ({vol_ratio:.2f}x < 0.90x)")
            if side == "LONG" and ema_ribbon_bias == "BEARISH":
                veto_reasons.append("EMA_RIBBON_CONFLICT_VETO (BEARISH vs LONG)")
            if side == "SHORT" and ema_ribbon_bias == "BULLISH":
                veto_reasons.append("EMA_RIBBON_CONFLICT_VETO (BULLISH vs SHORT)")

        if boosted_score_pct >= 65.0 and agree_long >= 5:
            if btc_guard["veto_long"]:
                veto_reasons.append("BTC_DUMP_GUARD")
            if mtf["blocks_long"]:
                veto_reasons.append("MTF_BEARISH_LOCK")
            if rsi["block_new_long"] or rsi_val > 63.0:
                veto_reasons.append(f"RSI_SAFE_ZONE_LONG_63 ({rsi_val:.1f} > 63)")
            if opposing_long >= 2:
                veto_reasons.append(f"OPPOSING_INDICATORS_VETO ({opposing_long}>=2)")
            _apply_common_vetoes("LONG")
            if veto_reasons:
                direction = "NEUTRAL"
                status_label = "VETOED"
            else:
                direction = "LONG"
                status_label = "ACTIVE"
        elif boosted_score_pct <= -65.0 and agree_short >= 5:
            if btc_guard.get("veto_short"):
                veto_reasons.append("BTC_PUMP_GUARD")
            if mtf["blocks_short"]:
                veto_reasons.append("MTF_BULLISH_LOCK")
            if rsi["block_new_short"] or rsi_val < 37.0:
                veto_reasons.append(f"RSI_SAFE_ZONE_SHORT_37 ({rsi_val:.1f} < 37)")
            if opposing_short >= 2:
                veto_reasons.append(f"OPPOSING_INDICATORS_VETO ({opposing_short}>=2)")
            _apply_common_vetoes("SHORT")
            if veto_reasons:
                direction = "NEUTRAL"
                status_label = "VETOED"
            else:
                direction = "SHORT"
                status_label = "ACTIVE"

        # Dynamic Risk Engine: SL = 1.5*ATR(14), 5x Max Leverage Cap, TP1 = exact +10% Net ROI (after 0.1% round-trip fee)
        atr14_series = _wilder_atr_series(bars, 14)
        atr14 = atr14_series[-1] if atr14_series else 0.0
        entry_price = bars[-1]["close"] if bars else _safe_float(obi_out.get("mid_price", 0.0))
        risk_dir = "SHORT" if (direction == "SHORT" or (direction == "NEUTRAL" and boosted_score_pct < 0)) else "LONG"
        try:
            requested_leverage = float(payload.get("leverage") or os.environ.get("DEFAULT_LEVERAGE") or 5.0)
        except (TypeError, ValueError):
            requested_leverage = 5.0
        if requested_leverage <= 0:
            requested_leverage = 5.0
        requested_leverage = min(5.0, requested_leverage)

        sl_dist = 1.5 * atr14
        if entry_price > 0 and sl_dist > 0:
            if risk_dir == "LONG":
                sl_price = max(entry_price * 0.5, entry_price - sl_dist)
            else:
                sl_price = entry_price + sl_dist
            sl_distance_pct = abs((sl_price - entry_price) / entry_price) * 100.0
            max_safe_leverage = max(1, int(math.floor(80.0 / sl_distance_pct))) if sl_distance_pct > 0 else 1

            # Risk Safety Guard: reject impossible high-leverage wide-SL setups
            if direction in ("LONG", "SHORT") and (
                sl_distance_pct > 10.0 or (sl_distance_pct > 3.5 and requested_leverage >= 15.0)
            ):
                veto_reasons.append(f"SL_DISTANCE_TOO_WIDE ({sl_distance_pct:.2f}% > safe limit)")
                direction = "NEUTRAL"
                status_label = "VETOED"

            leverage = float(min(int(requested_leverage), max_safe_leverage))
            if leverage < 1.0:
                leverage = 1.0
            tp1_spot_move = (0.10 / leverage) + 0.001
            if risk_dir == "LONG":
                tp1_price = entry_price * (1.0 + tp1_spot_move)
                tp2_price = max(entry_price + 2.5 * sl_dist, tp1_price * 1.005)
            else:
                tp1_price = max(entry_price * 0.05, entry_price * (1.0 - tp1_spot_move))
                tp2_price = max(entry_price * 0.05, min(entry_price - 2.5 * sl_dist, tp1_price * 0.995))
        else:
            sl_price = tp1_price = tp2_price = 0.0
            sl_distance_pct = 0.0
            max_safe_leverage = 1
            leverage = 1.0

        rr_tp1 = round(abs(tp1_price - entry_price) / sl_dist, 2) if sl_dist > 0 else 0.0

        return {
            "symbol": symbol,
            "direction": direction,
            "status": status_label,
            "status_label": status_label,
            "ts": int(time.time() * 1000),
            "master": {
                "signal": direction,
                "direction": direction,
                "status": status_label,
                "status_label": status_label,
                "score_pct": round(boosted_score_pct, 1),
                "raw_score_pct": round(raw_score_pct, 1),
                "agree_long": agree_long,
                "agree_short": agree_short,
                "opposing_long": opposing_long,
                "opposing_short": opposing_short,
                "directional_total": len(SUPER_TEN_DIRECTIONAL_IDS),
                "mtf_boost_applied": mtf_boost_applied,
                "veto_reasons": veto_reasons,
                "threshold_pct": 65.0,
                "min_agree": 5,
            },
            "risk": {
                "direction": risk_dir,
                "leverage": leverage,
                "max_safe_leverage": max_safe_leverage,
                "sl_distance_pct": round(sl_distance_pct, 3),
                "entry_price": round(entry_price, 8),
                "atr14": round(atr14, 8),
                "sl_price": round(sl_price, 8),
                "tp1_price": round(tp1_price, 8),
                "tp2_price": round(tp2_price, 8),
                "rr_tp1": rr_tp1,
                "rr_tp2": 2.5,
            },
            "indicators": indicators,
            "obi": obi_out,
        }


def main() -> None:
    engines: Dict[str, SuperTenEngine] = {}
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        req_id = None
        try:
            payload = json.loads(text)
            if not isinstance(payload, dict):
                raise ValueError("Expected JSON object payload")
            req_id = payload.get("reqId")
            sym = str(payload.get("symbol", "BTCUSDT")).upper().strip() or "BTCUSDT"
            if sym not in engines:
                engines[sym] = SuperTenEngine()
            eng = engines[sym]

            if payload.get("cmd") == "record_outcome":
                ind_id = str(payload.get("indicator_id", payload.get("indicatorId", "ml_obi_dom")))
                dw = eng.record_outcome(ind_id, payload.get("outcome"))
                out: Dict[str, Any] = {
                    "ok": True,
                    "symbol": sym,
                    "indicator_id": ind_id,
                    "dyn_weight": dw,
                }
            else:
                out = eng.evaluate(payload)

            if req_id is not None:
                out["reqId"] = req_id
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            err_obj: Dict[str, Any] = {
                "ok": False,
                "error": str(exc),
                "master": {
                    "signal": "NEUTRAL",
                    "direction": "NEUTRAL",
                    "status": "PENDING",
                    "status_label": "PENDING",
                    "score_pct": 0.0,
                    "agree_long": 0,
                    "agree_short": 0,
                    "directional_total": 8,
                    "veto_reasons": [f"ENGINE_ERROR: {exc}"],
                },
            }
            if req_id is not None:
                err_obj["reqId"] = req_id
            sys.stdout.write(json.dumps(err_obj) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
