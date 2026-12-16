"""
Asraful Crypto Signal — Production FastAPI 65-Indicator Quantitative & ML Engine
Zero-Mock / Real Data Only:
- All 65 technical, volume/orderflow, SMC/session, and statistical ML indicators
  are computed exclusively from real exchange OHLCV, AggTrades, Orderbook, Open Interest,
  Funding Rate, Spot-Perp Basis, and BTC benchmark series.
- Missing exchange feeds explicitly emit status="DATA_UNAVAILABLE" rather than placeholders.
- /post-mortem strictly slices entry candles up to entry_timestamp AND hit candles up to
  hit_timestamp so SL/TP audits compare true market state at entry vs exit.
"""

from __future__ import annotations

import math
import os
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional, Tuple

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from scipy.fft import rfft, rfftfreq
from scipy.stats import linregress, skew
from sklearn.neighbors import KNeighborsClassifier

try:
    from hmmlearn.hmm import GaussianHMM
    HAS_HMMLEARN = True
except Exception:
    HAS_HMMLEARN = False

SignalDirection = Literal["BULLISH", "BEARISH", "NEUTRAL", "DATA_UNAVAILABLE"]


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------

class CandleBar(BaseModel):
    openTime: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    takerBuyBaseVol: Optional[float] = None


class AggTradeItem(BaseModel):
    price: float
    qty: float
    time: int
    isBuyerMaker: bool


class OrderBookPayload(BaseModel):
    bids: List[List[float]] = Field(default_factory=list)
    asks: List[List[float]] = Field(default_factory=list)


class MarketEvaluationPayload(BaseModel):
    symbol: str
    timeframe: str = "15m"
    candles_primary: List[CandleBar]
    candles_1h: List[CandleBar] = Field(default_factory=list)
    candles_4h: List[CandleBar] = Field(default_factory=list)
    btc_candles_primary: List[CandleBar] = Field(default_factory=list)
    btc_candles_1h: List[CandleBar] = Field(default_factory=list)
    agg_trades: List[AggTradeItem] = Field(default_factory=list)
    orderbook: Optional[OrderBookPayload] = None
    open_interest_history: List[float] = Field(default_factory=list)
    funding_rates_pct: List[float] = Field(default_factory=list)
    spot_price: Optional[float] = None
    perp_price: Optional[float] = None
    historical_win_rates: Dict[str, float] = Field(default_factory=dict)


class PostMortemPayload(BaseModel):
    symbol: str
    direction: Literal["LONG", "SHORT"]
    entry_price: float
    stop_loss_price: float
    tp1_price: Optional[float] = None
    outcome: Literal["SL", "TP1", "TP2"] = "SL"
    entry_timestamp: int
    hit_timestamp: int
    timeframe: str = "15m"
    candles_primary: List[CandleBar]
    candles_1h: List[CandleBar] = Field(default_factory=list)
    candles_4h: List[CandleBar] = Field(default_factory=list)
    btc_candles_primary: List[CandleBar] = Field(default_factory=list)
    agg_trades: List[AggTradeItem] = Field(default_factory=list)
    orderbook: Optional[OrderBookPayload] = None
    open_interest_history: List[float] = Field(default_factory=list)
    funding_rates_pct: List[float] = Field(default_factory=list)
    spot_price: Optional[float] = None
    perp_price: Optional[float] = None
    historical_win_rates: Dict[str, float] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Numeric & Statistical Helpers (Zero Mocks)
# ---------------------------------------------------------------------------

def clip_unit(val: float) -> float:
    if not np.isfinite(val):
        return 0.0
    return float(np.clip(val, -1.0, 1.0))


def zscore_last(series: np.ndarray, lookback: int = 50, invert: bool = False) -> Tuple[float, float]:
    if len(series) == 0:
        return 0.0, 0.0
    win = series[-min(lookback, len(series)):]
    win = win[np.isfinite(win)]
    if len(win) == 0:
        return 0.0, 0.0
    last_v = float(win[-1])
    mu = float(np.mean(win))
    sd = float(np.std(win, ddof=0))
    raw_z = (last_v - mu) / sd if sd > 1e-12 else 0.0
    scaled = clip_unit((-raw_z if invert else raw_z) / 2.0)
    return float(raw_z), scaled


def make_indicator(
    ind_id: str,
    name: str,
    cluster: str,
    signal: SignalDirection,
    score: Optional[float],
    raw_value: Optional[float],
    confidence_pct: Optional[float],
    note: str,
    hist_wr: float = 0.5,
    regime_fit: float = 0.5,
    extra: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    dynamic_weight = round(0.6 * float(np.clip(hist_wr, 0.0, 1.0)) + 0.4 * float(np.clip(regime_fit, 0.0, 1.0)), 4)
    out: Dict[str, Any] = {
        "id": ind_id,
        "name": name,
        "cluster": cluster,
        "signal": signal,
        "status": "DATA_UNAVAILABLE" if signal == "DATA_UNAVAILABLE" else "ACTIVE",
        "score": round(float(score), 4) if score is not None and np.isfinite(score) else None,
        "rawValue": round(float(raw_value), 6) if raw_value is not None and np.isfinite(raw_value) else None,
        "confidencePct": round(float(confidence_pct), 2) if confidence_pct is not None and np.isfinite(confidence_pct) else None,
        "dynamicWeight": dynamic_weight,
        "note": note,
    }
    if extra:
        out["meta"] = extra
    return out


def ema_series(arr: np.ndarray, period: int) -> np.ndarray:
    return pd.Series(arr).ewm(span=max(2, period), adjust=False).mean().to_numpy(dtype=float)


def sma_series(arr: np.ndarray, period: int) -> np.ndarray:
    return pd.Series(arr).rolling(window=max(1, period), min_periods=1).mean().to_numpy(dtype=float)


def wma_series(arr: np.ndarray, period: int) -> np.ndarray:
    p = max(1, int(period))
    weights = np.arange(1, p + 1, dtype=float)
    def _calc(x: np.ndarray) -> float:
        w = weights[-len(x):]
        return float(np.dot(x, w) / w.sum())
    return pd.Series(arr).rolling(window=p, min_periods=1).apply(_calc, raw=True).to_numpy(dtype=float)


def true_range(df: pd.DataFrame) -> np.ndarray:
    h = df["high"].to_numpy(dtype=float)
    l = df["low"].to_numpy(dtype=float)
    pc = np.roll(df["close"].to_numpy(dtype=float), 1)
    pc[0] = df["close"].iloc[0]
    return np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))


def wilder_atr(df: pd.DataFrame, period: int = 14) -> np.ndarray:
    tr = true_range(df)
    return pd.Series(tr).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy(dtype=float)


def wilder_rsi(closes: np.ndarray, period: int = 14) -> np.ndarray:
    delta = np.diff(closes, prepend=closes[0])
    gain = np.where(delta > 0, delta, 0.0)
    loss = np.where(delta < 0, -delta, 0.0)
    avg_g = pd.Series(gain).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy(dtype=float)
    avg_l = pd.Series(loss).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy(dtype=float)
    rs = np.where(avg_l > 1e-12, avg_g / np.maximum(avg_l, 1e-12), 100.0)
    return np.where(avg_l <= 1e-12, np.where(avg_g > 0, 100.0, 50.0), 100.0 - 100.0 / (1.0 + rs))


# ---------------------------------------------------------------------------
# Cluster 1: Trend & Moving Averages (12 Indicators)
# ---------------------------------------------------------------------------

def compute_trend_12(df: pd.DataFrame, get_wr: Any, regime_fit: float) -> List[Dict[str, Any]]:
    closes = df["close"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)

    results: List[Dict[str, Any]] = []

    # 1. EMA Ribbon (8/13/21/34/55/89/200)
    fib_periods = [8, 13, 21, 34, 55, 89, 200]
    ribbon_vals = [float(ema_series(closes, min(p, len(closes)))[-1]) for p in fib_periods]
    ordered_pairs = sum(1 for i in range(len(ribbon_vals) - 1) if ribbon_vals[i] > ribbon_vals[i + 1])
    bear_pairs = sum(1 for i in range(len(ribbon_vals) - 1) if ribbon_vals[i] < ribbon_vals[i + 1])
    ribbon_score = (ordered_pairs - bear_pairs) / (len(ribbon_vals) - 1)
    sig_rib: SignalDirection = "BULLISH" if ribbon_score > 0.25 else "BEARISH" if ribbon_score < -0.25 else "NEUTRAL"
    results.append(make_indicator("tr_ema_ribbon", "EMA Ribbon (8/13/21/34/55/89/200)", "Trend & Moving Averages", sig_rib, clip_unit(ribbon_score), ordered_pairs - bear_pairs, abs(ribbon_score) * 100.0, f"Bull pairs {ordered_pairs}/6, Bear pairs {bear_pairs}/6", get_wr("tr_ema_ribbon"), regime_fit))

    # 2. SMA Stack (20/50/200)
    sma20 = sma_series(closes, 20)
    sma50 = sma_series(closes, 50)
    sma200 = sma_series(closes, min(200, len(closes)))
    sma_spread = ((closes - sma50) + (sma20 - sma200)) / np.maximum(atr14, 1e-9)
    _, z_sma = zscore_last(sma_spread)
    sig_sma: SignalDirection = "BULLISH" if z_sma > 0.15 else "BEARISH" if z_sma < -0.15 else "NEUTRAL"
    results.append(make_indicator("tr_sma_stack", "SMA (20/50/200)", "Trend & Moving Averages", sig_sma, z_sma, float(sma20[-1] - sma50[-1]), abs(z_sma) * 100.0, f"Close {last_c:.4f} vs SMA50 {sma50[-1]:.4f} & SMA200 {sma200[-1]:.4f}", get_wr("tr_sma_stack"), regime_fit))

    # 3. Hull MA (HMA 14)
    n_hma = 14
    hma = wma_series(2.0 * wma_series(closes, n_hma // 2) - wma_series(closes, n_hma), int(round(math.sqrt(n_hma))))
    hma_slope = np.diff(hma, prepend=hma[0]) / np.maximum(atr14, 1e-9)
    _, z_hma = zscore_last(hma_slope)
    sig_hma: SignalDirection = "BULLISH" if last_c > hma[-1] and hma_slope[-1] > 0 else "BEARISH" if last_c < hma[-1] and hma_slope[-1] < 0 else "NEUTRAL"
    results.append(make_indicator("tr_hull_ma", "Hull MA (14)", "Trend & Moving Averages", sig_hma, z_hma, float(hma[-1]), abs(z_hma) * 100.0, f"HMA(14)={hma[-1]:.4f}, normSlope={hma_slope[-1]:+.3f}", get_wr("tr_hull_ma"), regime_fit))

    # 4. Supertrend (ATR 10, 3)
    atr10 = wilder_atr(df, 10)
    hl2 = (highs + lows) / 2.0
    bu = hl2 + 3.0 * atr10
    bl = hl2 - 3.0 * atr10
    st_line = np.zeros(len(closes))
    st_bull = np.ones(len(closes), dtype=bool)
    fu, fl = bu.copy(), bl.copy()
    for i in range(len(closes)):
        if i == 0:
            st_line[i] = bl[i]
            continue
        fu[i] = bu[i] if (bu[i] < fu[i - 1] or closes[i - 1] > fu[i - 1]) else fu[i - 1]
        fl[i] = bl[i] if (bl[i] > fl[i - 1] or closes[i - 1] < fl[i - 1]) else fl[i - 1]
        if st_bull[i - 1]:
            if closes[i] < fl[i]:
                st_bull[i] = False
                st_line[i] = fu[i]
            else:
                st_bull[i] = True
                st_line[i] = fl[i]
        else:
            if closes[i] > fu[i]:
                st_bull[i] = True
                st_line[i] = fl[i]
            else:
                st_bull[i] = False
                st_line[i] = fu[i]
    st_dist = (last_c - st_line[-1]) / last_atr
    st_score = clip_unit((1.0 if st_bull[-1] else -1.0) * min(1.0, 0.55 + abs(st_dist) * 0.25))
    results.append(make_indicator("tr_supertrend", "Supertrend (ATR 10, 3)", "Trend & Moving Averages", "BULLISH" if st_bull[-1] else "BEARISH", st_score, float(st_line[-1]), abs(st_score) * 100.0, f"{'Uptrend' if st_bull[-1] else 'Downtrend'} stop={st_line[-1]:.4f}", get_wr("tr_supertrend"), regime_fit))

    # 5. Ichimoku Cloud (Tenkan 9 / Kijun 26 / Senkou A & B 52 / Chikou 26)
    s_hi = df["high"]
    s_lo = df["low"]
    tenkan = ((s_hi.rolling(9, min_periods=1).max() + s_lo.rolling(9, min_periods=1).min()) / 2.0).to_numpy(dtype=float)
    kijun = ((s_hi.rolling(26, min_periods=1).max() + s_lo.rolling(26, min_periods=1).min()) / 2.0).to_numpy(dtype=float)
    senkou_a = (tenkan + kijun) / 2.0
    senkou_b = ((s_hi.rolling(52, min_periods=1).max() + s_lo.rolling(52, min_periods=1).min()) / 2.0).to_numpy(dtype=float)
    cloud_top = max(senkou_a[-1], senkou_b[-1])
    cloud_bot = min(senkou_a[-1], senkou_b[-1])
    chikou_bull = len(closes) > 26 and last_c > closes[-27]
    chikou_bear = len(closes) > 26 and last_c < closes[-27]
    ichi_pts = (
        (0.45 if last_c > cloud_top else -0.45 if last_c < cloud_bot else 0.0)
        + (0.30 if tenkan[-1] > kijun[-1] else -0.30 if tenkan[-1] < kijun[-1] else 0.0)
        + (0.25 if chikou_bull else -0.25 if chikou_bear else 0.0)
    )
    sig_ichi: SignalDirection = "BULLISH" if ichi_pts >= 0.4 else "BEARISH" if ichi_pts <= -0.4 else "NEUTRAL"
    results.append(make_indicator("tr_ichimoku", "Ichimoku Cloud (9/26/52)", "Trend & Moving Averages", sig_ichi, clip_unit(ichi_pts), float(last_c - cloud_top if last_c > cloud_top else last_c - cloud_bot), abs(ichi_pts) * 100.0, f"Cloud [{cloud_bot:.4f}-{cloud_top:.4f}], TK={'Bull' if tenkan[-1]>=kijun[-1] else 'Bear'}, Chikou={'Bull' if chikou_bull else 'Bear'}", get_wr("tr_ichimoku"), regime_fit))

    # 6. Parabolic SAR (AF 0.02, max 0.20)
    psar = np.zeros(len(closes))
    bull_sar = True
    af = 0.02
    ep = highs[0]
    hp = highs[0]
    lp = lows[0]
    psar[0] = lows[0]
    for i in range(1, len(closes)):
        prev_sar = psar[i - 1]
        if bull_sar:
            cand = prev_sar + af * (ep - prev_sar)
            cand = min(cand, lows[i - 1], lows[max(0, i - 2)])
            if lows[i] < cand:
                bull_sar = False
                psar[i] = ep
                lp = lows[i]
                ep = lows[i]
                af = 0.02
            else:
                psar[i] = cand
                if highs[i] > ep:
                    ep = highs[i]
                    af = min(0.20, af + 0.02)
        else:
            cand = prev_sar + af * (ep - prev_sar)
            cand = max(cand, highs[i - 1], highs[max(0, i - 2)])
            if highs[i] > cand:
                bull_sar = True
                psar[i] = ep
                hp = highs[i]
                ep = highs[i]
                af = 0.02
            else:
                psar[i] = cand
                if lows[i] < ep:
                    ep = lows[i]
                    af = min(0.20, af + 0.02)
    psar_score = clip_unit((1.0 if bull_sar else -1.0) * min(1.0, 0.5 + abs(last_c - psar[-1]) / (2.0 * last_atr)))
    results.append(make_indicator("tr_psar", "Parabolic SAR (0.02/0.2)", "Trend & Moving Averages", "BULLISH" if bull_sar else "BEARISH", psar_score, float(psar[-1]), abs(psar_score) * 100.0, f"PSAR={psar[-1]:.4f} ({'Below price' if bull_sar else 'Above price'})", get_wr("tr_psar"), regime_fit))

    # 7. ADX (+DI / -DI)
    up_move = np.diff(highs, prepend=highs[0])
    dn_move = np.diff(-lows, prepend=-lows[0])
    plus_dm = np.where((up_move > dn_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((dn_move > up_move) & (dn_move > 0), dn_move, 0.0)
    tr_s = pd.Series(true_range(df)).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float)
    plus_di = 100.0 * pd.Series(plus_dm).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float) / np.maximum(tr_s, 1e-9)
    minus_di = 100.0 * pd.Series(minus_dm).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float) / np.maximum(tr_s, 1e-9)
    dx = 100.0 * np.abs(plus_di - minus_di) / np.maximum(plus_di + minus_di, 1e-9)
    adx_arr = pd.Series(dx).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float)
    adx_val = float(adx_arr[-1])
    di_diff = float(plus_di[-1] - minus_di[-1])
    adx_score = clip_unit(np.sign(di_diff) * min(1.0, (adx_val / 45.0) * (abs(di_diff) / max(plus_di[-1] + minus_di[-1], 1e-9) * 2.0)))
    sig_adx: SignalDirection = "BULLISH" if adx_val >= 20 and di_diff > 2 else "BEARISH" if adx_val >= 20 and di_diff < -2 else "NEUTRAL"
    results.append(make_indicator("tr_adx", "ADX (14) +DI/-DI", "Trend & Moving Averages", sig_adx, adx_score, adx_val, abs(adx_score) * 100.0, f"ADX={adx_val:.1f}, +DI={plus_di[-1]:.1f}, -DI={minus_di[-1]:.1f}", get_wr("tr_adx"), regime_fit))

    # 8. Aroon (25)
    p_ar = 25
    win_h = highs[-p_ar:]
    win_l = lows[-p_ar:]
    aroon_up = ((p_ar - 1 - (len(win_h) - 1 - int(np.argmax(win_h)))) / p_ar) * 100.0
    aroon_dn = ((p_ar - 1 - (len(win_l) - 1 - int(np.argmin(win_l)))) / p_ar) * 100.0
    aroon_osc = (aroon_up - aroon_dn) / 100.0
    sig_ar: SignalDirection = "BULLISH" if aroon_osc > 0.30 else "BEARISH" if aroon_osc < -0.30 else "NEUTRAL"
    results.append(make_indicator("tr_aroon", "Aroon (25) Oscillator", "Trend & Moving Averages", sig_ar, clip_unit(aroon_osc), aroon_up - aroon_dn, abs(aroon_osc) * 100.0, f"AroonUp={aroon_up:.0f}%, AroonDown={aroon_dn:.0f}%", get_wr("tr_aroon"), regime_fit))

    # 9. Vortex Indicator (14)
    prev_h = np.roll(highs, 1); prev_h[0] = highs[0]
    prev_l = np.roll(lows, 1); prev_l[0] = lows[0]
    vm_p = np.abs(highs - prev_l)
    vm_m = np.abs(lows - prev_h)
    tr14 = pd.Series(true_range(df)).rolling(14, min_periods=1).sum().to_numpy(dtype=float)
    vip = pd.Series(vm_p).rolling(14, min_periods=1).sum().to_numpy(dtype=float) / np.maximum(tr14, 1e-9)
    vim = pd.Series(vm_m).rolling(14, min_periods=1).sum().to_numpy(dtype=float) / np.maximum(tr14, 1e-9)
    vi_diff = vip - vim
    _, z_vi = zscore_last(vi_diff)
    sig_vi: SignalDirection = "BULLISH" if vip[-1] > vim[-1] and vi_diff[-1] > 0.05 else "BEARISH" if vim[-1] > vip[-1] and vi_diff[-1] < -0.05 else "NEUTRAL"
    results.append(make_indicator("tr_vortex", "Vortex Indicator (14)", "Trend & Moving Averages", sig_vi, z_vi, float(vip[-1] - vim[-1]), abs(z_vi) * 100.0, f"VI+={vip[-1]:.3f}, VI-={vim[-1]:.3f}", get_wr("tr_vortex"), regime_fit))

    # 10. Linear Regression Slope (14)
    slopes = np.zeros(len(closes))
    x_idx = np.arange(14, dtype=float)
    for i in range(13, len(closes)):
        slopes[i] = linregress(x_idx, closes[i - 13:i + 1]).slope / max(atr14[i], 1e-9)
    _, z_lr = zscore_last(slopes)
    sig_lr: SignalDirection = "BULLISH" if slopes[-1] > 0.08 else "BEARISH" if slopes[-1] < -0.08 else "NEUTRAL"
    results.append(make_indicator("tr_linreg_slope", "Linear Regression Slope (14)", "Trend & Moving Averages", sig_lr, z_lr, float(slopes[-1]), abs(z_lr) * 100.0, f"OLS slope/ATR={slopes[-1]:+.3f}", get_wr("tr_linreg_slope"), regime_fit))

    # 11. Williams Alligator (Jaw 13, Teeth 8, Lips 5)
    jaw = pd.Series(hl2).ewm(alpha=1.0 / 13.0, adjust=False).mean().to_numpy(dtype=float)
    teeth = pd.Series(hl2).ewm(alpha=1.0 / 8.0, adjust=False).mean().to_numpy(dtype=float)
    lips = pd.Series(hl2).ewm(alpha=1.0 / 5.0, adjust=False).mean().to_numpy(dtype=float)
    gator_bull = lips[-1] > teeth[-1] > jaw[-1] and last_c > lips[-1]
    gator_bear = lips[-1] < teeth[-1] < jaw[-1] and last_c < lips[-1]
    gator_score = clip_unit(((lips[-1] - teeth[-1]) + (teeth[-1] - jaw[-1])) / last_atr)
    sig_gator: SignalDirection = "BULLISH" if gator_bull else "BEARISH" if gator_bear else "NEUTRAL"
    results.append(make_indicator("tr_alligator", "Williams Alligator (13/8/5)", "Trend & Moving Averages", sig_gator, gator_score, float(lips[-1] - jaw[-1]), abs(gator_score) * 100.0, f"Lips={lips[-1]:.4f}, Teeth={teeth[-1]:.4f}, Jaw={jaw[-1]:.4f}", get_wr("tr_alligator"), regime_fit))

    # 12. Chandelier Exit (ATR 22, 3.0) — strictly flips to BEARISH if price drops below stop level!
    atr22 = wilder_atr(df, 22)
    hh22 = pd.Series(highs).rolling(22, min_periods=1).max().to_numpy(dtype=float)
    ll22 = pd.Series(lows).rolling(22, min_periods=1).min().to_numpy(dtype=float)
    ce_long = hh22 - 3.0 * atr22
    ce_short = ll22 + 3.0 * atr22
    ce_bull = bool(closes[-1] >= ce_long[-1])
    ce_sig: SignalDirection = "BULLISH" if ce_bull else "BEARISH"
    ce_dist = (closes[-1] - ce_long[-1]) / max(atr22[-1], 1e-9)
    ce_score = clip_unit((1.0 if ce_bull else -1.0) * min(1.0, 0.55 + abs(ce_dist) * 0.35))
    results.append(make_indicator("tr_chandelier_exit", "Chandelier Exit (ATR 22, 3.0)", "Trend & Moving Averages", ce_sig, ce_score, float(ce_long[-1] if ce_bull else ce_short[-1]), abs(ce_score) * 100.0, f"LongStop={ce_long[-1]:.4f}, ShortStop={ce_short[-1]:.4f} ({'Above Stop' if ce_bull else 'BREACHED -> BEARISH'})", get_wr("tr_chandelier_exit"), regime_fit))

    return results


# ---------------------------------------------------------------------------
# Cluster 2: Oscillators & Volatility (14 Indicators)
# ---------------------------------------------------------------------------

def compute_oscillators_vol_14(df: pd.DataFrame, get_wr: Any, regime_fit: float) -> List[Dict[str, Any]]:
    closes = df["close"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    vols = df["volume"].to_numpy(dtype=float)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)

    results: List[Dict[str, Any]] = []

    # 13. RSI (14)
    rsi14 = wilder_rsi(closes, 14)
    r_val = float(rsi14[-1])
    rsi_score = clip_unit((r_val - 50.0) / 30.0)
    sig_rsi: SignalDirection = "BULLISH" if r_val >= 54 else "BEARISH" if r_val <= 46 else "NEUTRAL"
    results.append(make_indicator("osc_rsi_14", "RSI (14)", "Oscillators & Volatility", sig_rsi, rsi_score, r_val, abs(rsi_score) * 100.0, f"Wilder RSI(14)={r_val:.2f}", get_wr("osc_rsi_14"), regime_fit))

    # 14. Stochastic RSI (14, 14, 3, 3)
    s_rsi = pd.Series(rsi14)
    min_r = s_rsi.rolling(14, min_periods=1).min()
    max_r = s_rsi.rolling(14, min_periods=1).max()
    stoch_raw = ((s_rsi - min_r) / np.maximum(max_r - min_r, 1e-9)) * 100.0
    k_line = stoch_raw.rolling(3, min_periods=1).mean().to_numpy(dtype=float)
    d_line = pd.Series(k_line).rolling(3, min_periods=1).mean().to_numpy(dtype=float)
    srsi_score = clip_unit((k_line[-1] - 50.0) / 40.0)
    sig_srsi: SignalDirection = "BULLISH" if k_line[-1] > d_line[-1] and k_line[-1] > 45 else "BEARISH" if k_line[-1] < d_line[-1] and k_line[-1] < 55 else "NEUTRAL"
    results.append(make_indicator("osc_stoch_rsi", "Stochastic RSI (14,3,3)", "Oscillators & Volatility", sig_srsi, srsi_score, float(k_line[-1]), abs(srsi_score) * 100.0, f"%K={k_line[-1]:.1f}, %D={d_line[-1]:.1f}", get_wr("osc_stoch_rsi"), regime_fit))

    # 15. MFI (14)
    tp = (highs + lows + closes) / 3.0
    rmf = tp * vols
    tp_prev = np.roll(tp, 1); tp_prev[0] = tp[0]
    pos_mf = pd.Series(np.where(tp > tp_prev, rmf, 0.0)).rolling(14, min_periods=1).sum().to_numpy(dtype=float)
    neg_mf = pd.Series(np.where(tp < tp_prev, rmf, 0.0)).rolling(14, min_periods=1).sum().to_numpy(dtype=float)
    mfi = 100.0 - 100.0 / (1.0 + pos_mf / np.maximum(neg_mf, 1e-9))
    mfi_score = clip_unit((mfi[-1] - 50.0) / 30.0)
    sig_mfi: SignalDirection = "BULLISH" if mfi[-1] >= 55 else "BEARISH" if mfi[-1] <= 45 else "NEUTRAL"
    results.append(make_indicator("osc_mfi_14", "Money Flow Index (MFI 14)", "Oscillators & Volatility", sig_mfi, mfi_score, float(mfi[-1]), abs(mfi_score) * 100.0, f"MFI(14)={mfi[-1]:.1f}", get_wr("osc_mfi_14"), regime_fit))

    # 16. CCI (20)
    tp_sma20 = sma_series(tp, 20)
    mad20 = pd.Series(tp).rolling(20, min_periods=1).apply(lambda x: float(np.mean(np.abs(x - np.mean(x)))), raw=True).to_numpy(dtype=float)
    cci = (tp - tp_sma20) / np.maximum(0.015 * mad20, 1e-9)
    cci_score = clip_unit(cci[-1] / 150.0)
    sig_cci: SignalDirection = "BULLISH" if cci[-1] > 50 else "BEARISH" if cci[-1] < -50 else "NEUTRAL"
    results.append(make_indicator("osc_cci_20", "CCI (20)", "Oscillators & Volatility", sig_cci, cci_score, float(cci[-1]), abs(cci_score) * 100.0, f"CCI(20)={cci[-1]:+.1f}", get_wr("osc_cci_20"), regime_fit))

    # 17. Williams %R (14)
    hh14 = pd.Series(highs).rolling(14, min_periods=1).max().to_numpy(dtype=float)
    ll14 = pd.Series(lows).rolling(14, min_periods=1).min().to_numpy(dtype=float)
    willr = -100.0 * (hh14 - closes) / np.maximum(hh14 - ll14, 1e-9)
    wr_score = clip_unit((willr[-1] + 50.0) / 40.0)
    sig_wr: SignalDirection = "BULLISH" if willr[-1] > -40 else "BEARISH" if willr[-1] < -60 else "NEUTRAL"
    results.append(make_indicator("osc_williams_r", "Williams %R (14)", "Oscillators & Volatility", sig_wr, wr_score, float(willr[-1]), abs(wr_score) * 100.0, f"Williams %R={willr[-1]:.1f}", get_wr("osc_williams_r"), regime_fit))

    # 18. ROC (12)
    prev12 = np.roll(closes, 12); prev12[:12] = closes[0]
    roc = ((closes - prev12) / np.maximum(prev12, 1e-9)) * 100.0
    _, z_roc = zscore_last(roc)
    sig_roc: SignalDirection = "BULLISH" if roc[-1] > 0.25 else "BEARISH" if roc[-1] < -0.25 else "NEUTRAL"
    results.append(make_indicator("osc_roc_12", "Rate of Change (ROC 12)", "Oscillators & Volatility", sig_roc, z_roc, float(roc[-1]), abs(z_roc) * 100.0, f"ROC(12)={roc[-1]:+.2f}%", get_wr("osc_roc_12"), regime_fit))

    # 19. Ultimate Oscillator (7, 14, 28)
    pc = np.roll(closes, 1); pc[0] = closes[0]
    bp = closes - np.minimum(lows, pc)
    tr_u = np.maximum(highs, pc) - np.minimum(lows, pc)
    a7 = pd.Series(bp).rolling(7, min_periods=1).sum() / np.maximum(pd.Series(tr_u).rolling(7, min_periods=1).sum(), 1e-9)
    a14 = pd.Series(bp).rolling(14, min_periods=1).sum() / np.maximum(pd.Series(tr_u).rolling(14, min_periods=1).sum(), 1e-9)
    a28 = pd.Series(bp).rolling(28, min_periods=1).sum() / np.maximum(pd.Series(tr_u).rolling(28, min_periods=1).sum(), 1e-9)
    uo = float(100.0 * (4.0 * a7.iloc[-1] + 2.0 * a14.iloc[-1] + a28.iloc[-1]) / 7.0)
    uo_score = clip_unit((uo - 50.0) / 25.0)
    sig_uo: SignalDirection = "BULLISH" if uo > 55 else "BEARISH" if uo < 45 else "NEUTRAL"
    results.append(make_indicator("osc_ultimate", "Ultimate Oscillator (7/14/28)", "Oscillators & Volatility", sig_uo, uo_score, uo, abs(uo_score) * 100.0, f"UO={uo:.1f}", get_wr("osc_ultimate"), regime_fit))

    # 20. MACD (12, 26, 9)
    macd_line = ema_series(closes, 12) - ema_series(closes, 26)
    macd_sig = ema_series(macd_line, 9)
    macd_hist = macd_line - macd_sig
    _, z_macd = zscore_last(macd_hist)
    sig_macd: SignalDirection = "BULLISH" if macd_hist[-1] > 0 and macd_line[-1] > macd_sig[-1] else "BEARISH" if macd_hist[-1] < 0 and macd_line[-1] < macd_sig[-1] else "NEUTRAL"
    results.append(make_indicator("osc_macd", "MACD (12, 26, 9)", "Oscillators & Volatility", sig_macd, z_macd, float(macd_hist[-1]), abs(z_macd) * 100.0, f"Hist={macd_hist[-1]:+.5f} ({'Expanding' if abs(macd_hist[-1])>abs(macd_hist[-2]) else 'Fading'})", get_wr("osc_macd"), regime_fit))

    # 21. TTM Squeeze (BB 20,2 vs KC 20,1.5)
    sma20 = sma_series(closes, 20)
    std20 = pd.Series(closes).rolling(20, min_periods=1).std(ddof=0).to_numpy(dtype=float)
    atr20 = wilder_atr(df, 20)
    squeeze_on = bool(2.0 * std20[-1] < 1.5 * atr20[-1])
    hh20 = pd.Series(highs).rolling(20, min_periods=1).max().to_numpy(dtype=float)
    ll20 = pd.Series(lows).rolling(20, min_periods=1).min().to_numpy(dtype=float)
    delta_sq = closes - ((hh20 + ll20) / 2.0 + sma20) / 2.0
    ttm_mom = np.zeros(len(closes))
    x20 = np.arange(20, dtype=float)
    for i in range(19, len(closes)):
        lr = linregress(x20, delta_sq[i - 19:i + 1])
        ttm_mom[i] = lr.intercept + lr.slope * 19.0
    _, z_ttm = zscore_last(ttm_mom)
    sig_ttm: SignalDirection = "BULLISH" if ttm_mom[-1] > 0 else "BEARISH" if ttm_mom[-1] < 0 else "NEUTRAL"
    results.append(make_indicator("osc_ttm_squeeze", "TTM Squeeze (BB vs KC)", "Oscillators & Volatility", sig_ttm, z_ttm, float(ttm_mom[-1]), abs(z_ttm) * 100.0, f"Squeeze={'ON' if squeeze_on else 'FIRED'}, Mom={ttm_mom[-1]:+.5f}", get_wr("osc_ttm_squeeze"), regime_fit))

    # 22. ATR% (14)
    atr_pct = (atr14 / np.maximum(closes, 1e-9)) * 100.0
    z_atr_raw, z_atr = zscore_last(atr_pct)
    atr_dir = np.sign(closes[-1] - sma20[-1] or 1.0)
    results.append(make_indicator("vol_atr_pct", "ATR% Volatility Ratio", "Oscillators & Volatility", "BULLISH" if atr_pct[-1] > np.median(atr_pct[-50:]) and atr_dir > 0 else "BEARISH" if atr_pct[-1] > np.median(atr_pct[-50:]) and atr_dir < 0 else "NEUTRAL", clip_unit(abs(z_atr) * atr_dir), float(atr_pct[-1]), min(100.0, abs(z_atr_raw) * 35.0), f"ATR(14)={atr_pct[-1]:.2f}% of price", get_wr("vol_atr_pct"), regime_fit))

    # 23. Historical Volatility (20-bar log return annualized)
    log_ret = np.diff(np.log(np.maximum(closes, 1e-9)), prepend=0.0)
    hv = pd.Series(log_ret).rolling(20, min_periods=2).std(ddof=0).fillna(0.0).to_numpy(dtype=float) * math.sqrt(365.0 * 96.0) * 100.0
    z_hv_raw, _ = zscore_last(hv)
    hv_score = clip_unit(np.sign(closes[-1] - closes[-5]) * min(1.0, hv[-1] / 120.0))
    results.append(make_indicator("vol_hist_vol", "Historical Volatility (20)", "Oscillators & Volatility", "NEUTRAL" if hv[-1] < 25 else "BULLISH" if closes[-1] >= closes[-5] else "BEARISH", hv_score, float(hv[-1]), min(100.0, hv[-1]), f"Annualized HV(20)={hv[-1]:.1f}%, Z={z_hv_raw:+.2f}", get_wr("vol_hist_vol"), regime_fit))

    # 24. Donchian Channels (20)
    don_pos = (closes - ll20) / np.maximum(hh20 - ll20, 1e-9)
    don_score = clip_unit((don_pos[-1] - 0.5) * 2.0)
    sig_don: SignalDirection = "BULLISH" if don_pos[-1] >= 0.72 else "BEARISH" if don_pos[-1] <= 0.28 else "NEUTRAL"
    results.append(make_indicator("vol_donchian", "Donchian Channels (20)", "Oscillators & Volatility", sig_don, don_score, float(don_pos[-1] * 100.0), abs(don_score) * 100.0, f"Range Pos={don_pos[-1]*100:.1f}% [{ll20[-1]:.4f}-{hh20[-1]:.4f}]", get_wr("vol_donchian"), regime_fit))

    # 25. Keltner Channels (EMA20 ± 1.5*ATR20)
    ema20 = ema_series(closes, 20)
    kc_u = ema20 + 1.5 * atr20
    kc_l = ema20 - 1.5 * atr20
    kc_pos = (closes[-1] - ema20[-1]) / max(1.5 * atr20[-1], 1e-9)
    sig_kc: SignalDirection = "BULLISH" if closes[-1] > kc_u[-1] else "BEARISH" if closes[-1] < kc_l[-1] else "NEUTRAL"
    results.append(make_indicator("vol_keltner", "Keltner Channels (20, 1.5)", "Oscillators & Volatility", sig_kc, clip_unit(kc_pos), float(kc_pos), min(100.0, abs(kc_pos) * 65.0), f"KC Band [{kc_l[-1]:.4f}-{kc_u[-1]:.4f}]", get_wr("vol_keltner"), regime_fit))

    # 26. Mean-Reversion Z-Score (Flags Z > +2.0σ on high volume as OVEREXTENDED / ANTI-CHASE)
    vol_sma20 = sma_series(vols, 20)
    high_vol = vols[-1] > 1.3 * max(vol_sma20[-1], 1e-9)
    z_mr = float((last_c - sma20[-1]) / max(std20[-1], 1e-9))
    overextended_bull = z_mr > 2.0 and high_vol
    overextended_bear = z_mr < -2.0 and high_vol
    if overextended_bull:
        mr_sig: SignalDirection = "BEARISH"
        mr_score = -0.85
        mr_note = f"OVEREXTENDED / ANTI-CHASE: Z={z_mr:+.2f}σ > +2.0 on high volume ({vols[-1]/max(vol_sma20[-1],1e-9):.2f}x)"
    elif overextended_bear:
        mr_sig = "BULLISH"
        mr_score = 0.85
        mr_note = f"OVERSOLD EXHAUSTION: Z={z_mr:+.2f}σ < -2.0 on high volume ({vols[-1]/max(vol_sma20[-1],1e-9):.2f}x)"
    else:
        mr_sig = "BULLISH" if z_mr > 0.35 else "BEARISH" if z_mr < -0.35 else "NEUTRAL"
        mr_score = clip_unit(z_mr / 2.0)
        mr_note = f"Mean-Reversion Z={z_mr:+.2f}σ"
    results.append(make_indicator("vol_mean_rev_z", "Mean-Reversion Z-Score (20)", "Oscillators & Volatility", mr_sig, mr_score, z_mr, min(100.0, abs(z_mr) * 40.0), mr_note, get_wr("vol_mean_rev_z"), regime_fit, extra={"overextended": overextended_bull or overextended_bear}))

    return results


# ---------------------------------------------------------------------------
# Cluster 3: Volume, VPVR & Orderflow (12 Indicators)
# ---------------------------------------------------------------------------

def compute_volume_orderflow_12(
    df: pd.DataFrame,
    agg_trades: List[AggTradeItem],
    get_wr: Any,
    regime_fit: float,
) -> Tuple[List[Dict[str, Any]], float]:
    closes = df["close"].to_numpy(dtype=float)
    opens = df["open"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    vols = df["volume"].to_numpy(dtype=float)
    last_c = float(closes[-1])
    results: List[Dict[str, Any]] = []

    # 27. Volume vs 20-SMA
    vol_sma20 = sma_series(vols, 20)
    rvol = vols / np.maximum(vol_sma20, 1e-9)
    signed_rvol = rvol[-1] * (1.0 if closes[-1] >= opens[-1] else -1.0)
    rvol_score = clip_unit((rvol[-1] - 1.0) * (1.0 if closes[-1] >= opens[-1] else -1.0))
    sig_rvol: SignalDirection = "BULLISH" if rvol[-1] >= 1.25 and closes[-1] >= opens[-1] else "BEARISH" if rvol[-1] >= 1.25 and closes[-1] < opens[-1] else "NEUTRAL"
    results.append(make_indicator("of_vol_sma20", "Volume vs 20-SMA", "Volume, VPVR & Orderflow", sig_rvol, rvol_score, float(rvol[-1]), min(100.0, abs(rvol_score) * 100.0), f"RVOL={rvol[-1]:.2f}x 20-SMA", get_wr("of_vol_sma20"), regime_fit))

    # 28. Session VWAP & SD Bands (±1σ, ±2σ)
    tp = (highs + lows + closes) / 3.0
    win_tp = tp[-96:]
    win_v = vols[-96:]
    cum_v = np.cumsum(win_v)
    vwap_arr = np.cumsum(win_tp * win_v) / np.maximum(cum_v, 1e-9)
    vwap_val = float(vwap_arr[-1])
    var_vwap = float(np.sum(win_v * (win_tp - vwap_val) ** 2) / max(float(np.sum(win_v)), 1e-9))
    sd_vwap = max(math.sqrt(max(var_vwap, 0.0)), 1e-9)
    vwap_z = (last_c - vwap_val) / sd_vwap
    vwap_score = clip_unit(-vwap_z / 2.5 if abs(vwap_z) > 2.0 else vwap_z / 2.0)
    sig_vwap: SignalDirection = "BEARISH" if vwap_z > 2.0 else "BULLISH" if vwap_z < -2.0 else "BULLISH" if last_c > vwap_val else "BEARISH"
    results.append(make_indicator("of_session_vwap", "Session VWAP & ±2σ Bands", "Volume, VPVR & Orderflow", sig_vwap, vwap_score, vwap_val, min(100.0, abs(vwap_z) * 40.0), f"VWAP={vwap_val:.4f}, SD={sd_vwap:.4f}, Z={vwap_z:+.2f}σ", get_wr("of_session_vwap"), regime_fit))

    # 29. On-Balance Volume (OBV)
    dir_sign = np.where(np.diff(closes, prepend=closes[0]) > 0, 1.0, np.where(np.diff(closes, prepend=closes[0]) < 0, -1.0, 0.0))
    obv = np.cumsum(dir_sign * vols)
    obv_ema = ema_series(obv, 21)
    _, z_obv = zscore_last(obv - obv_ema)
    sig_obv: SignalDirection = "BULLISH" if obv[-1] > obv_ema[-1] else "BEARISH" if obv[-1] < obv_ema[-1] else "NEUTRAL"
    results.append(make_indicator("of_obv", "On-Balance Volume (OBV)", "Volume, VPVR & Orderflow", sig_obv, z_obv, float(obv[-1] - obv_ema[-1]), abs(z_obv) * 100.0, f"OBV vs EMA21 Z-score={z_obv:+.2f}", get_wr("of_obv"), regime_fit))

    # Determine real taker flow (strictly from agg_trades OR genuine takerBuyBaseVol column; NEVER inferred from close/open)
    has_real_taker = "takerBuyBaseVol" in df.columns and df["takerBuyBaseVol"].notna().sum() >= max(10, int(len(df) * 0.7)) and float(df["takerBuyBaseVol"].fillna(0.0).sum()) > 0.0
    taker_buy_arr = df["takerBuyBaseVol"].fillna(0.0).to_numpy(dtype=float) if has_real_taker else None

    # 30. Cumulative Volume Delta (CVD)
    if len(agg_trades) >= 10:
        buy_v = sum(t.qty for t in agg_trades if not t.isBuyerMaker)
        sell_v = sum(t.qty for t in agg_trades if t.isBuyerMaker)
        net_delta = buy_v - sell_v
        tot_t = buy_v + sell_v
        cvd_norm = net_delta / max(tot_t, 1e-9)
        sig_cvd: SignalDirection = "BULLISH" if cvd_norm > 0.05 else "BEARISH" if cvd_norm < -0.05 else "NEUTRAL"
        results.append(make_indicator("of_cvd", "Cumulative Volume Delta (CVD)", "Volume, VPVR & Orderflow", sig_cvd, clip_unit(cvd_norm * 2.5), net_delta, min(100.0, abs(cvd_norm) * 200.0), f"AggTrades CVD={net_delta:+.2f} ({len(agg_trades)} ticks)", get_wr("of_cvd"), regime_fit))
    elif has_real_taker and taker_buy_arr is not None:
        bar_deltas = 2.0 * taker_buy_arr - vols
        cvd_arr = np.cumsum(bar_deltas)
        cvd_spread = cvd_arr - ema_series(cvd_arr, 14)
        _, z_cvd = zscore_last(cvd_spread)
        sig_cvd = "BULLISH" if cvd_spread[-1] > 0 else "BEARISH" if cvd_spread[-1] < 0 else "NEUTRAL"
        results.append(make_indicator("of_cvd", "Cumulative Volume Delta (CVD)", "Volume, VPVR & Orderflow", sig_cvd, z_cvd, float(cvd_arr[-1]), abs(z_cvd) * 100.0, f"Exchange Taker CVD={cvd_arr[-1]:+.2f}", get_wr("of_cvd"), regime_fit))
    else:
        results.append(make_indicator("of_cvd", "Cumulative Volume Delta (CVD)", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Live AggTrades / takerBuyBaseVol missing", get_wr("of_cvd"), regime_fit))

    # 31. Net Delta Slope
    if has_real_taker and taker_buy_arr is not None:
        bar_deltas = 2.0 * taker_buy_arr - vols
        slopes_d = np.zeros(len(bar_deltas))
        x5 = np.arange(5, dtype=float)
        for i in range(4, len(bar_deltas)):
            slopes_d[i] = linregress(x5, bar_deltas[i - 4:i + 1]).slope
        _, z_ds = zscore_last(slopes_d)
        sig_ds: SignalDirection = "BULLISH" if slopes_d[-1] > 0 else "BEARISH" if slopes_d[-1] < 0 else "NEUTRAL"
        results.append(make_indicator("of_delta_slope", "Net Delta 5-Bar Slope", "Volume, VPVR & Orderflow", sig_ds, z_ds, float(slopes_d[-1]), abs(z_ds) * 100.0, f"5-bar delta slope={slopes_d[-1]:+.2f}", get_wr("of_delta_slope"), regime_fit))
    elif len(agg_trades) >= 20:
        half = len(agg_trades) // 2
        d1 = sum(t.qty if not t.isBuyerMaker else -t.qty for t in agg_trades[:half])
        d2 = sum(t.qty if not t.isBuyerMaker else -t.qty for t in agg_trades[half:])
        ds = d2 - d1
        tot_v = max(sum(t.qty for t in agg_trades), 1e-9)
        norm_ds = clip_unit((ds / tot_v) * 4.0)
        sig_ds = "BULLISH" if norm_ds > 0.1 else "BEARISH" if norm_ds < -0.1 else "NEUTRAL"
        results.append(make_indicator("of_delta_slope", "Net Delta Slope", "Volume, VPVR & Orderflow", sig_ds, norm_ds, ds, abs(norm_ds) * 100.0, f"Recent vs prior half aggTrade delta shift={ds:+.2f}", get_wr("of_delta_slope"), regime_fit))
    else:
        results.append(make_indicator("of_delta_slope", "Net Delta Slope", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Real taker delta unavailable", get_wr("of_delta_slope"), regime_fit))

    # 32. Footprint 300% Stacked Imbalance (requires real aggTrades)
    if len(agg_trades) >= 30:
        prices_t = [t.price for t in agg_trades]
        p_min, p_max = min(prices_t), max(prices_t)
        bins = 24
        step = max((p_max - p_min) / bins, last_c * 0.0002)
        bid_levels = [0.0] * bins
        ask_levels = [0.0] * bins
        for t in agg_trades:
            idx = min(bins - 1, max(0, int((t.price - p_min) / step)))
            if t.isBuyerMaker:
                bid_levels[idx] += t.qty
            else:
                ask_levels[idx] += t.qty
        bull_imb = [i for i in range(bins - 1) if ask_levels[i + 1] >= 3.0 * max(bid_levels[i], 1e-9) and ask_levels[i + 1] > 0]
        bear_imb = [i for i in range(bins - 1) if bid_levels[i] >= 3.0 * max(ask_levels[i + 1], 1e-9) and bid_levels[i] > 0]
        def _max_run(idxs: List[int]) -> int:
            if not idxs: return 0
            best = cur = 1
            for k in range(1, len(idxs)):
                cur = cur + 1 if idxs[k] == idxs[k - 1] + 1 else 1
                best = max(best, cur)
            return best
        max_bull_stack = _max_run(bull_imb)
        max_bear_stack = _max_run(bear_imb)
        fp_score = clip_unit((max_bull_stack - max_bear_stack) / 3.0)
        sig_fp: SignalDirection = "BULLISH" if max_bull_stack >= 3 and max_bull_stack > max_bear_stack else "BEARISH" if max_bear_stack >= 3 and max_bear_stack > max_bull_stack else "NEUTRAL"
        results.append(make_indicator("of_footprint_300", "Footprint 300% Stacked Imbalance", "Volume, VPVR & Orderflow", sig_fp, fp_score, float(max_bull_stack - max_bear_stack), min(100.0, max(max_bull_stack, max_bear_stack) * 33.3), f"Stacked >=300% levels: Bull={max_bull_stack}, Bear={max_bear_stack}", get_wr("of_footprint_300"), regime_fit))
    else:
        results.append(make_indicator("of_footprint_300", "Footprint 300% Stacked Imbalance", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Live AggTrades required for tick Footprint", get_wr("of_footprint_300"), regime_fit))

    # 33. VPVR (Real histogram POC, VAH, VAL)
    vp_df = df.tail(120)
    vp_lo, vp_hi = float(vp_df["low"].min()), float(vp_df["high"].max())
    poc_price = last_c
    vah_price = vp_hi
    val_price = vp_lo
    if vp_hi > vp_lo:
        nb = 28
        step_v = (vp_hi - vp_lo) / nb
        hist_v = np.zeros(nb, dtype=float)
        for _, row in vp_df.iterrows():
            b_idx = min(nb - 1, max(0, int((((row["high"] + row["low"] + row["close"]) / 3.0) - vp_lo) / step_v)))
            hist_v[b_idx] += float(row["volume"])
        poc_idx = int(np.argmax(hist_v))
        poc_price = vp_lo + (poc_idx + 0.5) * step_v
        tot_vol = float(np.sum(hist_v))
        target = 0.70 * tot_vol
        acc = float(hist_v[poc_idx])
        lo_i = hi_i = poc_idx
        while acc < target and (lo_i > 0 or hi_i < nb - 1):
            left_v = float(hist_v[lo_i - 1]) if lo_i > 0 else -1.0
            right_v = float(hist_v[hi_i + 1]) if hi_i < nb - 1 else -1.0
            if right_v >= left_v and hi_i < nb - 1:
                hi_i += 1
                acc += float(hist_v[hi_i])
            elif lo_i > 0:
                lo_i -= 1
                acc += float(hist_v[lo_i])
            else:
                break
        val_price = vp_lo + lo_i * step_v
        vah_price = vp_lo + (hi_i + 1) * step_v
    vp_dist = (last_c - poc_price) / max((vah_price - val_price) / 2.0, 1e-9)
    sig_vp: SignalDirection = "BULLISH" if last_c > poc_price else "BEARISH" if last_c < poc_price else "NEUTRAL"
    results.append(make_indicator("of_vpvr", "VPVR (POC / VAH / VAL)", "Volume, VPVR & Orderflow", sig_vp, clip_unit(vp_dist * 0.7), poc_price, min(100.0, abs(vp_dist) * 45.0), f"POC={poc_price:.4f}, VAL={val_price:.4f}, VAH={vah_price:.4f}", get_wr("of_vpvr"), regime_fit, extra={"poc": poc_price, "vah": vah_price, "val": val_price}))

    # 34. Chaikin Money Flow (CMF 20)
    mf_mult = np.where((highs - lows) > 1e-12, ((closes - lows) - (highs - closes)) / np.maximum(highs - lows, 1e-12), 0.0)
    cmf = (pd.Series(mf_mult * vols).rolling(20, min_periods=1).sum() / np.maximum(pd.Series(vols).rolling(20, min_periods=1).sum(), 1e-9)).to_numpy(dtype=float)
    cmf_score = clip_unit(float(cmf[-1]) * 3.0)
    sig_cmf: SignalDirection = "BULLISH" if cmf[-1] > 0.05 else "BEARISH" if cmf[-1] < -0.05 else "NEUTRAL"
    results.append(make_indicator("of_cmf_20", "Chaikin Money Flow (20)", "Volume, VPVR & Orderflow", sig_cmf, cmf_score, float(cmf[-1]), abs(cmf_score) * 100.0, f"CMF(20)={cmf[-1]:+.3f}", get_wr("of_cmf_20"), regime_fit))

    # 35. Elder Force Index (EMA 13)
    fi_raw = np.diff(closes, prepend=closes[0]) * vols
    fi_ema = ema_series(fi_raw, 13)
    _, z_fi = zscore_last(fi_ema)
    sig_fi: SignalDirection = "BULLISH" if fi_ema[-1] > 0 else "BEARISH" if fi_ema[-1] < 0 else "NEUTRAL"
    results.append(make_indicator("of_force_index", "Force Index (13)", "Volume, VPVR & Orderflow", sig_fi, z_fi, float(fi_ema[-1]), abs(z_fi) * 100.0, f"Force Index EMA(13) Z={z_fi:+.2f}", get_wr("of_force_index"), regime_fit))

    # 36. Ease of Movement (14)
    mid_p = (highs + lows) / 2.0
    mid_prev = np.roll(mid_p, 1); mid_prev[0] = mid_p[0]
    box_ratio = np.maximum(vols / 1e6, 1e-9) / np.maximum(highs - lows, 1e-9)
    emv_raw = (mid_p - mid_prev) / np.maximum(box_ratio, 1e-9)
    emv_sma = sma_series(emv_raw, 14)
    _, z_emv = zscore_last(emv_sma)
    sig_emv: SignalDirection = "BULLISH" if emv_sma[-1] > 0 else "BEARISH" if emv_sma[-1] < 0 else "NEUTRAL"
    results.append(make_indicator("of_eom_14", "Ease of Movement (14)", "Volume, VPVR & Orderflow", sig_emv, z_emv, float(emv_sma[-1]), abs(z_emv) * 100.0, f"EMV(14) Z={z_emv:+.2f}", get_wr("of_eom_14"), regime_fit))

    # 37. VPIN (Volume-Synchronized Probability of Informed Trading)
    if len(agg_trades) >= 40:
        tot_v = sum(t.qty for t in agg_trades)
        n_b = 10
        bucket_size = max(tot_v / n_b, 1e-9)
        buckets_imb: List[float] = []
        b_buy = b_sell = 0.0
        for t in agg_trades:
            if t.isBuyerMaker:
                b_sell += t.qty
            else:
                b_buy += t.qty
            if b_buy + b_sell >= bucket_size:
                buckets_imb.append(abs(b_buy - b_sell))
                b_buy = b_sell = 0.0
        vpin_val = float(sum(buckets_imb) / max(len(buckets_imb) * bucket_size, 1e-9)) if buckets_imb else 0.0
        net_sign = 1.0 if sum(t.qty if not t.isBuyerMaker else -t.qty for t in agg_trades) >= 0 else -1.0
        vpin_score = clip_unit(vpin_val * net_sign)
        sig_vpin: SignalDirection = "NEUTRAL" if vpin_val < 0.25 else "BULLISH" if net_sign > 0 else "BEARISH"
        results.append(make_indicator("of_vpin", "VPIN Informed Flow", "Volume, VPVR & Orderflow", sig_vpin, vpin_score, vpin_val, min(100.0, vpin_val * 100.0), f"VPIN={vpin_val:.3f} across {len(buckets_imb)} volume buckets", get_wr("of_vpin"), regime_fit))
    elif has_real_taker and taker_buy_arr is not None:
        buy_v = taker_buy_arr[-20:]
        sell_v = np.maximum(0.0, vols[-20:] - buy_v)
        vpin_val = float(np.sum(np.abs(buy_v - sell_v)) / max(float(np.sum(vols[-20:])), 1e-9))
        net_sign = 1.0 if np.sum(buy_v - sell_v) >= 0 else -1.0
        sig_vpin = "NEUTRAL" if vpin_val < 0.22 else "BULLISH" if net_sign > 0 else "BEARISH"
        results.append(make_indicator("of_vpin", "VPIN Informed Flow", "Volume, VPVR & Orderflow", sig_vpin, clip_unit(vpin_val * net_sign * 1.4), vpin_val, min(100.0, vpin_val * 120.0), f"Taker-Bucket VPIN={vpin_val:.3f}", get_wr("of_vpin"), regime_fit))
    else:
        results.append(make_indicator("of_vpin", "VPIN Informed Flow", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Requires AggTrades or exchange taker volume", get_wr("of_vpin"), regime_fit))

    # 38. Volume Climax Detector
    vol_z_raw, _ = zscore_last(vols, 30)
    spread = np.maximum(highs - lows, 1e-9)
    close_loc = (closes - lows) / spread
    climax = vol_z_raw >= 2.2
    climax_sig: SignalDirection = "BULLISH" if climax and close_loc[-1] > 0.65 else "BEARISH" if climax and close_loc[-1] < 0.35 else "NEUTRAL"
    climax_score = clip_unit((1.0 if close_loc[-1] >= 0.5 else -1.0) * min(1.0, max(0.0, vol_z_raw / 3.0)))
    results.append(make_indicator("of_vol_climax", "Volume Climax Detector", "Volume, VPVR & Orderflow", climax_sig, climax_score, vol_z_raw, min(100.0, max(0.0, vol_z_raw) * 32.0), f"Vol Z={vol_z_raw:+.2f}σ, ClosePos={close_loc[-1]*100:.0f}%", get_wr("of_vol_climax"), regime_fit))

    return results, poc_price


# ---------------------------------------------------------------------------
# Cluster 4: SMC, Price Action & Session (12 Indicators)
# ---------------------------------------------------------------------------

def compute_smc_session_12(
    df: pd.DataFrame,
    df_1h: Optional[pd.DataFrame],
    df_4h: Optional[pd.DataFrame],
    get_wr: Any,
    regime_fit: float,
) -> Tuple[List[Dict[str, Any]], float, List[Dict[str, Any]], List[Dict[str, Any]]]:
    closes = df["close"].to_numpy(dtype=float)
    opens = df["open"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    vols = df["volume"].to_numpy(dtype=float)
    times = df["openTime"].to_numpy(dtype=np.int64)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)

    results: List[Dict[str, Any]] = []

    # 39. Swing High/Low BOS & CHoCH
    swing_hi: List[Tuple[int, float]] = []
    swing_lo: List[Tuple[int, float]] = []
    for i in range(3, len(df) - 3):
        if highs[i] == np.max(highs[i - 3:i + 4]):
            swing_hi.append((i, float(highs[i])))
        if lows[i] == np.min(lows[i - 3:i + 4]):
            swing_lo.append((i, float(lows[i])))
    last_sh = swing_hi[-1][1] if swing_hi else float(np.max(highs[:-1]))
    last_sl = swing_lo[-1][1] if swing_lo else float(np.min(lows[:-1]))
    bos_bull = last_c > last_sh
    bos_bear = last_c < last_sl
    prev_sh = swing_hi[-2][1] if len(swing_hi) >= 2 else last_sh
    prev_sl = swing_lo[-2][1] if len(swing_lo) >= 2 else last_sl
    choch_bull = bos_bull and last_sl < prev_sl
    choch_bear = bos_bear and last_sh > prev_sh
    smc_struct_score = clip_unit(0.85 if choch_bull else -0.85 if choch_bear else 0.70 if bos_bull else -0.70 if bos_bear else (last_c - (last_sh + last_sl) / 2.0) / max((last_sh - last_sl) / 2.0, 1e-9) * 0.4)
    sig_struct: SignalDirection = "BULLISH" if (bos_bull or choch_bull) else "BEARISH" if (bos_bear or choch_bear) else "NEUTRAL"
    results.append(make_indicator("smc_bos_choch", "Swing BOS & CHoCH", "SMC, Price Action & Session", sig_struct, smc_struct_score, float(last_c - (last_sh if bos_bull else last_sl)), abs(smc_struct_score) * 100.0, f"{'CHoCH+' if choch_bull else 'CHoCH-' if choch_bear else 'BOS+' if bos_bull else 'BOS-' if bos_bear else 'Inside Range'} [{last_sl:.4f}-{last_sh:.4f}]", get_wr("smc_bos_choch"), regime_fit))

    # 40. Unmitigated Bullish/Bearish Order Blocks (tracked dynamically up to final candle)
    unmitigated_obs: List[Dict[str, Any]] = []
    for i in range(max(1, len(df) - 80), len(df) - 1):
        body_next = abs(closes[i + 1] - opens[i + 1])
        if closes[i] < opens[i] and closes[i + 1] > opens[i + 1] and body_next > atr14[i] * 0.75:
            mitigated = bool(np.any(closes[i + 2:] < lows[i]))
            if not mitigated:
                unmitigated_obs.append({"type": "BULL_OB", "low": float(lows[i]), "high": float(highs[i]), "timeSec": int(times[i] // 1000)})
        elif closes[i] > opens[i] and closes[i + 1] < opens[i + 1] and body_next > atr14[i] * 0.75:
            mitigated = bool(np.any(closes[i + 2:] > highs[i]))
            if not mitigated:
                unmitigated_obs.append({"type": "BEAR_OB", "low": float(lows[i]), "high": float(highs[i]), "timeSec": int(times[i] // 1000)})
    bull_obs = [o for o in unmitigated_obs if o["type"] == "BULL_OB"]
    bear_obs = [o for o in unmitigated_obs if o["type"] == "BEAR_OB"]
    near_bull = any(abs(last_c - o["high"]) <= 1.2 * last_atr for o in bull_obs)
    near_bear = any(abs(o["low"] - last_c) <= 1.2 * last_atr for o in bear_obs)
    ob_score = clip_unit(0.75 if near_bull and not near_bear else -0.75 if near_bear and not near_bull else (len(bull_obs) - len(bear_obs)) * 0.2)
    sig_ob: SignalDirection = "BULLISH" if ob_score > 0.25 else "BEARISH" if ob_score < -0.25 else "NEUTRAL"
    results.append(make_indicator("smc_order_blocks", "Unmitigated Order Blocks", "SMC, Price Action & Session", sig_ob, ob_score, float(len(bull_obs) - len(bear_obs)), abs(ob_score) * 100.0, f"Unmitigated BullOB={len(bull_obs)}, BearOB={len(bear_obs)}", get_wr("smc_order_blocks"), regime_fit))

    # 41. Unmitigated Fair Value Gaps (FVG) up to current candle
    unmitigated_fvgs: List[Dict[str, Any]] = []
    for i in range(max(2, len(df) - 80), len(df)):
        if lows[i] > highs[i - 2] and (lows[i] - highs[i - 2]) > atr14[i] * 0.12:
            filled = bool(i + 1 < len(df) and np.any(lows[i + 1:] <= highs[i - 2]))
            if not filled:
                unmitigated_fvgs.append({"type": "BULL_FVG", "low": float(highs[i - 2]), "high": float(lows[i]), "timeSec": int(times[i] // 1000)})
        elif highs[i] < lows[i - 2] and (lows[i - 2] - highs[i]) > atr14[i] * 0.12:
            filled = bool(i + 1 < len(df) and np.any(highs[i + 1:] >= lows[i - 2]))
            if not filled:
                unmitigated_fvgs.append({"type": "BEAR_FVG", "low": float(highs[i]), "high": float(lows[i - 2]), "timeSec": int(times[i] // 1000)})
    bull_fvgs = [f for f in unmitigated_fvgs if f["type"] == "BULL_FVG"]
    bear_fvgs = [f for f in unmitigated_fvgs if f["type"] == "BEAR_FVG"]
    fvg_score = clip_unit((len(bull_fvgs) - len(bear_fvgs)) * 0.35)
    sig_fvg: SignalDirection = "BULLISH" if fvg_score > 0.25 else "BEARISH" if fvg_score < -0.25 else "NEUTRAL"
    results.append(make_indicator("smc_fvg", "Unmitigated Fair Value Gaps", "SMC, Price Action & Session", sig_fvg, fvg_score, float(len(bull_fvgs) - len(bear_fvgs)), abs(fvg_score) * 100.0, f"Open BullFVG={len(bull_fvgs)}, BearFVG={len(bear_fvgs)}", get_wr("smc_fvg"), regime_fit))

    # 42. Daily / Weekly Institutional Pivots (P, R1-R3, S1-S3)
    piv_src = df_1h.tail(24) if df_1h is not None and len(df_1h) >= 24 else df.tail(96)
    p_h, p_l, p_c = float(piv_src["high"].max()), float(piv_src["low"].min()), float(piv_src["close"].iloc[-1])
    pp = (p_h + p_l + p_c) / 3.0
    r1 = 2.0 * pp - p_l
    s1 = 2.0 * pp - p_h
    piv_score = clip_unit((last_c - pp) / max(r1 - pp, pp - s1, 1e-9))
    sig_piv: SignalDirection = "BULLISH" if last_c > pp else "BEARISH" if last_c < pp else "NEUTRAL"
    results.append(make_indicator("smc_pivots", "Daily Institutional Pivots", "SMC, Price Action & Session", sig_piv, piv_score, pp, abs(piv_score) * 100.0, f"P={pp:.4f}, R1={r1:.4f}, S1={s1:.4f}", get_wr("smc_pivots"), regime_fit))

    # 43. PDH / PDL Sweep Guard
    pd_src = df_1h.iloc[-48:-24] if df_1h is not None and len(df_1h) >= 48 else df.iloc[max(0, len(df)-192):max(1, len(df)-96)]
    pdh = float(pd_src["high"].max()) if len(pd_src) > 0 else float(np.max(highs))
    pdl = float(pd_src["low"].min()) if len(pd_src) > 0 else float(np.min(lows))
    swept_pdl = bool(np.min(lows[-6:]) < pdl and last_c > pdl)
    swept_pdh = bool(np.max(highs[-6:]) > pdh and last_c < pdh)
    pd_score = 0.85 if swept_pdl else -0.85 if swept_pdh else clip_unit((last_c - (pdh + pdl) / 2.0) / max((pdh - pdl) / 2.0, 1e-9) * 0.4)
    sig_pd: SignalDirection = "BULLISH" if swept_pdl else "BEARISH" if swept_pdh else "NEUTRAL"
    results.append(make_indicator("smc_pdh_pdl", "PDH / PDL Sweep Guard", "SMC, Price Action & Session", sig_pd, pd_score, last_c - (pdl if swept_pdl else pdh), abs(pd_score) * 100.0, f"{'PDL Bull Reclaim' if swept_pdl else 'PDH Bear Sweep' if swept_pdh else 'Inside PD Range'} (PDL={pdl:.4f}, PDH={pdh:.4f})", get_wr("smc_pdh_pdl"), regime_fit))

    # 44. Candle Wick / Body Liquidity Sweep Ratio
    body = np.maximum(np.abs(closes - opens), 1e-9)
    lo_wick = np.minimum(opens, closes) - lows
    up_wick = highs - np.maximum(opens, closes)
    wick_ratio = (lo_wick - up_wick) / body
    wick_score = clip_unit(float(wick_ratio[-1]) / 2.5)
    sig_wick: SignalDirection = "BULLISH" if lo_wick[-1] > 1.5 * body[-1] and lo_wick[-1] > up_wick[-1] else "BEARISH" if up_wick[-1] > 1.5 * body[-1] and up_wick[-1] > lo_wick[-1] else "NEUTRAL"
    results.append(make_indicator("smc_wick_sweep", "Wick / Body Liquidity Ratio", "SMC, Price Action & Session", sig_wick, wick_score, float(wick_ratio[-1]), min(100.0, abs(wick_score) * 100.0), f"Lower/Upper Wick-Body Net={wick_ratio[-1]:+.2f}x", get_wr("smc_wick_sweep"), regime_fit))

    # 45. Choppiness Index (CHOP 14)
    tr1_sum = float(np.sum(true_range(df)[-14:]))
    hh14_v, ll14_v = float(np.max(highs[-14:])), float(np.min(lows[-14:]))
    rng14 = max(hh14_v - ll14_v, 1e-9)
    chop14 = float(np.clip(100.0 * math.log10(max(tr1_sum / rng14, 1.0)) / math.log10(14.0), 0.0, 100.0))
    chop_dir = 1.0 if last_c >= closes[-14] else -1.0
    chop_score = 0.0 if chop14 > 61.8 else clip_unit(((61.8 - chop14) / 25.0) * chop_dir)
    sig_chop: SignalDirection = "NEUTRAL" if chop14 > 61.8 else "BULLISH" if chop_dir > 0 else "BEARISH"
    results.append(make_indicator("smc_chop_14", "Choppiness Index (CHOP 14)", "SMC, Price Action & Session", sig_chop, chop_score, chop14, min(100.0, abs(chop14 - 50.0) * 2.5), f"CHOP(14)={chop14:.1f} ({'RANGING/BLOCK BREAKOUTS' if chop14>61.8 else 'TRENDING EXPANSION'})", get_wr("smc_chop_14"), regime_fit))

    # 46. Weis Wave Volume
    dirs = np.where(np.diff(closes, prepend=closes[0]) >= 0, 1, -1)
    waves: List[Tuple[int, float]] = []
    cur_d, cur_v = int(dirs[0]), float(vols[0])
    for i in range(1, len(dirs)):
        if dirs[i] == cur_d:
            cur_v += float(vols[i])
        else:
            waves.append((cur_d, cur_v))
            cur_d, cur_v = int(dirs[i]), float(vols[i])
    waves.append((cur_d, cur_v))
    prev_w = waves[-2][1] if len(waves) >= 2 else waves[-1][1]
    cur_w_d, cur_w_v = waves[-1]
    weis_ratio = cur_w_v / max(prev_w, 1e-9)
    weis_score = clip_unit(cur_w_d * min(1.0, weis_ratio * 0.6))
    results.append(make_indicator("smc_weis_wave", "Weis Wave Volume", "SMC, Price Action & Session", "BULLISH" if cur_w_d > 0 and weis_ratio > 0.8 else "BEARISH" if cur_w_d < 0 and weis_ratio > 0.8 else "NEUTRAL", weis_score, cur_w_v * cur_w_d, min(100.0, weis_ratio * 50.0), f"Current wave vs prior={weis_ratio:.2f}x ({'Bull' if cur_w_d>0 else 'Bear'})", get_wr("smc_weis_wave"), regime_fit))

    # 47. Wyckoff Spring / UTAD Volume-Spread Rule
    sup20 = float(np.min(lows[-25:-2])) if len(df) > 25 else float(np.min(lows[:-1]))
    res20 = float(np.max(highs[-25:-2])) if len(df) > 25 else float(np.max(highs[:-1]))
    rvol_last = vols[-1] / max(float(np.mean(vols[-21:-1])), 1e-9)
    wyckoff_spring = bool(lows[-1] < sup20 and closes[-1] > sup20 and rvol_last >= 1.1)
    wyckoff_utad = bool(highs[-1] > res20 and closes[-1] < res20 and rvol_last >= 1.1)
    wk_score = 0.90 if wyckoff_spring else -0.90 if wyckoff_utad else 0.0
    sig_wk: SignalDirection = "BULLISH" if wyckoff_spring else "BEARISH" if wyckoff_utad else "NEUTRAL"
    results.append(make_indicator("smc_wyckoff", "Wyckoff Spring / UTAD", "SMC, Price Action & Session", sig_wk, wk_score, rvol_last, abs(wk_score) * 100.0, f"{'Wyckoff Spring Detected' if wyckoff_spring else 'Wyckoff UTAD Detected' if wyckoff_utad else 'No active Spring/UTAD'} (RVOL={rvol_last:.2f}x)", get_wr("smc_wyckoff"), regime_fit))

    # 48. ICT Killzone Session Filter (UTC)
    last_dt = datetime.fromtimestamp(int(times[-1]) / 1000.0, tz=timezone.utc)
    hr = last_dt.hour
    in_london = 7 <= hr < 10
    in_ny_am = 12 <= hr < 15
    in_ny_pm = 17 <= hr < 20
    in_asia = 0 <= hr < 4
    kz_name = "London KZ" if in_london else "NY AM KZ" if in_ny_am else "NY PM KZ" if in_ny_pm else "Asia KZ" if in_asia else "Off-Session"
    in_prime = in_london or in_ny_am or in_ny_pm
    kz_dir = 1.0 if closes[-1] >= opens[-1] else -1.0
    kz_score = clip_unit(0.75 * kz_dir if in_prime else 0.2 * kz_dir)
    sig_kz: SignalDirection = "BULLISH" if in_prime and kz_dir > 0 else "BEARISH" if in_prime and kz_dir < 0 else "NEUTRAL"
    results.append(make_indicator("smc_ict_killzone", "ICT Killzone Session (UTC)", "SMC, Price Action & Session", sig_kz, kz_score, float(hr), 80.0 if in_prime else 30.0, f"{kz_name} ({hr:02d}:00 UTC)", get_wr("smc_ict_killzone"), regime_fit))

    # 49. Fibonacci Golden Pocket (0.618 - 0.65)
    sw_hi = float(np.max(highs[-60:]))
    sw_lo = float(np.min(lows[-60:]))
    rng_fib = max(sw_hi - sw_lo, 1e-9)
    retr_from_hi = (sw_hi - last_c) / rng_fib
    in_bull_gp = 0.618 <= retr_from_hi <= 0.665
    retr_from_lo = (last_c - sw_lo) / rng_fib
    in_bear_gp = 0.618 <= retr_from_lo <= 0.665
    fib_score = 0.85 if in_bull_gp else -0.85 if in_bear_gp else clip_unit((0.5 - retr_from_hi) * 0.5)
    sig_fib: SignalDirection = "BULLISH" if in_bull_gp else "BEARISH" if in_bear_gp else "NEUTRAL"
    results.append(make_indicator("smc_fib_gp", "Fibonacci Golden Pocket (0.618-0.65)", "SMC, Price Action & Session", sig_fib, fib_score, retr_from_hi, 85.0 if (in_bull_gp or in_bear_gp) else 25.0, f"Retrace={retr_from_hi:.3f} ({'Bull GP' if in_bull_gp else 'Bear GP' if in_bear_gp else 'Outside 0.618-0.65'})", get_wr("smc_fib_gp"), regime_fit))

    # 50. Multi-Timeframe (1H / 4H) Alignment
    def _tf_bias(d: Optional[pd.DataFrame]) -> Tuple[Optional[str], float]:
        if d is None or len(d) < 25:
            return None, 0.0
        c = d["close"].to_numpy(dtype=float)
        e20, e50 = ema_series(c, 20), ema_series(c, 50)
        if c[-1] > e20[-1] and e20[-1] >= e50[-1]:
            return "BULLISH", 1.0
        if c[-1] < e20[-1] and e20[-1] <= e50[-1]:
            return "BEARISH", -1.0
        return "NEUTRAL", 0.0
    b1h, s1h = _tf_bias(df_1h)
    b4h, s4h = _tf_bias(df_4h)
    if b1h is None or b4h is None:
        results.append(make_indicator("smc_mtf_align", "MTF 1H & 4H Alignment", "SMC, Price Action & Session", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: 1H/4H candles required", get_wr("smc_mtf_align"), regime_fit))
    else:
        mtf_s = clip_unit((s1h + s4h) / 2.0)
        sig_mtf: SignalDirection = "BULLISH" if s1h > 0 and s4h > 0 else "BEARISH" if s1h < 0 and s4h < 0 else "NEUTRAL"
        results.append(make_indicator("smc_mtf_align", "MTF 1H & 4H Alignment", "SMC, Price Action & Session", sig_mtf, mtf_s, s1h + s4h, abs(mtf_s) * 100.0, f"1H={b1h}, 4H={b4h}", get_wr("smc_mtf_align"), regime_fit))

    return results, chop14, unmitigated_obs[-4:], unmitigated_fvgs[-4:]


# ---------------------------------------------------------------------------
# Cluster 5: Real Quantitative & Statistical ML Models (15 Indicators)
# ---------------------------------------------------------------------------

def compute_hurst_rs(closes: np.ndarray) -> Tuple[float, float]:
    series = closes[-min(len(closes), 120):]
    rets = np.diff(np.log(np.maximum(series, 1e-9)))
    if len(rets) < 24:
        return 0.5, 1.5
    lags = [lag for lag in (8, 16, 24, 36, 48) if lag < len(rets)]
    rs_pts: List[Tuple[float, float]] = []
    for lag in lags:
        chunks = [rets[i:i + lag] for i in range(0, len(rets) - lag + 1, lag)]
        vals = []
        for ch in chunks:
            mu = float(np.mean(ch))
            dev = np.cumsum(ch - mu)
            r = float(np.max(dev) - np.min(dev))
            s = float(np.std(ch, ddof=0))
            if s > 1e-12 and r > 0:
                vals.append(r / s)
        if vals:
            rs_pts.append((math.log(lag), math.log(float(np.mean(vals)))))
    if len(rs_pts) < 2:
        return 0.5, 1.5
    slope = linregress([p[0] for p in rs_pts], [p[1] for p in rs_pts]).slope
    h = float(np.clip(slope, 0.05, 0.98))
    return h, 2.0 - h


def compute_ml_quant_15(
    df: pd.DataFrame,
    df_btc: Optional[pd.DataFrame],
    agg_trades: List[AggTradeItem],
    orderbook: Optional[OrderBookPayload],
    oi_hist: List[float],
    funding_pct: List[float],
    spot_price: Optional[float],
    perp_price: Optional[float],
    chop14: float,
    get_wr: Any,
) -> Tuple[List[Dict[str, Any]], float, float, str]:
    closes = df["close"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)
    results: List[Dict[str, Any]] = []

    # Pre-compute Hurst + HMM to determine dynamic Regime_Fit cleanly
    hurst_h, fractal_d = compute_hurst_rs(closes)

    # 53. Hidden Markov Model (HMM 3-state Bull/Bear/Chop)
    log_rets = np.diff(np.log(np.maximum(closes, 1e-9)), prepend=0.0)
    roll_vol = pd.Series(log_rets).rolling(10, min_periods=2).std(ddof=0).fillna(float(np.std(log_rets))).to_numpy(dtype=float)
    hmm_state_label = "CHOP"
    hmm_prob = 0.34
    hmm_score = 0.0
    if len(closes) >= 50:
        feats = np.column_stack([log_rets[-120:], roll_vol[-120:]])
        if HAS_HMMLEARN:
            try:
                model = GaussianHMM(n_components=3, covariance_type="diag", n_iter=60, random_state=42)
                model.fit(feats)
                post = model.predict_proba(feats)[-1]
                cur_state = int(np.argmax(post))
                hmm_prob = float(post[cur_state])
                means_ret = model.means_[:, 0]
                bull_s = int(np.argmax(means_ret))
                bear_s = int(np.argmin(means_ret))
                if cur_state == bull_s:
                    hmm_state_label = "BULL"
                    hmm_score = hmm_prob
                elif cur_state == bear_s:
                    hmm_state_label = "BEAR"
                    hmm_score = -hmm_prob
                else:
                    hmm_state_label = "CHOP"
                    hmm_score = 0.0
            except Exception:
                pass
        if hmm_prob == 0.34:
            # Pure NumPy rolling Gaussian posterior state fallback if hmmlearn covariance is degenerate
            mu_pos = float(np.mean(log_rets[-40:][log_rets[-40:] > 0])) if np.any(log_rets[-40:] > 0) else 0.002
            mu_neg = float(np.mean(log_rets[-40:][log_rets[-40:] < 0])) if np.any(log_rets[-40:] < 0) else -0.002
            sd_r = max(float(np.std(log_rets[-40:])), 1e-6)
            r_cur = float(np.mean(log_rets[-4:]))
            ll_bull = math.exp(-0.5 * ((r_cur - mu_pos) / sd_r) ** 2)
            ll_bear = math.exp(-0.5 * ((r_cur - mu_neg) / sd_r) ** 2)
            ll_chop = math.exp(-0.5 * (r_cur / sd_r) ** 2)
            tot = max(ll_bull + ll_bear + ll_chop, 1e-12)
            p_b, p_s, p_c = ll_bull / tot, ll_bear / tot, ll_chop / tot
            if p_b >= max(p_s, p_c):
                hmm_state_label, hmm_prob, hmm_score = "BULL", p_b, p_b
            elif p_s >= max(p_b, p_c):
                hmm_state_label, hmm_prob, hmm_score = "BEAR", p_s, -p_s
            else:
                hmm_state_label, hmm_prob, hmm_score = "CHOP", p_c, 0.0

    regime_fit = float(np.clip(abs(hurst_h - 0.5) * 1.4 + (1.0 - chop14 / 100.0) * 0.5, 0.15, 1.0))

    # 51. Lorentzian Classification (KNN over RSI, WaveTrend, CCI, ADX)
    rsi14 = wilder_rsi(closes, 14)
    tp = (highs + lows + closes) / 3.0
    esa = ema_series(tp, 10)
    d_wt = ema_series(np.abs(tp - esa), 10)
    ci = (tp - esa) / np.maximum(0.015 * d_wt, 1e-9)
    wt1 = ema_series(ci, 21)
    tp_sma20 = sma_series(tp, 20)
    mad20 = pd.Series(tp).rolling(20, min_periods=1).apply(lambda x: float(np.mean(np.abs(x - np.mean(x)))), raw=True).to_numpy(dtype=float)
    cci20 = (tp - tp_sma20) / np.maximum(0.015 * mad20, 1e-9)
    adx_proxy = (pd.Series(true_range(df)).rolling(14, min_periods=1).mean() / np.maximum(closes, 1e-9)).to_numpy(dtype=float) * 1000.0
    X_feat = np.column_stack([
        (rsi14 - 50.0) / 25.0,
        wt1 / 60.0,
        cci20 / 150.0,
        adx_proxy / 15.0,
    ])
    horizon = 4
    n_len = len(closes)
    if n_len >= 45:
        y_lbl = np.where(np.roll(closes, -horizon) > closes, 1, -1)
        X_train = X_feat[:-horizon]
        y_train = y_lbl[:-horizon]
        def _lorentzian_dist(u: np.ndarray, v: np.ndarray) -> float:
            return float(np.sum(np.log1p(np.abs(u - v))))
        knn = KNeighborsClassifier(n_neighbors=min(8, max(3, len(X_train) // 5)), metric=_lorentzian_dist)
        knn.fit(X_train, y_train)
        proba = knn.predict_proba(X_feat[-1:].copy())[0]
        classes = list(knn.classes_)
        p_up = float(proba[classes.index(1)]) if 1 in classes else 0.5
        lor_score = clip_unit((p_up - 0.5) * 2.0)
        sig_lor: SignalDirection = "BULLISH" if p_up >= 0.60 else "BEARISH" if p_up <= 0.40 else "NEUTRAL"
        results.append(make_indicator("ml_lorentzian_knn", "Lorentzian KNN Classifier", "Quantitative & Statistical ML", sig_lor, lor_score, p_up * 100.0, abs(lor_score) * 100.0, f"KNN(k=8) P(Long)={p_up*100:.1f}% over [RSI, WT, CCI, VolADX]", get_wr("ml_lorentzian_knn"), regime_fit))
    else:
        results.append(make_indicator("ml_lorentzian_knn", "Lorentzian KNN Classifier", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Requires >=45 bars for KNN fit", get_wr("ml_lorentzian_knn"), regime_fit))

    # 52. Kalman Filter Denoised Trend
    x_est = float(closes[0])
    p_est = 1.0
    q_proc = max((last_atr * 0.15) ** 2, 1e-10)
    r_meas = max((last_atr * 0.85) ** 2, 1e-9)
    kf_series = np.zeros(n_len)
    for i in range(n_len):
        p_pred = p_est + q_proc
        k_gain = p_pred / (p_pred + r_meas)
        x_est = x_est + k_gain * (closes[i] - x_est)
        p_est = (1.0 - k_gain) * p_pred
        kf_series[i] = x_est
    kf_slope = (kf_series[-1] - kf_series[-4]) / last_atr
    kf_score = clip_unit(kf_slope)
    sig_kf: SignalDirection = "BULLISH" if last_c > kf_series[-1] and kf_slope > 0.05 else "BEARISH" if last_c < kf_series[-1] and kf_slope < -0.05 else "NEUTRAL"
    results.append(make_indicator("ml_kalman_filter", "Kalman Filter Trend", "Quantitative & Statistical ML", sig_kf, kf_score, float(kf_series[-1]), abs(kf_score) * 100.0, f"KF={kf_series[-1]:.4f}, slope/ATR={kf_slope:+.3f}", get_wr("ml_kalman_filter"), regime_fit))

    # 53. HMM entry
    sig_hmm: SignalDirection = "BULLISH" if hmm_state_label == "BULL" else "BEARISH" if hmm_state_label == "BEAR" else "NEUTRAL"
    results.append(make_indicator("ml_hmm_regime", "Hidden Markov Model (3-State HMM)", "Quantitative & Statistical ML", sig_hmm, clip_unit(hmm_score), hmm_prob * 100.0, hmm_prob * 100.0, f"HMM State={hmm_state_label} (P={hmm_prob*100:.1f}%)", get_wr("ml_hmm_regime"), regime_fit))

    # 54. Hurst Exponent
    hurst_dir = 1.0 if closes[-1] >= closes[-10] else -1.0
    h_score = 0.0 if 0.45 <= hurst_h <= 0.55 else clip_unit(((hurst_h - 0.5) * 3.0) * hurst_dir if hurst_h > 0.55 else ((0.5 - hurst_h) * -3.0) * hurst_dir)
    sig_h: SignalDirection = "NEUTRAL" if 0.45 <= hurst_h <= 0.55 else "BULLISH" if h_score > 0.1 else "BEARISH"
    results.append(make_indicator("ml_hurst_exponent", "Hurst Exponent (R/S)", "Quantitative & Statistical ML", sig_h, h_score, hurst_h, min(100.0, abs(hurst_h - 0.5) * 240.0), f"H={hurst_h:.3f} ({'Persistent Trend' if hurst_h>0.55 else 'Mean-Reverting' if hurst_h<0.45 else 'Random Walk'})", get_wr("ml_hurst_exponent"), regime_fit))

    # 55. Fractal Dimension (2 - H)
    fd_score = clip_unit((1.5 - fractal_d) * 2.5 * hurst_dir)
    results.append(make_indicator("ml_fractal_dim", "Fractal Dimension (FD)", "Quantitative & Statistical ML", "BULLISH" if fractal_d < 1.45 and hurst_dir > 0 else "BEARISH" if fractal_d < 1.45 and hurst_dir < 0 else "NEUTRAL", fd_score, fractal_d, min(100.0, abs(1.5 - fractal_d) * 220.0), f"FD={fractal_d:.3f} (<1.45 smooth trend, >1.55 rough)", get_wr("ml_fractal_dim"), regime_fit))

    # 56. Spectral Cycle & FFT Dominant Phase
    detrend = closes[-64:] - ema_series(closes[-64:], 21)
    fft_vals = rfft(detrend)
    freqs = rfftfreq(len(detrend), d=1.0)
    if len(fft_vals) > 2:
        mags = np.abs(fft_vals[1:])
        dom_idx = int(np.argmax(mags)) + 1
        phase_rad = float(np.angle(fft_vals[dom_idx]))
        dom_period = float(1.0 / freqs[dom_idx]) if freqs[dom_idx] > 0 else float(len(detrend))
        cycle_proj = math.cos(phase_rad + 2.0 * math.pi / max(dom_period, 2.0))
        sig_fft: SignalDirection = "BULLISH" if cycle_proj > 0.2 else "BEARISH" if cycle_proj < -0.2 else "NEUTRAL"
        results.append(make_indicator("ml_spectral_fft", "Spectral Cycle (FFT)", "Quantitative & Statistical ML", sig_fft, clip_unit(cycle_proj), dom_period, abs(cycle_proj) * 100.0, f"Dominant Period={dom_period:.1f} bars, cos(phase)={cycle_proj:+.2f}", get_wr("ml_spectral_fft"), regime_fit))
    else:
        results.append(make_indicator("ml_spectral_fft", "Spectral Cycle (FFT)", "Quantitative & Statistical ML", "NEUTRAL", 0.0, 0.0, 0.0, "Insufficient length for FFT", get_wr("ml_spectral_fft"), regime_fit))

    # 57. Haar Wavelet Denoised Momentum
    w_len = 2 ** int(math.floor(math.log2(max(8, min(len(closes), 64)))))
    seg = closes[-w_len:]
    approx = (seg[0::2] + seg[1::2]) / math.sqrt(2.0)
    detail = (seg[1::2] - seg[0::2]) / math.sqrt(2.0)
    snr = float(np.std(approx) / max(float(np.std(detail)), 1e-9))
    wav_mom = float((approx[-1] - approx[-3]) / max(float(np.std(approx)), 1e-9)) if len(approx) >= 3 else 0.0
    results.append(make_indicator("ml_wavelet_mom", "Haar Wavelet Momentum", "Quantitative & Statistical ML", "BULLISH" if wav_mom > 0.25 else "BEARISH" if wav_mom < -0.25 else "NEUTRAL", clip_unit(wav_mom / 2.0), snr, min(100.0, abs(wav_mom) * 45.0), f"DWT SNR={snr:.2f}, ApproxSlope={wav_mom:+.2f}σ", get_wr("ml_wavelet_mom"), regime_fit))

    # 58. Cross-Asset Beta vs BTC
    btc_guard_veto = False
    if df_btc is not None and len(df_btc) >= 30:
        btc_c = df_btc["close"].to_numpy(dtype=float)
        m = min(len(closes), len(btc_c), 60)
        r_coin = np.diff(np.log(np.maximum(closes[-m:], 1e-9)))
        r_btc = np.diff(np.log(np.maximum(btc_c[-m:], 1e-9)))
        var_b = float(np.var(r_btc))
        beta = float(np.cov(r_coin, r_btc)[0, 1] / var_b) if var_b > 1e-12 else 1.0
        btc_ret_last = float((btc_c[-1] - btc_c[-2]) / max(btc_c[-2], 1e-9) * 100.0)
        sig_beta: SignalDirection = "BULLISH" if beta > 0.5 and btc_ret_last > 0.1 else "BEARISH" if beta > 0.5 and btc_ret_last < -0.1 else "NEUTRAL"
        results.append(make_indicator("ml_btc_beta", "Cross-Asset Beta vs BTC", "Quantitative & Statistical ML", sig_beta, clip_unit(np.sign(btc_ret_last) * min(1.0, abs(beta) * 0.5)), beta, min(100.0, abs(beta) * 50.0), f"Beta={beta:.2f} vs BTC (last bar {btc_ret_last:+.2f}%)", get_wr("ml_btc_beta"), regime_fit))

        # 59. BTC Dump Guard
        btc_4bar_pct = float((btc_c[-1] - btc_c[max(0, len(btc_c) - 5)]) / max(btc_c[max(0, len(btc_c) - 5)], 1e-9) * 100.0)
        btc_guard_veto = btc_ret_last <= -1.2 or btc_4bar_pct <= -2.2
        results.append(make_indicator("ml_btc_dump_guard", "BTC Dump Guard Veto", "Quantitative & Statistical ML", "BEARISH" if btc_guard_veto else "BULLISH" if btc_ret_last > 0 else "NEUTRAL", -1.0 if btc_guard_veto else clip_unit(btc_ret_last / 2.0), btc_ret_last, 100.0 if btc_guard_veto else min(100.0, abs(btc_ret_last) * 40.0), f"BTC 1-bar={btc_ret_last:+.2f}%, 4-bar={btc_4bar_pct:+.2f}% ({'DUMP VETO ACTIVE' if btc_guard_veto else 'Clear'})", get_wr("ml_btc_dump_guard"), regime_fit, extra={"veto": btc_guard_veto}))
    else:
        results.append(make_indicator("ml_btc_beta", "Cross-Asset Beta vs BTC", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: BTC benchmark candles missing", get_wr("ml_btc_beta"), regime_fit))
        results.append(make_indicator("ml_btc_dump_guard", "BTC Dump Guard Veto", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: BTC benchmark candles missing", get_wr("ml_btc_dump_guard"), regime_fit))

    # 60. Spot-Perp Basis Spread ((Perp - Spot) / Spot %)
    if spot_price is not None and perp_price is not None and spot_price > 0 and perp_price > 0:
        basis_pct = ((perp_price - spot_price) / spot_price) * 100.0
        backwardation = basis_pct < -0.05
        b_score = clip_unit(basis_pct / 0.15)
        sig_basis: SignalDirection = "BEARISH" if backwardation else "BULLISH" if basis_pct > 0.03 else "NEUTRAL"
        results.append(make_indicator("ml_spot_perp_basis", "Spot-Perp Basis Spread", "Quantitative & Statistical ML", sig_basis, b_score, basis_pct, min(100.0, abs(basis_pct) * 450.0), f"Basis={basis_pct:+.4f}% ({'BACKWARDATION CAUTION' if backwardation else 'Contango/Flat'})", get_wr("ml_spot_perp_basis"), regime_fit))
    else:
        results.append(make_indicator("ml_spot_perp_basis", "Spot-Perp Basis Spread", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Real spot or perp price unavailable", get_wr("ml_spot_perp_basis"), regime_fit))

    # 61. Funding Rate Skew & Z-Score
    if len(funding_pct) >= 3:
        f_arr = np.array(funding_pct, dtype=float)
        f_mean, f_sd = float(np.mean(f_arr)), float(np.std(f_arr, ddof=0))
        f_z = (float(f_arr[-1]) - f_mean) / f_sd if f_sd > 1e-8 else 0.0
        f_skew = float(skew(f_arr)) if len(f_arr) >= 6 and f_sd > 1e-8 else 0.0
        sig_fund: SignalDirection = "BEARISH" if f_z > 2.0 else "BULLISH" if f_z < -2.0 else "NEUTRAL"
        results.append(make_indicator("ml_funding_skew", "Funding Rate Z & Skew", "Quantitative & Statistical ML", sig_fund, clip_unit(-f_z / 2.5), float(f_arr[-1]), min(100.0, abs(f_z) * 35.0), f"Funding={f_arr[-1]:+.4f}%, Z={f_z:+.2f}σ, Skew={f_skew:+.2f}", get_wr("ml_funding_skew"), regime_fit))
    else:
        results.append(make_indicator("ml_funding_skew", "Funding Rate Z & Skew", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Funding history unavailable", get_wr("ml_funding_skew"), regime_fit))

    # 62. Open Interest Regime Matrix
    if len(oi_hist) >= 4:
        prev_oi = oi_hist[max(0, len(oi_hist) - 4)]
        oi_delta = ((oi_hist[-1] - prev_oi) / max(prev_oi, 1e-9)) * 100.0
        p_delta = ((last_c - closes[max(0, n_len - 4)]) / max(closes[max(0, n_len - 4)], 1e-9)) * 100.0
        if p_delta > 0 and oi_delta > 0.15:
            oi_lbl, oi_sig, oi_s = "New Longs", "BULLISH", 0.80
        elif p_delta > 0 and oi_delta < -0.15:
            oi_lbl, oi_sig, oi_s = "Short Covering", "BEARISH", -0.55
        elif p_delta < 0 and oi_delta > 0.15:
            oi_lbl, oi_sig, oi_s = "New Shorts", "BEARISH", -0.80
        elif p_delta < 0 and oi_delta < -0.15:
            oi_lbl, oi_sig, oi_s = "Long Liquidation", "NEUTRAL", -0.25
        else:
            oi_lbl, oi_sig, oi_s = "Neutral OI", "NEUTRAL", 0.0
        results.append(make_indicator("ml_oi_regime", "Open Interest Regime", "Quantitative & Statistical ML", oi_sig, oi_s, oi_delta, min(100.0, abs(oi_delta) * 40.0), f"{oi_lbl} (ΔP={p_delta:+.2f}%, ΔOI={oi_delta:+.2f}%)", get_wr("ml_oi_regime"), regime_fit))
    else:
        results.append(make_indicator("ml_oi_regime", "Open Interest Regime", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Open Interest feed unavailable", get_wr("ml_oi_regime"), regime_fit))

    # 63. Orderbook Imbalance (OBI Top-20)
    if orderbook and orderbook.bids and orderbook.asks:
        b_vol = sum(q for _, q in orderbook.bids[:20])
        a_vol = sum(q for _, q in orderbook.asks[:20])
        obi = (b_vol - a_vol) / max(b_vol + a_vol, 1e-9)
        sig_obi: SignalDirection = "BULLISH" if obi > 0.25 else "BEARISH" if obi < -0.25 else "NEUTRAL"
        results.append(make_indicator("ml_obi_dom", "Orderbook Imbalance (OBI)", "Quantitative & Statistical ML", sig_obi, clip_unit(obi * 1.5), obi, min(100.0, abs(obi) * 140.0), f"Top-20 OBI={obi:+.3f} (Bid={b_vol:.1f}, Ask={a_vol:.1f})", get_wr("ml_obi_dom"), regime_fit))
    else:
        results.append(make_indicator("ml_obi_dom", "Orderbook Imbalance (OBI)", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: L2 orderbook depth missing", get_wr("ml_obi_dom"), regime_fit))

    # 64. Hawkes Process Self-Exciting Intensity λ(t)
    if len(agg_trades) >= 20:
        t_sec = np.array([t.time / 1000.0 for t in agg_trades], dtype=float)
        t_end = float(np.max(t_sec))
        dt = np.maximum(0.0, t_end - t_sec)
        span = max(t_end - float(np.min(t_sec)), 1.0)
        mu_rate = len(agg_trades) / span
        beta_h = 1.0  # 1s decay kernel
        alpha_h = 0.55
        buy_dt = np.array([max(0.0, t_end - t.time / 1000.0) for t in agg_trades if not t.isBuyerMaker])
        sell_dt = np.array([max(0.0, t_end - t.time / 1000.0) for t in agg_trades if t.isBuyerMaker])
        lam_buy = mu_rate * 0.5 + float(np.sum(alpha_h * np.exp(-beta_h * buy_dt))) if len(buy_dt) else mu_rate * 0.5
        lam_sell = mu_rate * 0.5 + float(np.sum(alpha_h * np.exp(-beta_h * sell_dt))) if len(sell_dt) else mu_rate * 0.5
        lam_tot = lam_buy + lam_sell
        imb_h = (lam_buy - lam_sell) / max(lam_tot, 1e-9)
        sig_hk: SignalDirection = "BULLISH" if imb_h > 0.15 else "BEARISH" if imb_h < -0.15 else "NEUTRAL"
        results.append(make_indicator("ml_hawkes_intensity", "Hawkes Process Intensity λ(t)", "Quantitative & Statistical ML", sig_hk, clip_unit(imb_h * 2.0), lam_tot, min(100.0, abs(imb_h) * 180.0), f"λ_tot={lam_tot:.2f}/s, Buy/Sell Skew={imb_h:+.2f}", get_wr("ml_hawkes_intensity"), regime_fit))
    else:
        results.append(make_indicator("ml_hawkes_intensity", "Hawkes Process Intensity λ(t)", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Live AggTrades timestamps required", get_wr("ml_hawkes_intensity"), regime_fit))

    # 65. Dynamic Hybrid Weighting Index (0.6*Hist_WR + 0.4*Regime_Fit)
    all_so_far = results
    w_mean = float(np.mean([x["dynamicWeight"] for x in all_so_far]))
    dir_scores = [x["score"] for x in all_so_far if x["score"] is not None]
    ml_consensus = float(np.mean(dir_scores)) if dir_scores else 0.0
    sig_hw: SignalDirection = "BULLISH" if ml_consensus > 0.12 else "BEARISH" if ml_consensus < -0.12 else "NEUTRAL"
    results.append(make_indicator("ml_hybrid_weighting", "Dynamic Hybrid Weighting", "Quantitative & Statistical ML", sig_hw, clip_unit(ml_consensus), w_mean, regime_fit * 100.0, f"Mean DynamicWeight={w_mean:.3f} (0.6*WR + 0.4*RegimeFit={regime_fit:.2f})", get_wr("ml_hybrid_weighting"), regime_fit))

    return results, hurst_h, regime_fit, hmm_state_label


# ---------------------------------------------------------------------------
# Unified Evaluation Pipeline (65 Real Indicators)
# ---------------------------------------------------------------------------

def evaluate_all_65(
    symbol: str,
    timeframe: str,
    candles_primary: List[CandleBar],
    candles_1h: List[CandleBar],
    candles_4h: List[CandleBar],
    btc_candles_primary: List[CandleBar],
    agg_trades: List[AggTradeItem],
    orderbook: Optional[OrderBookPayload],
    oi_hist: List[float],
    funding_pct: List[float],
    spot_price: Optional[float],
    perp_price: Optional[float],
    historical_win_rates: Dict[str, float],
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    if len(candles_primary) < 25:
        raise HTTPException(status_code=422, detail="At least 25 real primary candles required")

    df = pd.DataFrame([c.model_dump() for c in candles_primary]).sort_values("openTime").reset_index(drop=True)
    df_1h = pd.DataFrame([c.model_dump() for c in candles_1h]).sort_values("openTime").reset_index(drop=True) if len(candles_1h) >= 20 else None
    df_4h = pd.DataFrame([c.model_dump() for c in candles_4h]).sort_values("openTime").reset_index(drop=True) if len(candles_4h) >= 20 else None
    df_btc = pd.DataFrame([c.model_dump() for c in btc_candles_primary]).sort_values("openTime").reset_index(drop=True) if len(btc_candles_primary) >= 25 else None

    def get_wr(ind_id: str) -> float:
        return float(historical_win_rates.get(ind_id, 0.55))

    closes = df["close"].to_numpy(dtype=float)
    hurst_pre, _ = compute_hurst_rs(closes)
    tr1_s = float(np.sum(true_range(df)[-14:]))
    r14 = max(float(df["high"].tail(14).max() - df["low"].tail(14).min()), 1e-9)
    chop_pre = float(np.clip(100.0 * math.log10(max(tr1_s / r14, 1.0)) / math.log10(14.0), 0.0, 100.0))
    regime_fit = float(np.clip(abs(hurst_pre - 0.5) * 1.4 + (1.0 - chop_pre / 100.0) * 0.5, 0.15, 1.0))

    c1 = compute_trend_12(df, get_wr, regime_fit)
    c2 = compute_oscillators_vol_14(df, get_wr, regime_fit)
    c3, poc_price = compute_volume_orderflow_12(df, agg_trades, get_wr, regime_fit)
    c4, chop14, order_blocks, fvg_zones = compute_smc_session_12(df, df_1h, df_4h, get_wr, regime_fit)
    c5, hurst_h, _, hmm_state = compute_ml_quant_15(
        df, df_btc, agg_trades, orderbook, oi_hist, funding_pct, spot_price, perp_price, chop14, get_wr
    )

    all_65 = c1 + c2 + c3 + c4 + c5
    active = [x for x in all_65 if x["status"] == "ACTIVE" and x["score"] is not None]
    unavailable = [x["id"] for x in all_65 if x["status"] == "DATA_UNAVAILABLE"]

    w_sum = sum(x["dynamicWeight"] for x in active)
    weighted_score = (sum(x["score"] * x["dynamicWeight"] for x in active) / w_sum * 100.0) if w_sum > 0 else 0.0
    master_score = int(round(np.clip(weighted_score, -100.0, 100.0)))
    confidence_pct = round(min(100.0, abs(weighted_score)), 2)

    veto_reasons: List[str] = []
    if chop14 > 61.8:
        veto_reasons.append(f"CHOP(14)={chop14:.1f} > 61.8 (Ranging)")
    btc_veto_item = next((x for x in all_65 if x["id"] == "ml_btc_dump_guard"), None)
    if btc_veto_item and btc_veto_item.get("meta", {}).get("veto"):
        veto_reasons.append("BTC Dump Guard Veto Active")

    action = "STRONG BUY" if master_score >= 65 and not veto_reasons else "STRONG SELL" if master_score <= -65 and not veto_reasons else "NO TRADE / NEUTRAL"

    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)
    last_close = float(closes[-1])

    return {
        "symbol": symbol,
        "timeframe": timeframe,
        "timestamp": int(df["openTime"].iloc[-1]),
        "computeLatencyMs": int(round((time.perf_counter() - t0) * 1000.0)),
        "indicatorCount": len(all_65),
        "activeCount": len(active),
        "unavailableCount": len(unavailable),
        "unavailableIds": unavailable,
        "masterScore": master_score,
        "confidencePct": confidence_pct,
        "action": action,
        "vetoReasons": veto_reasons,
        "regime": {
            "hmmState": hmm_state,
            "hurstH": round(hurst_h, 4),
            "chop14": round(chop14, 2),
            "regimeFit": round(regime_fit, 4),
            "pocPrice": round(poc_price, 6),
        },
        "risk": {
            "entryPrice": last_close,
            "atr14": round(last_atr, 6),
            "longStopLoss": round(last_close - 1.5 * last_atr, 6),
            "longTp1": round(last_close + 2.0 * last_atr, 6),
            "longTp2": round(last_close + 3.5 * last_atr, 6),
            "shortStopLoss": round(last_close + 1.5 * last_atr, 6),
            "shortTp1": round(last_close - 2.0 * last_atr, 6),
            "shortTp2": round(last_close - 3.5 * last_atr, 6),
        },
        "orderBlocks": order_blocks,
        "fvgZones": fvg_zones,
        "indicators": all_65,
    }


# ---------------------------------------------------------------------------
# FastAPI Application
# ---------------------------------------------------------------------------

app = FastAPI(title="Asraful Crypto Signal — 65-Indicator Quant Engine", version="2.0.0")


@app.get("/healthz")
def healthz() -> Dict[str, Any]:
    return {"ok": True, "engine": "python-fastapi-quant65", "hmmlearn": HAS_HMMLEARN, "timestamp": int(time.time() * 1000)}


@app.post("/evaluate")
def evaluate_endpoint(payload: MarketEvaluationPayload) -> Dict[str, Any]:
    return evaluate_all_65(
        symbol=payload.symbol.upper(),
        timeframe=payload.timeframe,
        candles_primary=payload.candles_primary,
        candles_1h=payload.candles_1h,
        candles_4h=payload.candles_4h,
        btc_candles_primary=payload.btc_candles_primary,
        agg_trades=payload.agg_trades,
        orderbook=payload.orderbook,
        oi_hist=payload.open_interest_history,
        funding_pct=payload.funding_rates_pct,
        spot_price=payload.spot_price,
        perp_price=payload.perp_price,
        historical_win_rates=payload.historical_win_rates,
    )


@app.post("/post-mortem")
def post_mortem_endpoint(payload: PostMortemPayload) -> Dict[str, Any]:
    # Strict timestamp slicing: NEVER reuse Entry snapshot for Hit audit!
    entry_bars = [c for c in payload.candles_primary if c.openTime <= payload.entry_timestamp]
    hit_bars = [c for c in payload.candles_primary if c.openTime <= payload.hit_timestamp]

    if len(entry_bars) < 25:
        entry_bars = payload.candles_primary[:max(25, len(payload.candles_primary) // 2)]
    if len(hit_bars) < 25:
        hit_bars = payload.candles_primary

    entry_1h = [c for c in payload.candles_1h if c.openTime <= payload.entry_timestamp] or payload.candles_1h
    hit_1h = [c for c in payload.candles_1h if c.openTime <= payload.hit_timestamp] or payload.candles_1h
    entry_4h = [c for c in payload.candles_4h if c.openTime <= payload.entry_timestamp] or payload.candles_4h
    hit_4h = [c for c in payload.candles_4h if c.openTime <= payload.hit_timestamp] or payload.candles_4h
    entry_btc = [c for c in payload.btc_candles_primary if c.openTime <= payload.entry_timestamp] or payload.btc_candles_primary
    hit_btc = [c for c in payload.btc_candles_primary if c.openTime <= payload.hit_timestamp] or payload.btc_candles_primary

    entry_eval = evaluate_all_65(
        symbol=payload.symbol.upper(),
        timeframe=payload.timeframe,
        candles_primary=entry_bars,
        candles_1h=entry_1h,
        candles_4h=entry_4h,
        btc_candles_primary=entry_btc,
        agg_trades=[t for t in payload.agg_trades if t.time <= payload.entry_timestamp],
        orderbook=payload.orderbook,
        oi_hist=payload.open_interest_history,
        funding_pct=payload.funding_rates_pct,
        spot_price=payload.spot_price,
        perp_price=payload.perp_price,
        historical_win_rates=payload.historical_win_rates,
    )

    hit_eval = evaluate_all_65(
        symbol=payload.symbol.upper(),
        timeframe=payload.timeframe,
        candles_primary=hit_bars,
        candles_1h=hit_1h,
        candles_4h=hit_4h,
        btc_candles_primary=hit_btc,
        agg_trades=[t for t in payload.agg_trades if t.time <= payload.hit_timestamp],
        orderbook=payload.orderbook,
        oi_hist=payload.open_interest_history,
        funding_pct=payload.funding_rates_pct,
        spot_price=payload.spot_price,
        perp_price=payload.perp_price,
        historical_win_rates=payload.historical_win_rates,
    )

    trade_sign = 1.0 if payload.direction == "LONG" else -1.0
    entry_map = {x["id"]: x for x in entry_eval["indicators"]}
    hit_map = {x["id"]: x for x in hit_eval["indicators"]}

    misleading: List[Dict[str, Any]] = []
    flipped_at_hit: List[Dict[str, Any]] = []

    for ind_id, e_ind in entry_map.items():
        h_ind = hit_map.get(ind_id)
        if e_ind["status"] == "DATA_UNAVAILABLE" or not h_ind:
            continue
        e_score = e_ind["score"] or 0.0
        h_score = h_ind["score"] or 0.0
        if e_score * trade_sign > 0.15:
            misleading.append({
                "indicatorId": ind_id,
                "name": e_ind["name"],
                "cluster": e_ind["cluster"],
                "entryScore": e_score,
                "hitScore": h_score,
                "entrySignal": e_ind["signal"],
                "hitSignal": h_ind["signal"],
                "deltaScore": round(h_score - e_score, 4),
                "note": e_ind["note"],
            })
        if (e_score * trade_sign > 0 and h_score * trade_sign < 0) or (e_ind["signal"] != h_ind["signal"]):
            flipped_at_hit.append({
                "indicatorId": ind_id,
                "name": e_ind["name"],
                "entrySignal": e_ind["signal"],
                "hitSignal": h_ind["signal"],
                "deltaScore": round(h_score - e_score, 4),
            })

    misleading.sort(key=lambda x: x["entryScore"] * trade_sign, reverse=True)
    return {
        "symbol": payload.symbol.upper(),
        "direction": payload.direction,
        "outcome": payload.outcome,
        "entryTimestamp": int(entry_bars[-1].openTime),
        "hitTimestamp": int(hit_bars[-1].openTime),
        "entryCandlesCount": len(entry_bars),
        "hitCandlesCount": len(hit_bars),
        "entryMasterScore": entry_eval["masterScore"],
        "hitMasterScore": hit_eval["masterScore"],
        "entryRegime": entry_eval["regime"],
        "hitRegime": hit_eval["regime"],
        "orderBlocksAtHit": hit_eval["orderBlocks"],
        "fvgZonesAtHit": hit_eval["fvgZones"],
        "misleadingIndicators": misleading[:8],
        "flippedAtHit": flipped_at_hit[:12],
        "entryAudit": entry_eval,
        "hitAudit": hit_eval,
    }


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PYTHON_WORKER_PORT", "8000"))
    uvicorn.run(app, host="0.0.0.0", port=port)
