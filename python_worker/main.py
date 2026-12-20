"""
Asraful Crypto Signal — Production FastAPI 65-Indicator Quantitative & ML Engine
Zero-Mock / Real Data Only + NaN/Inf-Hardened + Per-Indicator Isolation:
- All 65 technical, volume/orderflow, SMC/session, and statistical ML indicators
  are computed exclusively from real exchange OHLCV, AggTrades, Orderbook, Open Interest,
  Funding Rate, Spot-Perp Basis, and BTC benchmark series.
- Every indicator runs inside an isolated guard so insufficient history or degenerate
  bar slices emit status="INSUFFICIENT_DATA" / "DATA_UNAVAILABLE" without ever crashing
  the endpoint with HTTP 500.
- Recursive NaN/Inf sanitizer strips non-finite floats before JSON serialization.
"""

from __future__ import annotations

import math
import os
import time
import traceback
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Literal, Optional, Tuple

import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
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
# NaN / Inf & JSON Serialization Guards
# ---------------------------------------------------------------------------

def safe_float(val: Any, default: float = 0.0) -> float:
    try:
        if val is None or isinstance(val, bool):
            return default
        f = float(val)
        return f if math.isfinite(f) else default
    except Exception:
        return default


def safe_opt_float(val: Any) -> Optional[float]:
    try:
        if val is None or isinstance(val, bool):
            return None
        f = float(val)
        return f if math.isfinite(f) else None
    except Exception:
        return None


def clean_array(arr: Any, fill: float = 0.0) -> np.ndarray:
    a = np.asarray(arr, dtype=float)
    return np.nan_to_num(a, nan=fill, posinf=fill, neginf=fill)


def sanitize_json_value(obj: Any) -> Any:
    if obj is None or isinstance(obj, (str, bool)):
        return obj
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        f = float(obj)
        return f if math.isfinite(f) else None
    if isinstance(obj, np.bool_):
        return bool(obj)
    if isinstance(obj, np.ndarray):
        return [sanitize_json_value(x) for x in obj.tolist()]
    if isinstance(obj, dict):
        return {str(k): sanitize_json_value(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [sanitize_json_value(x) for x in obj]
    return str(obj)


def safe_linregress_slope_intercept(x: np.ndarray, y: np.ndarray) -> Tuple[float, float]:
    x_c = clean_array(x)
    y_c = clean_array(y)
    if len(x_c) < 2 or len(y_c) < 2 or float(np.std(x_c)) <= 1e-12:
        return 0.0, float(y_c[-1]) if len(y_c) else 0.0
    if float(np.std(y_c)) <= 1e-12:
        return 0.0, float(y_c[-1])
    res = linregress(x_c, y_c)
    return safe_float(res.slope, 0.0), safe_float(res.intercept, float(y_c[-1]))


# ---------------------------------------------------------------------------
# Flexible Pydantic Schemas (Lenient Validation)
# ---------------------------------------------------------------------------

class CandleBar(BaseModel):
    model_config = ConfigDict(extra="ignore")

    openTime: float = 0
    open: float = 0.0
    high: float = 0.0
    low: float = 0.0
    close: float = 0.0
    volume: float = 0.0
    takerBuyBaseVol: Optional[float] = None

    @field_validator("open", "high", "low", "close", "volume", mode="before")
    @classmethod
    def _v_float(cls, v: Any) -> float:
        return safe_float(v, 0.0)

    @field_validator("takerBuyBaseVol", mode="before")
    @classmethod
    def _v_opt_float(cls, v: Any) -> Optional[float]:
        return safe_opt_float(v)

    @field_validator("openTime", mode="before")
    @classmethod
    def _v_time(cls, v: Any) -> float:
        return safe_float(v, 0.0)


class AggTradeItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    price: float = 0.0
    qty: float = 0.0
    time: float = 0
    isBuyerMaker: bool = False

    @field_validator("price", "qty", "time", mode="before")
    @classmethod
    def _v_num(cls, v: Any) -> float:
        return safe_float(v, 0.0)


class OrderBookPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")

    bids: Optional[List[List[float]]] = Field(default_factory=list)
    asks: Optional[List[List[float]]] = Field(default_factory=list)


class MarketEvaluationPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")

    symbol: str = "BTCUSDT"
    timeframe: Optional[str] = "15m"
    candles_primary: Optional[List[CandleBar]] = Field(default_factory=list)
    candles_1h: Optional[List[CandleBar]] = Field(default_factory=list)
    candles_4h: Optional[List[CandleBar]] = Field(default_factory=list)
    btc_candles_primary: Optional[List[CandleBar]] = Field(default_factory=list)
    btc_candles_1h: Optional[List[CandleBar]] = Field(default_factory=list)
    agg_trades: Optional[List[AggTradeItem]] = Field(default_factory=list)
    orderbook: Optional[OrderBookPayload] = None
    open_interest_history: Optional[List[Optional[float]]] = Field(default_factory=list)
    funding_rates_pct: Optional[List[Optional[float]]] = Field(default_factory=list)
    spot_price: Optional[float] = None
    perp_price: Optional[float] = None
    historical_win_rates: Optional[Dict[str, float]] = Field(default_factory=dict)
    veto_modes: Optional[Dict[str, str]] = Field(default_factory=dict)
    weight_multipliers: Optional[Dict[str, float]] = Field(default_factory=dict)

    @field_validator("spot_price", "perp_price", mode="before")
    @classmethod
    def _v_opt_prices(cls, v: Any) -> Optional[float]:
        return safe_opt_float(v)


class PostMortemPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")

    symbol: str = "BTCUSDT"
    direction: str = "LONG"
    entry_price: Optional[float] = 0.0
    stop_loss_price: Optional[float] = 0.0
    tp1_price: Optional[float] = None
    exit_price: Optional[float] = None
    outcome: Optional[str] = "SL"
    entry_timestamp: Optional[float] = 0
    hit_timestamp: Optional[float] = 0
    timeframe: Optional[str] = "15m"
    candles_primary: Optional[List[CandleBar]] = Field(default_factory=list)
    candles_1h: Optional[List[CandleBar]] = Field(default_factory=list)
    candles_4h: Optional[List[CandleBar]] = Field(default_factory=list)
    btc_candles_primary: Optional[List[CandleBar]] = Field(default_factory=list)
    agg_trades: Optional[List[AggTradeItem]] = Field(default_factory=list)
    orderbook: Optional[OrderBookPayload] = None
    open_interest_history: Optional[List[Optional[float]]] = Field(default_factory=list)
    funding_rates_pct: Optional[List[Optional[float]]] = Field(default_factory=list)
    spot_price: Optional[float] = None
    perp_price: Optional[float] = None
    historical_win_rates: Optional[Dict[str, float]] = Field(default_factory=dict)
    veto_modes: Optional[Dict[str, str]] = Field(default_factory=dict)
    weight_multipliers: Optional[Dict[str, float]] = Field(default_factory=dict)

    @field_validator("entry_price", "stop_loss_price", "entry_timestamp", "hit_timestamp", mode="before")
    @classmethod
    def _v_pm_num(cls, v: Any) -> float:
        return safe_float(v, 0.0)

    @field_validator("tp1_price", "exit_price", "spot_price", "perp_price", mode="before")
    @classmethod
    def _v_pm_opt(cls, v: Any) -> Optional[float]:
        return safe_opt_float(v)


# ---------------------------------------------------------------------------
# Numeric & Statistical Helpers (Zero Mocks, Zero NaN/Inf)
# ---------------------------------------------------------------------------

def clip_unit(val: float) -> float:
    f = safe_float(val, 0.0)
    return float(np.clip(f, -1.0, 1.0))


def zscore_last(series: np.ndarray, lookback: int = 50, invert: bool = False) -> Tuple[float, float]:
    if len(series) == 0:
        return 0.0, 0.0
    win = np.asarray(series[-min(lookback, len(series)):], dtype=float)
    win = win[np.isfinite(win)]
    if len(win) == 0:
        return 0.0, 0.0
    last_v = float(win[-1])
    mu = float(np.mean(win))
    sd = float(np.std(win, ddof=0))
    raw_z = (last_v - mu) / sd if sd > 1e-12 else 0.0
    scaled = clip_unit((-raw_z if invert else raw_z) / 2.0)
    return safe_float(raw_z, 0.0), scaled


def make_indicator(
    ind_id: str,
    name: str,
    cluster: str,
    signal: SignalDirection,
    score: Optional[float],
    raw_value: Optional[float],
    confidence_pct: Optional[float],
    note: str,
    hist_wr: float = 0.55,
    regime_fit: float = 0.5,
    extra: Optional[Dict[str, Any]] = None,
    status_override: Optional[str] = None,
) -> Dict[str, Any]:
    wr_c = float(np.clip(safe_float(hist_wr, 0.55), 0.0, 1.0))
    rf_c = float(np.clip(safe_float(regime_fit, 0.5), 0.0, 1.0))
    dynamic_weight = round(0.6 * wr_c + 0.4 * rf_c, 4)
    sc_clean = safe_opt_float(score)
    rv_clean = safe_opt_float(raw_value)
    cf_clean = safe_opt_float(confidence_pct)
    status = status_override or ("DATA_UNAVAILABLE" if signal == "DATA_UNAVAILABLE" else "ACTIVE")
    out: Dict[str, Any] = {
        "id": ind_id,
        "name": name,
        "cluster": cluster,
        "signal": signal,
        "status": status,
        "score": round(float(np.clip(sc_clean, -1.0, 1.0)), 4) if sc_clean is not None else None,
        "rawValue": round(rv_clean, 6) if rv_clean is not None else None,
        "confidencePct": round(float(np.clip(cf_clean, 0.0, 100.0)), 2) if cf_clean is not None else None,
        "dynamicWeight": dynamic_weight,
        "note": str(note),
    }
    if extra:
        out["meta"] = sanitize_json_value(extra)
    return out


def safe_run_indicator(
    ind_id: str,
    name: str,
    cluster: str,
    min_bars: int,
    df_len: int,
    get_wr: Callable[[str], float],
    regime_fit: float,
    fn: Callable[[], Dict[str, Any]],
) -> Dict[str, Any]:
    if df_len < min_bars:
        return make_indicator(
            ind_id,
            name,
            cluster,
            "DATA_UNAVAILABLE",
            None,
            None,
            None,
            f"INSUFFICIENT_DATA: {df_len}/{min_bars} bars",
            get_wr(ind_id),
            regime_fit,
            status_override="INSUFFICIENT_DATA",
        )
    try:
        res = fn()
        return sanitize_json_value(res)
    except Exception as exc:
        return make_indicator(
            ind_id,
            name,
            cluster,
            "DATA_UNAVAILABLE",
            None,
            None,
            None,
            f"INSUFFICIENT_DATA: {type(exc).__name__}: {str(exc)[:110]}",
            get_wr(ind_id),
            regime_fit,
            status_override="INSUFFICIENT_DATA",
        )


def ema_series(arr: np.ndarray, period: int) -> np.ndarray:
    a = clean_array(arr)
    if len(a) == 0:
        return a
    return clean_array(pd.Series(a).ewm(span=max(2, int(period)), adjust=False).mean().to_numpy(dtype=float))


def sma_series(arr: np.ndarray, period: int) -> np.ndarray:
    a = clean_array(arr)
    if len(a) == 0:
        return a
    return clean_array(pd.Series(a).rolling(window=max(1, int(period)), min_periods=1).mean().to_numpy(dtype=float))


def wma_series(arr: np.ndarray, period: int) -> np.ndarray:
    a = clean_array(arr)
    if len(a) == 0:
        return a
    p = max(1, int(period))
    weights = np.arange(1, p + 1, dtype=float)

    def _calc(x: np.ndarray) -> float:
        w = weights[-len(x):]
        s = float(w.sum())
        return float(np.dot(x, w) / s) if s > 0 else float(x[-1])

    return clean_array(pd.Series(a).rolling(window=p, min_periods=1).apply(_calc, raw=True).to_numpy(dtype=float))


def true_range(df: pd.DataFrame) -> np.ndarray:
    h = clean_array(df["high"].to_numpy(dtype=float))
    l = clean_array(df["low"].to_numpy(dtype=float))
    c = clean_array(df["close"].to_numpy(dtype=float))
    if len(c) == 0:
        return np.zeros(0, dtype=float)
    pc = np.roll(c, 1)
    pc[0] = c[0]
    return clean_array(np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc))))


def wilder_atr(df: pd.DataFrame, period: int = 14) -> np.ndarray:
    tr = true_range(df)
    if len(tr) == 0:
        return tr
    return clean_array(pd.Series(tr).ewm(alpha=1.0 / max(1, period), adjust=False).mean().to_numpy(dtype=float))


def wilder_rsi(closes: np.ndarray, period: int = 14) -> np.ndarray:
    c = clean_array(closes)
    if len(c) == 0:
        return c
    delta = np.diff(c, prepend=c[0])
    gain = np.where(delta > 0, delta, 0.0)
    loss = np.where(delta < 0, -delta, 0.0)
    avg_g = clean_array(pd.Series(gain).ewm(alpha=1.0 / max(1, period), adjust=False).mean().to_numpy(dtype=float))
    avg_l = clean_array(pd.Series(loss).ewm(alpha=1.0 / max(1, period), adjust=False).mean().to_numpy(dtype=float))
    rs = np.where(avg_l > 1e-12, avg_g / np.maximum(avg_l, 1e-12), 100.0)
    out = np.where(avg_l <= 1e-12, np.where(avg_g > 0, 100.0, 50.0), 100.0 - 100.0 / (1.0 + rs))
    return clean_array(out, fill=50.0)


def sanitize_candles_df(candles: List[CandleBar]) -> Optional[pd.DataFrame]:
    if not candles:
        return None
    rows = []
    for c in candles:
        close_v = safe_float(c.close, 0.0)
        if close_v <= 0:
            continue
        open_v = safe_float(c.open, close_v) or close_v
        high_v = safe_float(c.high, close_v)
        low_v = safe_float(c.low, close_v)
        if high_v < low_v:
            high_v, low_v = max(high_v, low_v, close_v), min(high_v, low_v, close_v)
        rows.append({
            "openTime": int(safe_float(c.openTime, 0.0)),
            "open": open_v,
            "high": max(high_v, open_v, close_v),
            "low": min(low_v, open_v, close_v),
            "close": close_v,
            "volume": max(0.0, safe_float(c.volume, 0.0)),
            "takerBuyBaseVol": safe_opt_float(c.takerBuyBaseVol),
        })
    if not rows:
        return None
    df = pd.DataFrame(rows).sort_values("openTime").reset_index(drop=True)
    return df


# ---------------------------------------------------------------------------
# Cluster 1: Trend & Moving Averages (12 Indicators)
# ---------------------------------------------------------------------------

def compute_trend_12(df: pd.DataFrame, get_wr: Any, regime_fit: float) -> List[Dict[str, Any]]:
    closes = clean_array(df["close"].to_numpy(dtype=float))
    highs = clean_array(df["high"].to_numpy(dtype=float))
    lows = clean_array(df["low"].to_numpy(dtype=float))
    n = len(closes)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)
    hl2 = (highs + lows) / 2.0

    results: List[Dict[str, Any]] = []

    def _ema_ribbon() -> Dict[str, Any]:
        fib_periods = [8, 13, 21, 34, 55, 89, 200]
        ribbon_vals = [float(ema_series(closes, min(p, n))[-1]) for p in fib_periods]
        ordered_pairs = sum(1 for i in range(len(ribbon_vals) - 1) if ribbon_vals[i] > ribbon_vals[i + 1])
        bear_pairs = sum(1 for i in range(len(ribbon_vals) - 1) if ribbon_vals[i] < ribbon_vals[i + 1])
        ribbon_score = (ordered_pairs - bear_pairs) / (len(ribbon_vals) - 1)
        sig_rib: SignalDirection = "BULLISH" if ribbon_score > 0.25 else "BEARISH" if ribbon_score < -0.25 else "NEUTRAL"
        return make_indicator("tr_ema_ribbon", "EMA Ribbon (8/13/21/34/55/89/200)", "Trend & Moving Averages", sig_rib, clip_unit(ribbon_score), ordered_pairs - bear_pairs, abs(ribbon_score) * 100.0, f"Bull pairs {ordered_pairs}/6, Bear pairs {bear_pairs}/6", get_wr("tr_ema_ribbon"), regime_fit)

    def _sma_stack() -> Dict[str, Any]:
        sma20 = sma_series(closes, min(20, n))
        sma50 = sma_series(closes, min(50, n))
        sma200 = sma_series(closes, min(200, n))
        sma_spread = ((closes - sma50) + (sma20 - sma200)) / np.maximum(atr14, 1e-9)
        _, z_sma = zscore_last(sma_spread)
        sig_sma: SignalDirection = "BULLISH" if z_sma > 0.15 else "BEARISH" if z_sma < -0.15 else "NEUTRAL"
        return make_indicator("tr_sma_stack", "SMA (20/50/200)", "Trend & Moving Averages", sig_sma, z_sma, float(sma20[-1] - sma50[-1]), abs(z_sma) * 100.0, f"Close {last_c:.4f} vs SMA50 {sma50[-1]:.4f} & SMA200 {sma200[-1]:.4f}", get_wr("tr_sma_stack"), regime_fit)

    def _hull_ma() -> Dict[str, Any]:
        n_hma = min(14, max(4, n))
        hma = wma_series(2.0 * wma_series(closes, max(2, n_hma // 2)) - wma_series(closes, n_hma), max(2, int(round(math.sqrt(n_hma)))))
        hma_slope = np.diff(hma, prepend=hma[0]) / np.maximum(atr14, 1e-9)
        _, z_hma = zscore_last(hma_slope)
        sig_hma: SignalDirection = "BULLISH" if last_c > hma[-1] and hma_slope[-1] > 0 else "BEARISH" if last_c < hma[-1] and hma_slope[-1] < 0 else "NEUTRAL"
        return make_indicator("tr_hull_ma", "Hull MA (14)", "Trend & Moving Averages", sig_hma, z_hma, float(hma[-1]), abs(z_hma) * 100.0, f"HMA(14)={hma[-1]:.4f}, normSlope={hma_slope[-1]:+.3f}", get_wr("tr_hull_ma"), regime_fit)

    def _supertrend() -> Dict[str, Any]:
        atr10 = wilder_atr(df, 10)
        bu = hl2 + 3.0 * atr10
        bl = hl2 - 3.0 * atr10
        st_line = np.zeros(n)
        st_bull = np.ones(n, dtype=bool)
        fu, fl = bu.copy(), bl.copy()
        for i in range(n):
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
        return make_indicator("tr_supertrend", "Supertrend (ATR 10, 3)", "Trend & Moving Averages", "BULLISH" if st_bull[-1] else "BEARISH", st_score, float(st_line[-1]), abs(st_score) * 100.0, f"{'Uptrend' if st_bull[-1] else 'Downtrend'} stop={st_line[-1]:.4f}", get_wr("tr_supertrend"), regime_fit)

    def _ichimoku() -> Dict[str, Any]:
        s_hi = pd.Series(highs)
        s_lo = pd.Series(lows)
        tenkan = clean_array(((s_hi.rolling(9, min_periods=1).max() + s_lo.rolling(9, min_periods=1).min()) / 2.0).to_numpy(dtype=float))
        kijun = clean_array(((s_hi.rolling(26, min_periods=1).max() + s_lo.rolling(26, min_periods=1).min()) / 2.0).to_numpy(dtype=float))
        senkou_a = (tenkan + kijun) / 2.0
        senkou_b = clean_array(((s_hi.rolling(52, min_periods=1).max() + s_lo.rolling(52, min_periods=1).min()) / 2.0).to_numpy(dtype=float))
        cloud_top = max(senkou_a[-1], senkou_b[-1])
        cloud_bot = min(senkou_a[-1], senkou_b[-1])
        chikou_bull = n > 26 and last_c > closes[-27]
        chikou_bear = n > 26 and last_c < closes[-27]
        ichi_pts = (
            (0.45 if last_c > cloud_top else -0.45 if last_c < cloud_bot else 0.0)
            + (0.30 if tenkan[-1] > kijun[-1] else -0.30 if tenkan[-1] < kijun[-1] else 0.0)
            + (0.25 if chikou_bull else -0.25 if chikou_bear else 0.0)
        )
        sig_ichi: SignalDirection = "BULLISH" if ichi_pts >= 0.4 else "BEARISH" if ichi_pts <= -0.4 else "NEUTRAL"
        return make_indicator("tr_ichimoku", "Ichimoku Cloud (9/26/52)", "Trend & Moving Averages", sig_ichi, clip_unit(ichi_pts), float(last_c - cloud_top if last_c > cloud_top else last_c - cloud_bot), abs(ichi_pts) * 100.0, f"Cloud [{cloud_bot:.4f}-{cloud_top:.4f}], TK={'Bull' if tenkan[-1]>=kijun[-1] else 'Bear'}, Chikou={'Bull' if chikou_bull else 'Bear'}", get_wr("tr_ichimoku"), regime_fit)

    def _psar() -> Dict[str, Any]:
        psar = np.zeros(n)
        bull_sar = True
        af = 0.02
        ep = highs[0]
        psar[0] = lows[0]
        for i in range(1, n):
            prev_sar = psar[i - 1]
            if bull_sar:
                cand = prev_sar + af * (ep - prev_sar)
                cand = min(cand, lows[i - 1], lows[max(0, i - 2)])
                if lows[i] < cand:
                    bull_sar = False
                    psar[i] = ep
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
                    ep = highs[i]
                    af = 0.02
                else:
                    psar[i] = cand
                    if lows[i] < ep:
                        ep = lows[i]
                        af = min(0.20, af + 0.02)
        psar_score = clip_unit((1.0 if bull_sar else -1.0) * min(1.0, 0.5 + abs(last_c - psar[-1]) / (2.0 * last_atr)))
        return make_indicator("tr_psar", "Parabolic SAR (0.02/0.2)", "Trend & Moving Averages", "BULLISH" if bull_sar else "BEARISH", psar_score, float(psar[-1]), abs(psar_score) * 100.0, f"PSAR={psar[-1]:.4f} ({'Below price' if bull_sar else 'Above price'})", get_wr("tr_psar"), regime_fit)

    def _adx() -> Dict[str, Any]:
        up_move = np.diff(highs, prepend=highs[0])
        dn_move = np.diff(-lows, prepend=-lows[0])
        plus_dm = np.where((up_move > dn_move) & (up_move > 0), up_move, 0.0)
        minus_dm = np.where((dn_move > up_move) & (dn_move > 0), dn_move, 0.0)
        tr_s = clean_array(pd.Series(true_range(df)).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float), fill=1e-9)
        plus_di = 100.0 * clean_array(pd.Series(plus_dm).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float)) / np.maximum(tr_s, 1e-9)
        minus_di = 100.0 * clean_array(pd.Series(minus_dm).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float)) / np.maximum(tr_s, 1e-9)
        dx = 100.0 * np.abs(plus_di - minus_di) / np.maximum(plus_di + minus_di, 1e-9)
        adx_arr = clean_array(pd.Series(dx).ewm(alpha=1.0 / 14.0, adjust=False).mean().to_numpy(dtype=float))
        adx_val = float(adx_arr[-1])
        di_diff = float(plus_di[-1] - minus_di[-1])
        adx_score = clip_unit(np.sign(di_diff) * min(1.0, (adx_val / 45.0) * (abs(di_diff) / max(plus_di[-1] + minus_di[-1], 1e-9) * 2.0)))
        sig_adx: SignalDirection = "BULLISH" if adx_val >= 20 and di_diff > 2 else "BEARISH" if adx_val >= 20 and di_diff < -2 else "NEUTRAL"
        return make_indicator("tr_adx", "ADX (14) +DI/-DI", "Trend & Moving Averages", sig_adx, adx_score, adx_val, abs(adx_score) * 100.0, f"ADX={adx_val:.1f}, +DI={plus_di[-1]:.1f}, -DI={minus_di[-1]:.1f}", get_wr("tr_adx"), regime_fit)

    def _aroon() -> Dict[str, Any]:
        p_ar = min(25, n)
        win_h = highs[-p_ar:]
        win_l = lows[-p_ar:]
        aroon_up = ((p_ar - 1 - (len(win_h) - 1 - int(np.argmax(win_h)))) / max(p_ar, 1)) * 100.0
        aroon_dn = ((p_ar - 1 - (len(win_l) - 1 - int(np.argmin(win_l)))) / max(p_ar, 1)) * 100.0
        aroon_osc = (aroon_up - aroon_dn) / 100.0
        sig_ar: SignalDirection = "BULLISH" if aroon_osc > 0.30 else "BEARISH" if aroon_osc < -0.30 else "NEUTRAL"
        return make_indicator("tr_aroon", "Aroon (25) Oscillator", "Trend & Moving Averages", sig_ar, clip_unit(aroon_osc), aroon_up - aroon_dn, abs(aroon_osc) * 100.0, f"AroonUp={aroon_up:.0f}%, AroonDown={aroon_dn:.0f}%", get_wr("tr_aroon"), regime_fit)

    def _vortex() -> Dict[str, Any]:
        prev_h = np.roll(highs, 1); prev_h[0] = highs[0]
        prev_l = np.roll(lows, 1); prev_l[0] = lows[0]
        vm_p = np.abs(highs - prev_l)
        vm_m = np.abs(lows - prev_h)
        tr14 = clean_array(pd.Series(true_range(df)).rolling(14, min_periods=1).sum().to_numpy(dtype=float), fill=1e-9)
        vip = clean_array(pd.Series(vm_p).rolling(14, min_periods=1).sum().to_numpy(dtype=float)) / np.maximum(tr14, 1e-9)
        vim = clean_array(pd.Series(vm_m).rolling(14, min_periods=1).sum().to_numpy(dtype=float)) / np.maximum(tr14, 1e-9)
        vi_diff = vip - vim
        _, z_vi = zscore_last(vi_diff)
        sig_vi: SignalDirection = "BULLISH" if vip[-1] > vim[-1] and vi_diff[-1] > 0.05 else "BEARISH" if vim[-1] > vip[-1] and vi_diff[-1] < -0.05 else "NEUTRAL"
        return make_indicator("tr_vortex", "Vortex Indicator (14)", "Trend & Moving Averages", sig_vi, z_vi, float(vip[-1] - vim[-1]), abs(z_vi) * 100.0, f"VI+={vip[-1]:.3f}, VI-={vim[-1]:.3f}", get_wr("tr_vortex"), regime_fit)

    def _linreg_slope() -> Dict[str, Any]:
        slopes = np.zeros(n)
        w = min(14, n)
        x_idx = np.arange(w, dtype=float)
        for i in range(w - 1, n):
            sl, _ = safe_linregress_slope_intercept(x_idx, closes[i - w + 1:i + 1])
            slopes[i] = sl / max(float(atr14[i]), 1e-9)
        _, z_lr = zscore_last(slopes)
        sig_lr: SignalDirection = "BULLISH" if slopes[-1] > 0.08 else "BEARISH" if slopes[-1] < -0.08 else "NEUTRAL"
        return make_indicator("tr_linreg_slope", "Linear Regression Slope (14)", "Trend & Moving Averages", sig_lr, z_lr, float(slopes[-1]), abs(z_lr) * 100.0, f"OLS slope/ATR={slopes[-1]:+.3f}", get_wr("tr_linreg_slope"), regime_fit)

    def _alligator() -> Dict[str, Any]:
        jaw = clean_array(pd.Series(hl2).ewm(alpha=1.0 / 13.0, adjust=False).mean().to_numpy(dtype=float))
        teeth = clean_array(pd.Series(hl2).ewm(alpha=1.0 / 8.0, adjust=False).mean().to_numpy(dtype=float))
        lips = clean_array(pd.Series(hl2).ewm(alpha=1.0 / 5.0, adjust=False).mean().to_numpy(dtype=float))
        gator_bull = lips[-1] > teeth[-1] > jaw[-1] and last_c > lips[-1]
        gator_bear = lips[-1] < teeth[-1] < jaw[-1] and last_c < lips[-1]
        gator_score = clip_unit(((lips[-1] - teeth[-1]) + (teeth[-1] - jaw[-1])) / last_atr)
        sig_gator: SignalDirection = "BULLISH" if gator_bull else "BEARISH" if gator_bear else "NEUTRAL"
        return make_indicator("tr_alligator", "Williams Alligator (13/8/5)", "Trend & Moving Averages", sig_gator, gator_score, float(lips[-1] - jaw[-1]), abs(gator_score) * 100.0, f"Lips={lips[-1]:.4f}, Teeth={teeth[-1]:.4f}, Jaw={jaw[-1]:.4f}", get_wr("tr_alligator"), regime_fit)

    def _chandelier() -> Dict[str, Any]:
        atr22 = wilder_atr(df, 22)
        hh22 = clean_array(pd.Series(highs).rolling(22, min_periods=1).max().to_numpy(dtype=float))
        ll22 = clean_array(pd.Series(lows).rolling(22, min_periods=1).min().to_numpy(dtype=float))
        ce_long = hh22 - 3.0 * atr22
        ce_short = ll22 + 3.0 * atr22
        ce_bull = bool(closes[-1] >= ce_long[-1])
        ce_sig: SignalDirection = "BULLISH" if ce_bull else "BEARISH"
        ce_dist = (closes[-1] - ce_long[-1]) / max(float(atr22[-1]), 1e-9)
        ce_score = clip_unit((1.0 if ce_bull else -1.0) * min(1.0, 0.55 + abs(ce_dist) * 0.35))
        return make_indicator("tr_chandelier_exit", "Chandelier Exit (ATR 22, 3.0)", "Trend & Moving Averages", ce_sig, ce_score, float(ce_long[-1] if ce_bull else ce_short[-1]), abs(ce_score) * 100.0, f"LongStop={ce_long[-1]:.4f}, ShortStop={ce_short[-1]:.4f} ({'Above Stop' if ce_bull else 'BREACHED -> BEARISH'})", get_wr("tr_chandelier_exit"), regime_fit)

    specs = [
        ("tr_ema_ribbon", "EMA Ribbon (8/13/21/34/55/89/200)", 10, _ema_ribbon),
        ("tr_sma_stack", "SMA (20/50/200)", 10, _sma_stack),
        ("tr_hull_ma", "Hull MA (14)", 10, _hull_ma),
        ("tr_supertrend", "Supertrend (ATR 10, 3)", 12, _supertrend),
        ("tr_ichimoku", "Ichimoku Cloud (9/26/52)", 15, _ichimoku),
        ("tr_psar", "Parabolic SAR (0.02/0.2)", 10, _psar),
        ("tr_adx", "ADX (14) +DI/-DI", 15, _adx),
        ("tr_aroon", "Aroon (25) Oscillator", 15, _aroon),
        ("tr_vortex", "Vortex Indicator (14)", 15, _vortex),
        ("tr_linreg_slope", "Linear Regression Slope (14)", 14, _linreg_slope),
        ("tr_alligator", "Williams Alligator (13/8/5)", 14, _alligator),
        ("tr_chandelier_exit", "Chandelier Exit (ATR 22, 3.0)", 15, _chandelier),
    ]
    for ind_id, name, min_b, fn in specs:
        results.append(safe_run_indicator(ind_id, name, "Trend & Moving Averages", min_b, n, get_wr, regime_fit, fn))
    return results


# ---------------------------------------------------------------------------
# Cluster 2: Oscillators & Volatility (14 Indicators)
# ---------------------------------------------------------------------------

def compute_oscillators_vol_14(df: pd.DataFrame, get_wr: Any, regime_fit: float) -> List[Dict[str, Any]]:
    closes = clean_array(df["close"].to_numpy(dtype=float))
    highs = clean_array(df["high"].to_numpy(dtype=float))
    lows = clean_array(df["low"].to_numpy(dtype=float))
    vols = clean_array(df["volume"].to_numpy(dtype=float))
    n = len(closes)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    rsi14 = wilder_rsi(closes, 14)
    tp = (highs + lows + closes) / 3.0
    sma20 = sma_series(closes, 20)
    std20 = clean_array(pd.Series(closes).rolling(20, min_periods=1).std(ddof=0).to_numpy(dtype=float))
    atr20 = wilder_atr(df, 20)
    hh20 = clean_array(pd.Series(highs).rolling(20, min_periods=1).max().to_numpy(dtype=float))
    ll20 = clean_array(pd.Series(lows).rolling(20, min_periods=1).min().to_numpy(dtype=float))

    results: List[Dict[str, Any]] = []

    def _rsi() -> Dict[str, Any]:
        r_val = float(rsi14[-1])
        rsi_score = clip_unit((r_val - 50.0) / 30.0)
        sig_rsi: SignalDirection = "BULLISH" if r_val >= 54 else "BEARISH" if r_val <= 46 else "NEUTRAL"
        return make_indicator("osc_rsi_14", "RSI (14)", "Oscillators & Volatility", sig_rsi, rsi_score, r_val, abs(rsi_score) * 100.0, f"Wilder RSI(14)={r_val:.2f}", get_wr("osc_rsi_14"), regime_fit)

    def _stoch_rsi() -> Dict[str, Any]:
        s_rsi = pd.Series(rsi14)
        min_r = s_rsi.rolling(14, min_periods=1).min()
        max_r = s_rsi.rolling(14, min_periods=1).max()
        stoch_raw = clean_array(((s_rsi - min_r) / np.maximum(max_r - min_r, 1e-9)) * 100.0, fill=50.0)
        k_line = clean_array(pd.Series(stoch_raw).rolling(3, min_periods=1).mean().to_numpy(dtype=float), fill=50.0)
        d_line = clean_array(pd.Series(k_line).rolling(3, min_periods=1).mean().to_numpy(dtype=float), fill=50.0)
        srsi_score = clip_unit((k_line[-1] - 50.0) / 40.0)
        sig_srsi: SignalDirection = "BULLISH" if k_line[-1] > d_line[-1] and k_line[-1] > 45 else "BEARISH" if k_line[-1] < d_line[-1] and k_line[-1] < 55 else "NEUTRAL"
        return make_indicator("osc_stoch_rsi", "Stochastic RSI (14,3,3)", "Oscillators & Volatility", sig_srsi, srsi_score, float(k_line[-1]), abs(srsi_score) * 100.0, f"%K={k_line[-1]:.1f}, %D={d_line[-1]:.1f}", get_wr("osc_stoch_rsi"), regime_fit)

    def _mfi() -> Dict[str, Any]:
        rmf = tp * vols
        tp_prev = np.roll(tp, 1); tp_prev[0] = tp[0]
        pos_mf = clean_array(pd.Series(np.where(tp > tp_prev, rmf, 0.0)).rolling(14, min_periods=1).sum().to_numpy(dtype=float))
        neg_mf = clean_array(pd.Series(np.where(tp < tp_prev, rmf, 0.0)).rolling(14, min_periods=1).sum().to_numpy(dtype=float))
        mfi = 100.0 - 100.0 / (1.0 + pos_mf / np.maximum(neg_mf, 1e-9))
        mfi_score = clip_unit((mfi[-1] - 50.0) / 30.0)
        sig_mfi: SignalDirection = "BULLISH" if mfi[-1] >= 55 else "BEARISH" if mfi[-1] <= 45 else "NEUTRAL"
        return make_indicator("osc_mfi_14", "Money Flow Index (MFI 14)", "Oscillators & Volatility", sig_mfi, mfi_score, float(mfi[-1]), abs(mfi_score) * 100.0, f"MFI(14)={mfi[-1]:.1f}", get_wr("osc_mfi_14"), regime_fit)

    def _cci() -> Dict[str, Any]:
        tp_sma20 = sma_series(tp, 20)
        mad20 = clean_array(pd.Series(tp).rolling(20, min_periods=1).apply(lambda x: float(np.mean(np.abs(x - np.mean(x)))), raw=True).to_numpy(dtype=float))
        cci = (tp - tp_sma20) / np.maximum(0.015 * mad20, 1e-9)
        cci_score = clip_unit(cci[-1] / 150.0)
        sig_cci: SignalDirection = "BULLISH" if cci[-1] > 50 else "BEARISH" if cci[-1] < -50 else "NEUTRAL"
        return make_indicator("osc_cci_20", "CCI (20)", "Oscillators & Volatility", sig_cci, cci_score, float(cci[-1]), abs(cci_score) * 100.0, f"CCI(20)={cci[-1]:+.1f}", get_wr("osc_cci_20"), regime_fit)

    def _willr() -> Dict[str, Any]:
        hh14 = clean_array(pd.Series(highs).rolling(14, min_periods=1).max().to_numpy(dtype=float))
        ll14 = clean_array(pd.Series(lows).rolling(14, min_periods=1).min().to_numpy(dtype=float))
        willr = -100.0 * (hh14 - closes) / np.maximum(hh14 - ll14, 1e-9)
        wr_score = clip_unit((willr[-1] + 50.0) / 40.0)
        sig_wr: SignalDirection = "BULLISH" if willr[-1] > -40 else "BEARISH" if willr[-1] < -60 else "NEUTRAL"
        return make_indicator("osc_williams_r", "Williams %R (14)", "Oscillators & Volatility", sig_wr, wr_score, float(willr[-1]), abs(wr_score) * 100.0, f"Williams %R={willr[-1]:.1f}", get_wr("osc_williams_r"), regime_fit)

    def _roc() -> Dict[str, Any]:
        shift_p = min(12, max(1, n - 1))
        prev12 = np.roll(closes, shift_p); prev12[:shift_p] = closes[0]
        roc = ((closes - prev12) / np.maximum(prev12, 1e-9)) * 100.0
        _, z_roc = zscore_last(roc)
        sig_roc: SignalDirection = "BULLISH" if roc[-1] > 0.25 else "BEARISH" if roc[-1] < -0.25 else "NEUTRAL"
        return make_indicator("osc_roc_12", "Rate of Change (ROC 12)", "Oscillators & Volatility", sig_roc, z_roc, float(roc[-1]), abs(z_roc) * 100.0, f"ROC(12)={roc[-1]:+.2f}%", get_wr("osc_roc_12"), regime_fit)

    def _uo() -> Dict[str, Any]:
        pc = np.roll(closes, 1); pc[0] = closes[0]
        bp = closes - np.minimum(lows, pc)
        tr_u = np.maximum(highs, pc) - np.minimum(lows, pc)
        a7 = pd.Series(bp).rolling(7, min_periods=1).sum() / np.maximum(pd.Series(tr_u).rolling(7, min_periods=1).sum(), 1e-9)
        a14 = pd.Series(bp).rolling(14, min_periods=1).sum() / np.maximum(pd.Series(tr_u).rolling(14, min_periods=1).sum(), 1e-9)
        a28 = pd.Series(bp).rolling(28, min_periods=1).sum() / np.maximum(pd.Series(tr_u).rolling(28, min_periods=1).sum(), 1e-9)
        uo = safe_float(100.0 * (4.0 * safe_float(a7.iloc[-1], 0.5) + 2.0 * safe_float(a14.iloc[-1], 0.5) + safe_float(a28.iloc[-1], 0.5)) / 7.0, 50.0)
        uo_score = clip_unit((uo - 50.0) / 25.0)
        sig_uo: SignalDirection = "BULLISH" if uo > 55 else "BEARISH" if uo < 45 else "NEUTRAL"
        return make_indicator("osc_ultimate", "Ultimate Oscillator (7/14/28)", "Oscillators & Volatility", sig_uo, uo_score, uo, abs(uo_score) * 100.0, f"UO={uo:.1f}", get_wr("osc_ultimate"), regime_fit)

    def _macd() -> Dict[str, Any]:
        macd_line = ema_series(closes, 12) - ema_series(closes, 26)
        macd_sig = ema_series(macd_line, 9)
        macd_hist = macd_line - macd_sig
        _, z_macd = zscore_last(macd_hist)
        sig_macd: SignalDirection = "BULLISH" if macd_hist[-1] > 0 and macd_line[-1] > macd_sig[-1] else "BEARISH" if macd_hist[-1] < 0 and macd_line[-1] < macd_sig[-1] else "NEUTRAL"
        prev_h = macd_hist[-2] if n >= 2 else macd_hist[-1]
        return make_indicator("osc_macd", "MACD (12, 26, 9)", "Oscillators & Volatility", sig_macd, z_macd, float(macd_hist[-1]), abs(z_macd) * 100.0, f"Hist={macd_hist[-1]:+.5f} ({'Expanding' if abs(macd_hist[-1])>abs(prev_h) else 'Fading'})", get_wr("osc_macd"), regime_fit)

    def _ttm() -> Dict[str, Any]:
        squeeze_on = bool(2.0 * std20[-1] < 1.5 * atr20[-1])
        delta_sq = closes - ((hh20 + ll20) / 2.0 + sma20) / 2.0
        ttm_mom = np.zeros(n)
        w = min(20, n)
        x20 = np.arange(w, dtype=float)
        for i in range(w - 1, n):
            sl, ic = safe_linregress_slope_intercept(x20, delta_sq[i - w + 1:i + 1])
            ttm_mom[i] = ic + sl * float(w - 1)
        _, z_ttm = zscore_last(ttm_mom)
        sig_ttm: SignalDirection = "BULLISH" if ttm_mom[-1] > 0 else "BEARISH" if ttm_mom[-1] < 0 else "NEUTRAL"
        return make_indicator("osc_ttm_squeeze", "TTM Squeeze (BB vs KC)", "Oscillators & Volatility", sig_ttm, z_ttm, float(ttm_mom[-1]), abs(z_ttm) * 100.0, f"Squeeze={'ON' if squeeze_on else 'FIRED'}, Mom={ttm_mom[-1]:+.5f}", get_wr("osc_ttm_squeeze"), regime_fit)

    def _atr_pct() -> Dict[str, Any]:
        atr_pct = (atr14 / np.maximum(closes, 1e-9)) * 100.0
        z_atr_raw, z_atr = zscore_last(atr_pct)
        atr_dir = 1.0 if closes[-1] >= sma20[-1] else -1.0
        med_atr = float(np.median(atr_pct[-min(50, n):]))
        sig_a: SignalDirection = "BULLISH" if atr_pct[-1] > med_atr and atr_dir > 0 else "BEARISH" if atr_pct[-1] > med_atr and atr_dir < 0 else "NEUTRAL"
        return make_indicator("vol_atr_pct", "ATR% Volatility Ratio", "Oscillators & Volatility", sig_a, clip_unit(abs(z_atr) * atr_dir), float(atr_pct[-1]), min(100.0, abs(z_atr_raw) * 35.0), f"ATR(14)={atr_pct[-1]:.2f}% of price", get_wr("vol_atr_pct"), regime_fit)

    def _hist_vol() -> Dict[str, Any]:
        log_ret = np.diff(np.log(np.maximum(closes, 1e-9)), prepend=0.0)
        hv = clean_array(pd.Series(log_ret).rolling(20, min_periods=2).std(ddof=0).fillna(0.0).to_numpy(dtype=float)) * math.sqrt(365.0 * 96.0) * 100.0
        z_hv_raw, _ = zscore_last(hv)
        ref_idx = max(0, n - 5)
        hv_dir = 1.0 if closes[-1] >= closes[ref_idx] else -1.0
        hv_score = clip_unit(hv_dir * min(1.0, hv[-1] / 120.0))
        sig_hv: SignalDirection = "NEUTRAL" if hv[-1] < 25 else "BULLISH" if hv_dir > 0 else "BEARISH"
        return make_indicator("vol_hist_vol", "Historical Volatility (20)", "Oscillators & Volatility", sig_hv, hv_score, float(hv[-1]), min(100.0, hv[-1]), f"Annualized HV(20)={hv[-1]:.1f}%, Z={z_hv_raw:+.2f}", get_wr("vol_hist_vol"), regime_fit)

    def _donchian() -> Dict[str, Any]:
        don_pos = (closes - ll20) / np.maximum(hh20 - ll20, 1e-9)
        don_score = clip_unit((don_pos[-1] - 0.5) * 2.0)
        sig_don: SignalDirection = "BULLISH" if don_pos[-1] >= 0.72 else "BEARISH" if don_pos[-1] <= 0.28 else "NEUTRAL"
        return make_indicator("vol_donchian", "Donchian Channels (20)", "Oscillators & Volatility", sig_don, don_score, float(don_pos[-1] * 100.0), abs(don_score) * 100.0, f"Range Pos={don_pos[-1]*100:.1f}% [{ll20[-1]:.4f}-{hh20[-1]:.4f}]", get_wr("vol_donchian"), regime_fit)

    def _keltner() -> Dict[str, Any]:
        ema20 = ema_series(closes, 20)
        kc_u = ema20 + 1.5 * atr20
        kc_l = ema20 - 1.5 * atr20
        kc_pos = (closes[-1] - ema20[-1]) / max(1.5 * float(atr20[-1]), 1e-9)
        sig_kc: SignalDirection = "BULLISH" if closes[-1] > kc_u[-1] else "BEARISH" if closes[-1] < kc_l[-1] else "NEUTRAL"
        return make_indicator("vol_keltner", "Keltner Channels (20, 1.5)", "Oscillators & Volatility", sig_kc, clip_unit(kc_pos), float(kc_pos), min(100.0, abs(kc_pos) * 65.0), f"KC Band [{kc_l[-1]:.4f}-{kc_u[-1]:.4f}]", get_wr("vol_keltner"), regime_fit)

    def _mean_rev_z() -> Dict[str, Any]:
        vol_sma20 = sma_series(vols, 20)
        high_vol = bool(vols[-1] > 1.3 * max(float(vol_sma20[-1]), 1e-9))
        z_mr = safe_float((last_c - sma20[-1]) / max(float(std20[-1]), 1e-9), 0.0)
        overextended_bull = z_mr > 2.0 and high_vol
        overextended_bear = z_mr < -2.0 and high_vol
        if overextended_bull:
            mr_sig: SignalDirection = "BEARISH"
            mr_score = -0.85
            mr_note = f"OVEREXTENDED / ANTI-CHASE: Z={z_mr:+.2f}σ > +2.0 on high volume ({vols[-1]/max(float(vol_sma20[-1]),1e-9):.2f}x)"
        elif overextended_bear:
            mr_sig = "BULLISH"
            mr_score = 0.85
            mr_note = f"OVERSOLD EXHAUSTION: Z={z_mr:+.2f}σ < -2.0 on high volume ({vols[-1]/max(float(vol_sma20[-1]),1e-9):.2f}x)"
        else:
            mr_sig = "BULLISH" if z_mr > 0.35 else "BEARISH" if z_mr < -0.35 else "NEUTRAL"
            mr_score = clip_unit(z_mr / 2.0)
            mr_note = f"Mean-Reversion Z={z_mr:+.2f}σ"
        return make_indicator("vol_mean_rev_z", "Mean-Reversion Z-Score (20)", "Oscillators & Volatility", mr_sig, mr_score, z_mr, min(100.0, abs(z_mr) * 40.0), mr_note, get_wr("vol_mean_rev_z"), regime_fit, extra={"overextended": overextended_bull or overextended_bear})

    specs = [
        ("osc_rsi_14", "RSI (14)", 15, _rsi),
        ("osc_stoch_rsi", "Stochastic RSI (14,3,3)", 16, _stoch_rsi),
        ("osc_mfi_14", "Money Flow Index (MFI 14)", 15, _mfi),
        ("osc_cci_20", "CCI (20)", 15, _cci),
        ("osc_williams_r", "Williams %R (14)", 14, _willr),
        ("osc_roc_12", "Rate of Change (ROC 12)", 14, _roc),
        ("osc_ultimate", "Ultimate Oscillator (7/14/28)", 15, _uo),
        ("osc_macd", "MACD (12, 26, 9)", 15, _macd),
        ("osc_ttm_squeeze", "TTM Squeeze (BB vs KC)", 20, _ttm),
        ("vol_atr_pct", "ATR% Volatility Ratio", 15, _atr_pct),
        ("vol_hist_vol", "Historical Volatility (20)", 15, _hist_vol),
        ("vol_donchian", "Donchian Channels (20)", 15, _donchian),
        ("vol_keltner", "Keltner Channels (20, 1.5)", 15, _keltner),
        ("vol_mean_rev_z", "Mean-Reversion Z-Score (20)", 15, _mean_rev_z),
    ]
    for ind_id, name, min_b, fn in specs:
        results.append(safe_run_indicator(ind_id, name, "Oscillators & Volatility", min_b, n, get_wr, regime_fit, fn))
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
    closes = clean_array(df["close"].to_numpy(dtype=float))
    opens = clean_array(df["open"].to_numpy(dtype=float))
    highs = clean_array(df["high"].to_numpy(dtype=float))
    lows = clean_array(df["low"].to_numpy(dtype=float))
    vols = clean_array(df["volume"].to_numpy(dtype=float))
    n = len(closes)
    last_c = float(closes[-1])
    tp = (highs + lows + closes) / 3.0
    results: List[Dict[str, Any]] = []
    poc_price_out = last_c

    has_real_taker = (
        "takerBuyBaseVol" in df.columns
        and int(df["takerBuyBaseVol"].notna().sum()) >= max(10, int(n * 0.7))
        and float(df["takerBuyBaseVol"].fillna(0.0).sum()) > 0.0
    )
    taker_buy_arr = clean_array(df["takerBuyBaseVol"].fillna(0.0).to_numpy(dtype=float)) if has_real_taker else None

    def _vol_sma20() -> Dict[str, Any]:
        vol_sma20 = sma_series(vols, 20)
        rvol = vols / np.maximum(vol_sma20, 1e-9)
        rvol_score = clip_unit((rvol[-1] - 1.0) * (1.0 if closes[-1] >= opens[-1] else -1.0))
        sig_rvol: SignalDirection = "BULLISH" if rvol[-1] >= 1.25 and closes[-1] >= opens[-1] else "BEARISH" if rvol[-1] >= 1.25 and closes[-1] < opens[-1] else "NEUTRAL"
        return make_indicator("of_vol_sma20", "Volume vs 20-SMA", "Volume, VPVR & Orderflow", sig_rvol, rvol_score, float(rvol[-1]), min(100.0, abs(rvol_score) * 100.0), f"RVOL={rvol[-1]:.2f}x 20-SMA", get_wr("of_vol_sma20"), regime_fit)

    def _session_vwap() -> Dict[str, Any]:
        win_tp = tp[-min(96, n):]
        win_v = vols[-min(96, n):]
        cum_v = np.cumsum(win_v)
        vwap_arr = np.cumsum(win_tp * win_v) / np.maximum(cum_v, 1e-9)
        vwap_val = safe_float(vwap_arr[-1], last_c)
        var_vwap = safe_float(np.sum(win_v * (win_tp - vwap_val) ** 2) / max(float(np.sum(win_v)), 1e-9), 0.0)
        sd_vwap = max(math.sqrt(max(var_vwap, 0.0)), 1e-9)
        vwap_z = (last_c - vwap_val) / sd_vwap
        vwap_score = clip_unit(-vwap_z / 2.5 if abs(vwap_z) > 2.0 else vwap_z / 2.0)
        sig_vwap: SignalDirection = "BEARISH" if vwap_z > 2.0 else "BULLISH" if vwap_z < -2.0 else "BULLISH" if last_c > vwap_val else "BEARISH"
        return make_indicator("of_session_vwap", "Session VWAP & ±2σ Bands", "Volume, VPVR & Orderflow", sig_vwap, vwap_score, vwap_val, min(100.0, abs(vwap_z) * 40.0), f"VWAP={vwap_val:.4f}, SD={sd_vwap:.4f}, Z={vwap_z:+.2f}σ", get_wr("of_session_vwap"), regime_fit)

    def _obv() -> Dict[str, Any]:
        dir_sign = np.where(np.diff(closes, prepend=closes[0]) > 0, 1.0, np.where(np.diff(closes, prepend=closes[0]) < 0, -1.0, 0.0))
        obv = np.cumsum(dir_sign * vols)
        obv_ema = ema_series(obv, 21)
        _, z_obv = zscore_last(obv - obv_ema)
        sig_obv: SignalDirection = "BULLISH" if obv[-1] > obv_ema[-1] else "BEARISH" if obv[-1] < obv_ema[-1] else "NEUTRAL"
        return make_indicator("of_obv", "On-Balance Volume (OBV)", "Volume, VPVR & Orderflow", sig_obv, z_obv, float(obv[-1] - obv_ema[-1]), abs(z_obv) * 100.0, f"OBV vs EMA21 Z-score={z_obv:+.2f}", get_wr("of_obv"), regime_fit)

    def _cvd() -> Dict[str, Any]:
        if len(agg_trades) >= 10:
            buy_v = sum(t.qty for t in agg_trades if not t.isBuyerMaker)
            sell_v = sum(t.qty for t in agg_trades if t.isBuyerMaker)
            net_delta = buy_v - sell_v
            tot_t = buy_v + sell_v
            cvd_norm = net_delta / max(tot_t, 1e-9)
            sig_cvd: SignalDirection = "BULLISH" if cvd_norm > 0.05 else "BEARISH" if cvd_norm < -0.05 else "NEUTRAL"
            return make_indicator("of_cvd", "Cumulative Volume Delta (CVD)", "Volume, VPVR & Orderflow", sig_cvd, clip_unit(cvd_norm * 2.5), net_delta, min(100.0, abs(cvd_norm) * 200.0), f"AggTrades CVD={net_delta:+.2f} ({len(agg_trades)} ticks)", get_wr("of_cvd"), regime_fit)
        if has_real_taker and taker_buy_arr is not None:
            bar_deltas = 2.0 * taker_buy_arr - vols
            cvd_arr = np.cumsum(bar_deltas)
            cvd_spread = cvd_arr - ema_series(cvd_arr, 14)
            _, z_cvd = zscore_last(cvd_spread)
            sig_cvd = "BULLISH" if cvd_spread[-1] > 0 else "BEARISH" if cvd_spread[-1] < 0 else "NEUTRAL"
            return make_indicator("of_cvd", "Cumulative Volume Delta (CVD)", "Volume, VPVR & Orderflow", sig_cvd, z_cvd, float(cvd_arr[-1]), abs(z_cvd) * 100.0, f"Exchange Taker CVD={cvd_arr[-1]:+.2f}", get_wr("of_cvd"), regime_fit)
        return make_indicator("of_cvd", "Cumulative Volume Delta (CVD)", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Live AggTrades / takerBuyBaseVol missing", get_wr("of_cvd"), regime_fit)

    def _delta_slope() -> Dict[str, Any]:
        if has_real_taker and taker_buy_arr is not None:
            bar_deltas = 2.0 * taker_buy_arr - vols
            slopes_d = np.zeros(len(bar_deltas))
            w = min(5, len(bar_deltas))
            x5 = np.arange(w, dtype=float)
            for i in range(w - 1, len(bar_deltas)):
                sl, _ = safe_linregress_slope_intercept(x5, bar_deltas[i - w + 1:i + 1])
                slopes_d[i] = sl
            _, z_ds = zscore_last(slopes_d)
            sig_ds: SignalDirection = "BULLISH" if slopes_d[-1] > 0 else "BEARISH" if slopes_d[-1] < 0 else "NEUTRAL"
            return make_indicator("of_delta_slope", "Net Delta 5-Bar Slope", "Volume, VPVR & Orderflow", sig_ds, z_ds, float(slopes_d[-1]), abs(z_ds) * 100.0, f"5-bar delta slope={slopes_d[-1]:+.2f}", get_wr("of_delta_slope"), regime_fit)
        if len(agg_trades) >= 20:
            half = len(agg_trades) // 2
            d1 = sum(t.qty if not t.isBuyerMaker else -t.qty for t in agg_trades[:half])
            d2 = sum(t.qty if not t.isBuyerMaker else -t.qty for t in agg_trades[half:])
            ds = d2 - d1
            tot_v = max(sum(t.qty for t in agg_trades), 1e-9)
            norm_ds = clip_unit((ds / tot_v) * 4.0)
            sig_ds = "BULLISH" if norm_ds > 0.1 else "BEARISH" if norm_ds < -0.1 else "NEUTRAL"
            return make_indicator("of_delta_slope", "Net Delta Slope", "Volume, VPVR & Orderflow", sig_ds, norm_ds, ds, abs(norm_ds) * 100.0, f"Recent vs prior half aggTrade delta shift={ds:+.2f}", get_wr("of_delta_slope"), regime_fit)
        return make_indicator("of_delta_slope", "Net Delta Slope", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Real taker delta unavailable", get_wr("of_delta_slope"), regime_fit)

    def _footprint() -> Dict[str, Any]:
        if len(agg_trades) < 30:
            return make_indicator("of_footprint_300", "Footprint 300% Stacked Imbalance", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Live AggTrades required for tick Footprint", get_wr("of_footprint_300"), regime_fit)
        prices_t = [t.price for t in agg_trades if t.price > 0]
        if not prices_t:
            return make_indicator("of_footprint_300", "Footprint 300% Stacked Imbalance", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Valid AggTrades prices missing", get_wr("of_footprint_300"), regime_fit)
        p_min, p_max = min(prices_t), max(prices_t)
        bins = 24
        step = max((p_max - p_min) / bins, last_c * 0.0002, 1e-9)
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
            if not idxs:
                return 0
            best = cur = 1
            for k in range(1, len(idxs)):
                cur = cur + 1 if idxs[k] == idxs[k - 1] + 1 else 1
                best = max(best, cur)
            return best

        max_bull_stack = _max_run(bull_imb)
        max_bear_stack = _max_run(bear_imb)
        fp_score = clip_unit((max_bull_stack - max_bear_stack) / 3.0)
        sig_fp: SignalDirection = "BULLISH" if max_bull_stack >= 3 and max_bull_stack > max_bear_stack else "BEARISH" if max_bear_stack >= 3 and max_bear_stack > max_bull_stack else "NEUTRAL"
        return make_indicator("of_footprint_300", "Footprint 300% Stacked Imbalance", "Volume, VPVR & Orderflow", sig_fp, fp_score, float(max_bull_stack - max_bear_stack), min(100.0, max(max_bull_stack, max_bear_stack) * 33.3), f"Stacked >=300% levels: Bull={max_bull_stack}, Bear={max_bear_stack}", get_wr("of_footprint_300"), regime_fit)

    def _vpvr() -> Dict[str, Any]:
        nonlocal poc_price_out
        vp_df = df.tail(120)
        vp_lo, vp_hi = float(vp_df["low"].min()), float(vp_df["high"].max())
        poc_price = last_c
        vah_price = vp_hi
        val_price = vp_lo
        if vp_hi > vp_lo:
            nb = 28
            step_v = max((vp_hi - vp_lo) / nb, 1e-9)
            hist_v = np.zeros(nb, dtype=float)
            vp_tp = ((vp_df["high"] + vp_df["low"] + vp_df["close"]) / 3.0).to_numpy(dtype=float)
            vp_vol = vp_df["volume"].to_numpy(dtype=float)
            for t_i, v_i in zip(vp_tp, vp_vol):
                b_idx = min(nb - 1, max(0, int((t_i - vp_lo) / step_v)))
                hist_v[b_idx] += safe_float(v_i, 0.0)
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
        poc_price_out = poc_price
        vp_dist = (last_c - poc_price) / max((vah_price - val_price) / 2.0, 1e-9)
        sig_vp: SignalDirection = "BULLISH" if last_c > poc_price else "BEARISH" if last_c < poc_price else "NEUTRAL"
        return make_indicator("of_vpvr", "VPVR (POC / VAH / VAL)", "Volume, VPVR & Orderflow", sig_vp, clip_unit(vp_dist * 0.7), poc_price, min(100.0, abs(vp_dist) * 45.0), f"POC={poc_price:.4f}, VAL={val_price:.4f}, VAH={vah_price:.4f}", get_wr("of_vpvr"), regime_fit, extra={"poc": poc_price, "vah": vah_price, "val": val_price})

    def _cmf() -> Dict[str, Any]:
        mf_mult = np.where((highs - lows) > 1e-12, ((closes - lows) - (highs - closes)) / np.maximum(highs - lows, 1e-12), 0.0)
        cmf = clean_array((pd.Series(mf_mult * vols).rolling(20, min_periods=1).sum() / np.maximum(pd.Series(vols).rolling(20, min_periods=1).sum(), 1e-9)).to_numpy(dtype=float))
        cmf_score = clip_unit(float(cmf[-1]) * 3.0)
        sig_cmf: SignalDirection = "BULLISH" if cmf[-1] > 0.05 else "BEARISH" if cmf[-1] < -0.05 else "NEUTRAL"
        return make_indicator("of_cmf_20", "Chaikin Money Flow (20)", "Volume, VPVR & Orderflow", sig_cmf, cmf_score, float(cmf[-1]), abs(cmf_score) * 100.0, f"CMF(20)={cmf[-1]:+.3f}", get_wr("of_cmf_20"), regime_fit)

    def _force_index() -> Dict[str, Any]:
        fi_raw = np.diff(closes, prepend=closes[0]) * vols
        fi_ema = ema_series(fi_raw, 13)
        _, z_fi = zscore_last(fi_ema)
        sig_fi: SignalDirection = "BULLISH" if fi_ema[-1] > 0 else "BEARISH" if fi_ema[-1] < 0 else "NEUTRAL"
        return make_indicator("of_force_index", "Force Index (13)", "Volume, VPVR & Orderflow", sig_fi, z_fi, float(fi_ema[-1]), abs(z_fi) * 100.0, f"Force Index EMA(13) Z={z_fi:+.2f}", get_wr("of_force_index"), regime_fit)

    def _eom() -> Dict[str, Any]:
        mid_p = (highs + lows) / 2.0
        mid_prev = np.roll(mid_p, 1); mid_prev[0] = mid_p[0]
        box_ratio = np.maximum(vols / 1e6, 1e-9) / np.maximum(highs - lows, 1e-9)
        emv_raw = (mid_p - mid_prev) / np.maximum(box_ratio, 1e-9)
        emv_sma = sma_series(emv_raw, 14)
        _, z_emv = zscore_last(emv_sma)
        sig_emv: SignalDirection = "BULLISH" if emv_sma[-1] > 0 else "BEARISH" if emv_sma[-1] < 0 else "NEUTRAL"
        return make_indicator("of_eom_14", "Ease of Movement (14)", "Volume, VPVR & Orderflow", sig_emv, z_emv, float(emv_sma[-1]), abs(z_emv) * 100.0, f"EMV(14) Z={z_emv:+.2f}", get_wr("of_eom_14"), regime_fit)

    def _vpin() -> Dict[str, Any]:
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
            return make_indicator("of_vpin", "VPIN Informed Flow", "Volume, VPVR & Orderflow", sig_vpin, vpin_score, vpin_val, min(100.0, vpin_val * 100.0), f"VPIN={vpin_val:.3f} across {len(buckets_imb)} volume buckets", get_wr("of_vpin"), regime_fit)
        if has_real_taker and taker_buy_arr is not None:
            buy_v = taker_buy_arr[-min(20, n):]
            sell_v = np.maximum(0.0, vols[-min(20, n):] - buy_v)
            vpin_val = float(np.sum(np.abs(buy_v - sell_v)) / max(float(np.sum(vols[-min(20, n):])), 1e-9))
            net_sign = 1.0 if np.sum(buy_v - sell_v) >= 0 else -1.0
            sig_vpin = "NEUTRAL" if vpin_val < 0.22 else "BULLISH" if net_sign > 0 else "BEARISH"
            return make_indicator("of_vpin", "VPIN Informed Flow", "Volume, VPVR & Orderflow", sig_vpin, clip_unit(vpin_val * net_sign * 1.4), vpin_val, min(100.0, vpin_val * 120.0), f"Taker-Bucket VPIN={vpin_val:.3f}", get_wr("of_vpin"), regime_fit)
        return make_indicator("of_vpin", "VPIN Informed Flow", "Volume, VPVR & Orderflow", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Requires AggTrades or exchange taker volume", get_wr("of_vpin"), regime_fit)

    def _vol_climax() -> Dict[str, Any]:
        vol_z_raw, _ = zscore_last(vols, 30)
        spread = np.maximum(highs - lows, 1e-9)
        close_loc = (closes - lows) / spread
        climax = vol_z_raw >= 2.2
        climax_sig: SignalDirection = "BULLISH" if climax and close_loc[-1] > 0.65 else "BEARISH" if climax and close_loc[-1] < 0.35 else "NEUTRAL"
        climax_score = clip_unit((1.0 if close_loc[-1] >= 0.5 else -1.0) * min(1.0, max(0.0, vol_z_raw / 3.0)))
        return make_indicator("of_vol_climax", "Volume Climax Detector", "Volume, VPVR & Orderflow", climax_sig, climax_score, vol_z_raw, min(100.0, max(0.0, vol_z_raw) * 32.0), f"Vol Z={vol_z_raw:+.2f}σ, ClosePos={close_loc[-1]*100:.0f}%", get_wr("of_vol_climax"), regime_fit)

    specs = [
        ("of_vol_sma20", "Volume vs 20-SMA", 10, _vol_sma20),
        ("of_session_vwap", "Session VWAP & ±2σ Bands", 10, _session_vwap),
        ("of_obv", "On-Balance Volume (OBV)", 10, _obv),
        ("of_cvd", "Cumulative Volume Delta (CVD)", 10, _cvd),
        ("of_delta_slope", "Net Delta Slope", 10, _delta_slope),
        ("of_footprint_300", "Footprint 300% Stacked Imbalance", 10, _footprint),
        ("of_vpvr", "VPVR (POC / VAH / VAL)", 10, _vpvr),
        ("of_cmf_20", "Chaikin Money Flow (20)", 10, _cmf),
        ("of_force_index", "Force Index (13)", 10, _force_index),
        ("of_eom_14", "Ease of Movement (14)", 10, _eom),
        ("of_vpin", "VPIN Informed Flow", 10, _vpin),
        ("of_vol_climax", "Volume Climax Detector", 12, _vol_climax),
    ]
    for ind_id, name, min_b, fn in specs:
        results.append(safe_run_indicator(ind_id, name, "Volume, VPVR & Orderflow", min_b, n, get_wr, regime_fit, fn))
    return results, safe_float(poc_price_out, last_c)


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
    closes = clean_array(df["close"].to_numpy(dtype=float))
    opens = clean_array(df["open"].to_numpy(dtype=float))
    highs = clean_array(df["high"].to_numpy(dtype=float))
    lows = clean_array(df["low"].to_numpy(dtype=float))
    vols = clean_array(df["volume"].to_numpy(dtype=float))
    times = df["openTime"].to_numpy(dtype=np.int64)
    n = len(closes)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)

    results: List[Dict[str, Any]] = []
    unmitigated_obs: List[Dict[str, Any]] = []
    unmitigated_fvgs: List[Dict[str, Any]] = []
    chop14_out = 50.0

    def _bos_choch() -> Dict[str, Any]:
        swing_hi: List[Tuple[int, float]] = []
        swing_lo: List[Tuple[int, float]] = []
        for i in range(3, max(3, n - 3)):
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
        return make_indicator("smc_bos_choch", "Swing BOS & CHoCH", "SMC, Price Action & Session", sig_struct, smc_struct_score, float(last_c - (last_sh if bos_bull else last_sl)), abs(smc_struct_score) * 100.0, f"{'CHoCH+' if choch_bull else 'CHoCH-' if choch_bear else 'BOS+' if bos_bull else 'BOS-' if bos_bear else 'Inside Range'} [{last_sl:.4f}-{last_sh:.4f}]", get_wr("smc_bos_choch"), regime_fit)

    def _order_blocks() -> Dict[str, Any]:
        nonlocal unmitigated_obs
        obs: List[Dict[str, Any]] = []
        for i in range(max(1, n - 80), n - 1):
            body_next = abs(closes[i + 1] - opens[i + 1])
            if closes[i] < opens[i] and closes[i + 1] > opens[i + 1] and body_next > atr14[i] * 0.75:
                mitigated = bool(i + 2 < n and np.any(closes[i + 2:] < lows[i]))
                if not mitigated:
                    obs.append({"type": "BULL_OB", "low": float(lows[i]), "high": float(highs[i]), "timeSec": int(times[i] // 1000)})
            elif closes[i] > opens[i] and closes[i + 1] < opens[i + 1] and body_next > atr14[i] * 0.75:
                mitigated = bool(i + 2 < n and np.any(closes[i + 2:] > highs[i]))
                if not mitigated:
                    obs.append({"type": "BEAR_OB", "low": float(lows[i]), "high": float(highs[i]), "timeSec": int(times[i] // 1000)})
        unmitigated_obs = obs
        bull_obs = [o for o in obs if o["type"] == "BULL_OB"]
        bear_obs = [o for o in obs if o["type"] == "BEAR_OB"]
        near_bull = any(abs(last_c - o["high"]) <= 1.2 * last_atr for o in bull_obs)
        near_bear = any(abs(o["low"] - last_c) <= 1.2 * last_atr for o in bear_obs)
        ob_score = clip_unit(0.75 if near_bull and not near_bear else -0.75 if near_bear and not near_bull else (len(bull_obs) - len(bear_obs)) * 0.2)
        sig_ob: SignalDirection = "BULLISH" if ob_score > 0.25 else "BEARISH" if ob_score < -0.25 else "NEUTRAL"
        return make_indicator("smc_order_blocks", "Unmitigated Order Blocks", "SMC, Price Action & Session", sig_ob, ob_score, float(len(bull_obs) - len(bear_obs)), abs(ob_score) * 100.0, f"Unmitigated BullOB={len(bull_obs)}, BearOB={len(bear_obs)}", get_wr("smc_order_blocks"), regime_fit)

    def _fvg() -> Dict[str, Any]:
        nonlocal unmitigated_fvgs
        fvgs: List[Dict[str, Any]] = []
        for i in range(max(2, n - 80), n):
            if lows[i] > highs[i - 2] and (lows[i] - highs[i - 2]) > atr14[i] * 0.12:
                filled = bool(i + 1 < n and np.any(lows[i + 1:] <= highs[i - 2]))
                if not filled:
                    fvgs.append({"type": "BULL_FVG", "low": float(highs[i - 2]), "high": float(lows[i]), "timeSec": int(times[i] // 1000)})
            elif highs[i] < lows[i - 2] and (lows[i - 2] - highs[i]) > atr14[i] * 0.12:
                filled = bool(i + 1 < n and np.any(highs[i + 1:] >= lows[i - 2]))
                if not filled:
                    fvgs.append({"type": "BEAR_FVG", "low": float(highs[i]), "high": float(lows[i - 2]), "timeSec": int(times[i] // 1000)})
        unmitigated_fvgs = fvgs
        bull_fvgs = [f for f in fvgs if f["type"] == "BULL_FVG"]
        bear_fvgs = [f for f in fvgs if f["type"] == "BEAR_FVG"]
        fvg_score = clip_unit((len(bull_fvgs) - len(bear_fvgs)) * 0.35)
        sig_fvg: SignalDirection = "BULLISH" if fvg_score > 0.25 else "BEARISH" if fvg_score < -0.25 else "NEUTRAL"
        return make_indicator("smc_fvg", "Unmitigated Fair Value Gaps", "SMC, Price Action & Session", sig_fvg, fvg_score, float(len(bull_fvgs) - len(bear_fvgs)), abs(fvg_score) * 100.0, f"Open BullFVG={len(bull_fvgs)}, BearFVG={len(bear_fvgs)}", get_wr("smc_fvg"), regime_fit)

    def _pivots() -> Dict[str, Any]:
        piv_src = df_1h.tail(24) if df_1h is not None and len(df_1h) >= 24 else df.tail(96)
        p_h, p_l, p_c = float(piv_src["high"].max()), float(piv_src["low"].min()), float(piv_src["close"].iloc[-1])
        pp = (p_h + p_l + p_c) / 3.0
        r1 = 2.0 * pp - p_l
        s1 = 2.0 * pp - p_h
        piv_score = clip_unit((last_c - pp) / max(r1 - pp, pp - s1, 1e-9))
        sig_piv: SignalDirection = "BULLISH" if last_c > pp else "BEARISH" if last_c < pp else "NEUTRAL"
        return make_indicator("smc_pivots", "Daily Institutional Pivots", "SMC, Price Action & Session", sig_piv, piv_score, pp, abs(piv_score) * 100.0, f"P={pp:.4f}, R1={r1:.4f}, S1={s1:.4f}", get_wr("smc_pivots"), regime_fit)

    def _pdh_pdl() -> Dict[str, Any]:
        pd_src = df_1h.iloc[-48:-24] if df_1h is not None and len(df_1h) >= 48 else df.iloc[max(0, n - 192):max(1, n - 96)]
        if len(pd_src) == 0:
            pd_src = df.iloc[:max(1, n // 2)]
        pdh = float(pd_src["high"].max())
        pdl = float(pd_src["low"].min())
        swept_pdl = bool(np.min(lows[-min(6, n):]) < pdl and last_c > pdl)
        swept_pdh = bool(np.max(highs[-min(6, n):]) > pdh and last_c < pdh)
        pd_score = 0.85 if swept_pdl else -0.85 if swept_pdh else clip_unit((last_c - (pdh + pdl) / 2.0) / max((pdh - pdl) / 2.0, 1e-9) * 0.4)
        sig_pd: SignalDirection = "BULLISH" if swept_pdl else "BEARISH" if swept_pdh else "NEUTRAL"
        return make_indicator("smc_pdh_pdl", "PDH / PDL Sweep Guard", "SMC, Price Action & Session", sig_pd, pd_score, last_c - (pdl if swept_pdl else pdh), abs(pd_score) * 100.0, f"{'PDL Bull Reclaim' if swept_pdl else 'PDH Bear Sweep' if swept_pdh else 'Inside PD Range'} (PDL={pdl:.4f}, PDH={pdh:.4f})", get_wr("smc_pdh_pdl"), regime_fit)

    def _wick_sweep() -> Dict[str, Any]:
        body = np.maximum(np.abs(closes - opens), 1e-9)
        lo_wick = np.maximum(0.0, np.minimum(opens, closes) - lows)
        up_wick = np.maximum(0.0, highs - np.maximum(opens, closes))
        wick_ratio = (lo_wick - up_wick) / body
        wick_score = clip_unit(float(wick_ratio[-1]) / 2.5)
        sig_wick: SignalDirection = "BULLISH" if lo_wick[-1] > 1.5 * body[-1] and lo_wick[-1] > up_wick[-1] else "BEARISH" if up_wick[-1] > 1.5 * body[-1] and up_wick[-1] > lo_wick[-1] else "NEUTRAL"
        return make_indicator("smc_wick_sweep", "Wick / Body Liquidity Ratio", "SMC, Price Action & Session", sig_wick, wick_score, float(wick_ratio[-1]), min(100.0, abs(wick_score) * 100.0), f"Lower/Upper Wick-Body Net={wick_ratio[-1]:+.2f}x", get_wr("smc_wick_sweep"), regime_fit)

    def _chop() -> Dict[str, Any]:
        nonlocal chop14_out
        w = min(14, n)
        tr1_sum = float(np.sum(true_range(df)[-w:]))
        hh14_v, ll14_v = float(np.max(highs[-w:])), float(np.min(lows[-w:]))
        rng14 = max(hh14_v - ll14_v, 1e-9)
        chop14 = float(np.clip(100.0 * math.log10(max(tr1_sum / rng14, 1.0)) / math.log10(max(w, 2)), 0.0, 100.0))
        chop14_out = chop14
        chop_dir = 1.0 if last_c >= closes[-w] else -1.0
        chop_score = 0.0 if chop14 > 61.8 else clip_unit(((61.8 - chop14) / 25.0) * chop_dir)
        sig_chop: SignalDirection = "NEUTRAL" if chop14 > 61.8 else "BULLISH" if chop_dir > 0 else "BEARISH"
        return make_indicator("smc_chop_14", "Choppiness Index (CHOP 14)", "SMC, Price Action & Session", sig_chop, chop_score, chop14, min(100.0, abs(chop14 - 50.0) * 2.5), f"CHOP(14)={chop14:.1f} ({'RANGING/BLOCK BREAKOUTS' if chop14>61.8 else 'TRENDING EXPANSION'})", get_wr("smc_chop_14"), regime_fit)

    def _weis() -> Dict[str, Any]:
        dirs = np.where(np.diff(closes, prepend=closes[0]) >= 0, 1, -1)
        waves: List[Tuple[int, float]] = []
        cur_d, cur_v = int(dirs[0]), float(vols[0])
        for i in range(1, n):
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
        sig_w: SignalDirection = "BULLISH" if cur_w_d > 0 and weis_ratio > 0.8 else "BEARISH" if cur_w_d < 0 and weis_ratio > 0.8 else "NEUTRAL"
        return make_indicator("smc_weis_wave", "Weis Wave Volume", "SMC, Price Action & Session", sig_w, weis_score, cur_w_v * cur_w_d, min(100.0, weis_ratio * 50.0), f"Current wave vs prior={weis_ratio:.2f}x ({'Bull' if cur_w_d>0 else 'Bear'})", get_wr("smc_weis_wave"), regime_fit)

    def _wyckoff() -> Dict[str, Any]:
        lo_win = lows[max(0, n - 25):max(1, n - 2)]
        hi_win = highs[max(0, n - 25):max(1, n - 2)]
        sup20 = float(np.min(lo_win)) if len(lo_win) else float(np.min(lows))
        res20 = float(np.max(hi_win)) if len(hi_win) else float(np.max(highs))
        v_prev = vols[max(0, n - 21):max(1, n - 1)]
        mean_v_prev = float(np.mean(v_prev)) if len(v_prev) else float(np.mean(vols))
        rvol_last = vols[-1] / max(mean_v_prev, 1e-9)
        wyckoff_spring = bool(lows[-1] < sup20 and closes[-1] > sup20 and rvol_last >= 1.1)
        wyckoff_utad = bool(highs[-1] > res20 and closes[-1] < res20 and rvol_last >= 1.1)
        wk_score = 0.90 if wyckoff_spring else -0.90 if wyckoff_utad else 0.0
        sig_wk: SignalDirection = "BULLISH" if wyckoff_spring else "BEARISH" if wyckoff_utad else "NEUTRAL"
        return make_indicator("smc_wyckoff", "Wyckoff Spring / UTAD", "SMC, Price Action & Session", sig_wk, wk_score, rvol_last, abs(wk_score) * 100.0, f"{'Wyckoff Spring Detected' if wyckoff_spring else 'Wyckoff UTAD Detected' if wyckoff_utad else 'No active Spring/UTAD'} (RVOL={rvol_last:.2f}x)", get_wr("smc_wyckoff"), regime_fit)

    def _ict_killzone() -> Dict[str, Any]:
        t_sec = safe_float(times[-1], time.time() * 1000.0) / 1000.0
        last_dt = datetime.fromtimestamp(t_sec, tz=timezone.utc)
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
        return make_indicator("smc_ict_killzone", "ICT Killzone Session (UTC)", "SMC, Price Action & Session", sig_kz, kz_score, float(hr), 80.0 if in_prime else 30.0, f"{kz_name} ({hr:02d}:00 UTC)", get_wr("smc_ict_killzone"), regime_fit)

    def _fib_gp() -> Dict[str, Any]:
        sw_hi = float(np.max(highs[-min(60, n):]))
        sw_lo = float(np.min(lows[-min(60, n):]))
        rng_fib = max(sw_hi - sw_lo, 1e-9)
        retr_from_hi = (sw_hi - last_c) / rng_fib
        in_bull_gp = 0.618 <= retr_from_hi <= 0.665
        retr_from_lo = (last_c - sw_lo) / rng_fib
        in_bear_gp = 0.618 <= retr_from_lo <= 0.665
        fib_score = 0.85 if in_bull_gp else -0.85 if in_bear_gp else clip_unit((0.5 - retr_from_hi) * 0.5)
        sig_fib: SignalDirection = "BULLISH" if in_bull_gp else "BEARISH" if in_bear_gp else "NEUTRAL"
        return make_indicator("smc_fib_gp", "Fibonacci Golden Pocket (0.618-0.65)", "SMC, Price Action & Session", sig_fib, fib_score, retr_from_hi, 85.0 if (in_bull_gp or in_bear_gp) else 25.0, f"Retrace={retr_from_hi:.3f} ({'Bull GP' if in_bull_gp else 'Bear GP' if in_bear_gp else 'Outside 0.618-0.65'})", get_wr("smc_fib_gp"), regime_fit)

    def _mtf_align() -> Dict[str, Any]:
        def _tf_bias(d: Optional[pd.DataFrame]) -> Tuple[Optional[str], float]:
            if d is None or len(d) < 20:
                return None, 0.0
            c = clean_array(d["close"].to_numpy(dtype=float))
            e20, e50 = ema_series(c, 20), ema_series(c, 50)
            if c[-1] > e20[-1] and e20[-1] >= e50[-1]:
                return "BULLISH", 1.0
            if c[-1] < e20[-1] and e20[-1] <= e50[-1]:
                return "BEARISH", -1.0
            return "NEUTRAL", 0.0

        b1h, s1h = _tf_bias(df_1h)
        b4h, s4h = _tf_bias(df_4h)
        if b1h is None or b4h is None:
            return make_indicator("smc_mtf_align", "MTF 1H & 4H Alignment", "SMC, Price Action & Session", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: 1H/4H candles required", get_wr("smc_mtf_align"), regime_fit)
        mtf_s = clip_unit((s1h + s4h) / 2.0)
        sig_mtf: SignalDirection = "BULLISH" if s1h > 0 and s4h > 0 else "BEARISH" if s1h < 0 and s4h < 0 else "NEUTRAL"
        return make_indicator("smc_mtf_align", "MTF 1H & 4H Alignment", "SMC, Price Action & Session", sig_mtf, mtf_s, s1h + s4h, abs(mtf_s) * 100.0, f"1H={b1h}, 4H={b4h}", get_wr("smc_mtf_align"), regime_fit)

    specs = [
        ("smc_bos_choch", "Swing BOS & CHoCH", 12, _bos_choch),
        ("smc_order_blocks", "Unmitigated Order Blocks", 10, _order_blocks),
        ("smc_fvg", "Unmitigated Fair Value Gaps", 10, _fvg),
        ("smc_pivots", "Daily Institutional Pivots", 10, _pivots),
        ("smc_pdh_pdl", "PDH / PDL Sweep Guard", 10, _pdh_pdl),
        ("smc_wick_sweep", "Wick / Body Liquidity Ratio", 5, _wick_sweep),
        ("smc_chop_14", "Choppiness Index (CHOP 14)", 14, _chop),
        ("smc_weis_wave", "Weis Wave Volume", 5, _weis),
        ("smc_wyckoff", "Wyckoff Spring / UTAD", 10, _wyckoff),
        ("smc_ict_killzone", "ICT Killzone Session (UTC)", 2, _ict_killzone),
        ("smc_fib_gp", "Fibonacci Golden Pocket (0.618-0.65)", 10, _fib_gp),
        ("smc_mtf_align", "MTF 1H & 4H Alignment", 5, _mtf_align),
    ]
    for ind_id, name, min_b, fn in specs:
        results.append(safe_run_indicator(ind_id, name, "SMC, Price Action & Session", min_b, n, get_wr, regime_fit, fn))
    return results, safe_float(chop14_out, 50.0), sanitize_json_value(unmitigated_obs[-4:]), sanitize_json_value(unmitigated_fvgs[-4:])


# ---------------------------------------------------------------------------
# Cluster 5: Real Quantitative & Statistical ML Models (15 Indicators)
# ---------------------------------------------------------------------------

def compute_hurst_rs(closes: np.ndarray) -> Tuple[float, float]:
    series = clean_array(closes[-min(len(closes), 120):])
    if len(series) < 25:
        return 0.5, 1.5
    rets = np.diff(np.log(np.maximum(series, 1e-9)))
    rets = rets[np.isfinite(rets)]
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
            mean_rs = float(np.mean(vals))
            if mean_rs > 0 and math.isfinite(mean_rs):
                rs_pts.append((math.log(lag), math.log(mean_rs)))
    if len(rs_pts) < 2:
        return 0.5, 1.5
    slope, _ = safe_linregress_slope_intercept(
        np.array([p[0] for p in rs_pts], dtype=float),
        np.array([p[1] for p in rs_pts], dtype=float),
    )
    h = float(np.clip(safe_float(slope, 0.5), 0.05, 0.98))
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
    closes = clean_array(df["close"].to_numpy(dtype=float))
    highs = clean_array(df["high"].to_numpy(dtype=float))
    lows = clean_array(df["low"].to_numpy(dtype=float))
    n_len = len(closes)
    last_c = float(closes[-1])
    atr14 = wilder_atr(df, 14)
    last_atr = max(float(atr14[-1]), 1e-9)
    results: List[Dict[str, Any]] = []

    hurst_h, fractal_d = compute_hurst_rs(closes)
    log_rets = clean_array(np.diff(np.log(np.maximum(closes, 1e-9)), prepend=0.0))
    std_all = max(float(np.std(log_rets)), 1e-9)
    roll_vol = clean_array(pd.Series(log_rets).rolling(10, min_periods=2).std(ddof=0).fillna(std_all).to_numpy(dtype=float), fill=std_all)

    hmm_state_label = "CHOP"
    hmm_prob = 0.34
    hmm_score = 0.0
    if n_len >= 50:
        feats = clean_array(np.column_stack([log_rets[-120:], roll_vol[-120:]]))
        if HAS_HMMLEARN and float(np.std(feats[:, 0])) > 1e-10:
            try:
                model = GaussianHMM(n_components=3, covariance_type="diag", n_iter=60, random_state=42)
                model.fit(feats)
                post = clean_array(model.predict_proba(feats)[-1], fill=1.0 / 3.0)
                cur_state = int(np.argmax(post))
                hmm_prob = safe_float(post[cur_state], 0.34)
                means_ret = clean_array(model.means_[:, 0])
                bull_s = int(np.argmax(means_ret))
                bear_s = int(np.argmin(means_ret))
                if cur_state == bull_s:
                    hmm_state_label, hmm_score = "BULL", hmm_prob
                elif cur_state == bear_s:
                    hmm_state_label, hmm_score = "BEAR", -hmm_prob
                else:
                    hmm_state_label, hmm_score = "CHOP", 0.0
            except Exception:
                hmm_prob = 0.34
        if hmm_prob == 0.34:
            recent_lr = log_rets[-min(40, n_len):]
            mu_pos = float(np.mean(recent_lr[recent_lr > 0])) if np.any(recent_lr > 0) else 0.002
            mu_neg = float(np.mean(recent_lr[recent_lr < 0])) if np.any(recent_lr < 0) else -0.002
            sd_r = max(float(np.std(recent_lr)), 1e-6)
            r_cur = float(np.mean(log_rets[-min(4, n_len):]))
            ll_bull = math.exp(-0.5 * min(50.0, ((r_cur - mu_pos) / sd_r) ** 2))
            ll_bear = math.exp(-0.5 * min(50.0, ((r_cur - mu_neg) / sd_r) ** 2))
            ll_chop = math.exp(-0.5 * min(50.0, (r_cur / sd_r) ** 2))
            tot = max(ll_bull + ll_bear + ll_chop, 1e-12)
            p_b, p_s, p_c = ll_bull / tot, ll_bear / tot, ll_chop / tot
            if p_b >= max(p_s, p_c):
                hmm_state_label, hmm_prob, hmm_score = "BULL", p_b, p_b
            elif p_s >= max(p_b, p_c):
                hmm_state_label, hmm_prob, hmm_score = "BEAR", p_s, -p_s
            else:
                hmm_state_label, hmm_prob, hmm_score = "CHOP", p_c, 0.0

    regime_fit = float(np.clip(abs(hurst_h - 0.5) * 1.4 + (1.0 - safe_float(chop14, 50.0) / 100.0) * 0.5, 0.15, 1.0))

    def _lorentzian() -> Dict[str, Any]:
        rsi14 = wilder_rsi(closes, 14)
        tp = (highs + lows + closes) / 3.0
        esa = ema_series(tp, 10)
        d_wt = ema_series(np.abs(tp - esa), 10)
        ci = (tp - esa) / np.maximum(0.015 * d_wt, 1e-9)
        wt1 = ema_series(ci, 21)
        tp_sma20 = sma_series(tp, 20)
        mad20 = clean_array(pd.Series(tp).rolling(20, min_periods=1).apply(lambda x: float(np.mean(np.abs(x - np.mean(x)))), raw=True).to_numpy(dtype=float))
        cci20 = (tp - tp_sma20) / np.maximum(0.015 * mad20, 1e-9)
        adx_proxy = clean_array((pd.Series(true_range(df)).rolling(14, min_periods=1).mean() / np.maximum(closes, 1e-9)).to_numpy(dtype=float)) * 1000.0
        X_feat = clean_array(np.column_stack([
            (rsi14 - 50.0) / 25.0,
            wt1 / 60.0,
            cci20 / 150.0,
            adx_proxy / 15.0,
        ]))
        horizon = 4
        y_lbl = np.where(np.roll(closes, -horizon) > closes, 1, -1)
        X_train = X_feat[:-horizon]
        y_train = y_lbl[:-horizon]
        if len(np.unique(y_train)) < 2:
            p_up = 0.75 if int(y_train[0]) == 1 else 0.25
        else:
            def _lorentzian_dist(u: np.ndarray, v: np.ndarray) -> float:
                return safe_float(np.sum(np.log1p(np.abs(u - v))), 0.0)
            knn = KNeighborsClassifier(n_neighbors=min(8, max(3, len(X_train) // 5)), metric=_lorentzian_dist)
            knn.fit(X_train, y_train)
            proba = knn.predict_proba(X_feat[-1:].copy())[0]
            classes = list(knn.classes_)
            p_up = safe_float(proba[classes.index(1)], 0.5) if 1 in classes else 0.5
        lor_score = clip_unit((p_up - 0.5) * 2.0)
        sig_lor: SignalDirection = "BULLISH" if p_up >= 0.60 else "BEARISH" if p_up <= 0.40 else "NEUTRAL"
        return make_indicator("ml_lorentzian_knn", "Lorentzian KNN Classifier", "Quantitative & Statistical ML", sig_lor, lor_score, p_up * 100.0, abs(lor_score) * 100.0, f"KNN(k=8) P(Long)={p_up*100:.1f}% over [RSI, WT, CCI, VolADX]", get_wr("ml_lorentzian_knn"), regime_fit)

    def _kalman() -> Dict[str, Any]:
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
        kf_slope = (kf_series[-1] - kf_series[max(0, n_len - 4)]) / last_atr
        kf_score = clip_unit(kf_slope)
        sig_kf: SignalDirection = "BULLISH" if last_c > kf_series[-1] and kf_slope > 0.05 else "BEARISH" if last_c < kf_series[-1] and kf_slope < -0.05 else "NEUTRAL"
        return make_indicator("ml_kalman_filter", "Kalman Filter Trend", "Quantitative & Statistical ML", sig_kf, kf_score, float(kf_series[-1]), abs(kf_score) * 100.0, f"KF={kf_series[-1]:.4f}, slope/ATR={kf_slope:+.3f}", get_wr("ml_kalman_filter"), regime_fit)

    def _hmm() -> Dict[str, Any]:
        sig_hmm: SignalDirection = "BULLISH" if hmm_state_label == "BULL" else "BEARISH" if hmm_state_label == "BEAR" else "NEUTRAL"
        return make_indicator("ml_hmm_regime", "Hidden Markov Model (3-State HMM)", "Quantitative & Statistical ML", sig_hmm, clip_unit(hmm_score), hmm_prob * 100.0, hmm_prob * 100.0, f"HMM State={hmm_state_label} (P={hmm_prob*100:.1f}%)", get_wr("ml_hmm_regime"), regime_fit)

    def _hurst() -> Dict[str, Any]:
        hurst_dir = 1.0 if closes[-1] >= closes[max(0, n_len - 10)] else -1.0
        h_score = 0.0 if 0.45 <= hurst_h <= 0.55 else clip_unit(((hurst_h - 0.5) * 3.0) * hurst_dir if hurst_h > 0.55 else ((0.5 - hurst_h) * -3.0) * hurst_dir)
        sig_h: SignalDirection = "NEUTRAL" if 0.45 <= hurst_h <= 0.55 else "BULLISH" if h_score > 0.1 else "BEARISH"
        return make_indicator("ml_hurst_exponent", "Hurst Exponent (R/S)", "Quantitative & Statistical ML", sig_h, h_score, hurst_h, min(100.0, abs(hurst_h - 0.5) * 240.0), f"H={hurst_h:.3f} ({'Persistent Trend' if hurst_h>0.55 else 'Mean-Reverting' if hurst_h<0.45 else 'Random Walk'})", get_wr("ml_hurst_exponent"), regime_fit)

    def _fractal() -> Dict[str, Any]:
        hurst_dir = 1.0 if closes[-1] >= closes[max(0, n_len - 10)] else -1.0
        fd_score = clip_unit((1.5 - fractal_d) * 2.5 * hurst_dir)
        sig_fd: SignalDirection = "BULLISH" if fractal_d < 1.45 and hurst_dir > 0 else "BEARISH" if fractal_d < 1.45 and hurst_dir < 0 else "NEUTRAL"
        return make_indicator("ml_fractal_dim", "Fractal Dimension (FD)", "Quantitative & Statistical ML", sig_fd, fd_score, fractal_d, min(100.0, abs(1.5 - fractal_d) * 220.0), f"FD={fractal_d:.3f} (<1.45 smooth trend, >1.55 rough)", get_wr("ml_fractal_dim"), regime_fit)

    def _fft() -> Dict[str, Any]:
        win_c = closes[-min(64, n_len):]
        detrend = win_c - ema_series(win_c, min(21, len(win_c)))
        fft_vals = rfft(detrend)
        freqs = rfftfreq(len(detrend), d=1.0)
        if len(fft_vals) > 2 and float(np.max(np.abs(fft_vals[1:]))) > 0:
            mags = np.abs(fft_vals[1:])
            dom_idx = int(np.argmax(mags)) + 1
            phase_rad = safe_float(np.angle(fft_vals[dom_idx]), 0.0)
            dom_period = float(1.0 / freqs[dom_idx]) if freqs[dom_idx] > 0 else float(len(detrend))
            cycle_proj = math.cos(phase_rad + 2.0 * math.pi / max(dom_period, 2.0))
            sig_fft: SignalDirection = "BULLISH" if cycle_proj > 0.2 else "BEARISH" if cycle_proj < -0.2 else "NEUTRAL"
            return make_indicator("ml_spectral_fft", "Spectral Cycle (FFT)", "Quantitative & Statistical ML", sig_fft, clip_unit(cycle_proj), dom_period, abs(cycle_proj) * 100.0, f"Dominant Period={dom_period:.1f} bars, cos(phase)={cycle_proj:+.2f}", get_wr("ml_spectral_fft"), regime_fit)
        return make_indicator("ml_spectral_fft", "Spectral Cycle (FFT)", "Quantitative & Statistical ML", "NEUTRAL", 0.0, 0.0, 0.0, "Flat spectrum / minimal cycle energy", get_wr("ml_spectral_fft"), regime_fit)

    def _wavelet() -> Dict[str, Any]:
        w_len = 2 ** int(math.floor(math.log2(max(8, min(n_len, 64)))))
        seg = closes[-w_len:]
        approx = (seg[0::2] + seg[1::2]) / math.sqrt(2.0)
        detail = (seg[1::2] - seg[0::2]) / math.sqrt(2.0)
        snr = float(np.std(approx) / max(float(np.std(detail)), 1e-9))
        wav_mom = float((approx[-1] - approx[-3]) / max(float(np.std(approx)), 1e-9)) if len(approx) >= 3 else 0.0
        return make_indicator("ml_wavelet_mom", "Haar Wavelet Momentum", "Quantitative & Statistical ML", "BULLISH" if wav_mom > 0.25 else "BEARISH" if wav_mom < -0.25 else "NEUTRAL", clip_unit(wav_mom / 2.0), snr, min(100.0, abs(wav_mom) * 45.0), f"DWT SNR={snr:.2f}, ApproxSlope={wav_mom:+.2f}σ", get_wr("ml_wavelet_mom"), regime_fit)

    def _btc_beta() -> Dict[str, Any]:
        if df_btc is None or len(df_btc) < 25:
            return make_indicator("ml_btc_beta", "Cross-Asset Beta vs BTC", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: BTC benchmark candles missing", get_wr("ml_btc_beta"), regime_fit)
        btc_c = clean_array(df_btc["close"].to_numpy(dtype=float))
        m = min(n_len, len(btc_c), 60)
        r_coin = np.diff(np.log(np.maximum(closes[-m:], 1e-9)))
        r_btc = np.diff(np.log(np.maximum(btc_c[-m:], 1e-9)))
        var_b = float(np.var(r_btc))
        beta = safe_float(np.cov(r_coin, r_btc)[0, 1] / var_b, 1.0) if var_b > 1e-12 and len(r_coin) >= 2 else 1.0
        btc_ret_last = float((btc_c[-1] - btc_c[-2]) / max(btc_c[-2], 1e-9) * 100.0)
        sig_beta: SignalDirection = "BULLISH" if beta > 0.5 and btc_ret_last > 0.1 else "BEARISH" if beta > 0.5 and btc_ret_last < -0.1 else "NEUTRAL"
        return make_indicator("ml_btc_beta", "Cross-Asset Beta vs BTC", "Quantitative & Statistical ML", sig_beta, clip_unit(np.sign(btc_ret_last) * min(1.0, abs(beta) * 0.5)), beta, min(100.0, abs(beta) * 50.0), f"Beta={beta:.2f} vs BTC (last bar {btc_ret_last:+.2f}%)", get_wr("ml_btc_beta"), regime_fit)

    def _btc_dump_guard() -> Dict[str, Any]:
        if df_btc is None or len(df_btc) < 10:
            return make_indicator("ml_btc_dump_guard", "BTC Dump Guard Veto", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: BTC benchmark candles missing", get_wr("ml_btc_dump_guard"), regime_fit)
        btc_c = clean_array(df_btc["close"].to_numpy(dtype=float))
        btc_ret_last = float((btc_c[-1] - btc_c[-2]) / max(btc_c[-2], 1e-9) * 100.0)
        btc_4bar_pct = float((btc_c[-1] - btc_c[max(0, len(btc_c) - 5)]) / max(btc_c[max(0, len(btc_c) - 5)], 1e-9) * 100.0)
        btc_guard_veto = btc_ret_last <= -1.2 or btc_4bar_pct <= -2.2
        return make_indicator("ml_btc_dump_guard", "BTC Dump Guard Veto", "Quantitative & Statistical ML", "BEARISH" if btc_guard_veto else "BULLISH" if btc_ret_last > 0 else "NEUTRAL", -1.0 if btc_guard_veto else clip_unit(btc_ret_last / 2.0), btc_ret_last, 100.0 if btc_guard_veto else min(100.0, abs(btc_ret_last) * 40.0), f"BTC 1-bar={btc_ret_last:+.2f}%, 4-bar={btc_4bar_pct:+.2f}% ({'DUMP VETO ACTIVE' if btc_guard_veto else 'Clear'})", get_wr("ml_btc_dump_guard"), regime_fit, extra={"veto": btc_guard_veto})

    def _spot_perp_basis() -> Dict[str, Any]:
        sp = safe_opt_float(spot_price)
        pp = safe_opt_float(perp_price)
        if sp is None or pp is None or sp <= 0 or pp <= 0:
            return make_indicator("ml_spot_perp_basis", "Spot-Perp Basis Spread", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Real spot or perp price unavailable", get_wr("ml_spot_perp_basis"), regime_fit)
        basis_pct = ((pp - sp) / sp) * 100.0
        backwardation = basis_pct < -0.05
        b_score = clip_unit(basis_pct / 0.15)
        sig_basis: SignalDirection = "BEARISH" if backwardation else "BULLISH" if basis_pct > 0.03 else "NEUTRAL"
        return make_indicator("ml_spot_perp_basis", "Spot-Perp Basis Spread", "Quantitative & Statistical ML", sig_basis, b_score, basis_pct, min(100.0, abs(basis_pct) * 450.0), f"Basis={basis_pct:+.4f}% ({'BACKWARDATION CAUTION' if backwardation else 'Contango/Flat'})", get_wr("ml_spot_perp_basis"), regime_fit, extra={"backwardation": backwardation})

    def _funding_skew() -> Dict[str, Any]:
        f_vals = [safe_opt_float(x) for x in funding_pct]
        f_vals_clean = [x for x in f_vals if x is not None]
        if len(f_vals_clean) < 3:
            return make_indicator("ml_funding_skew", "Funding Rate Z & Skew", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Funding history unavailable", get_wr("ml_funding_skew"), regime_fit)
        f_arr = np.array(f_vals_clean, dtype=float)
        f_mean, f_sd = float(np.mean(f_arr)), float(np.std(f_arr, ddof=0))
        f_z = (float(f_arr[-1]) - f_mean) / f_sd if f_sd > 1e-8 else 0.0
        f_skew = safe_float(skew(f_arr), 0.0) if len(f_arr) >= 6 and f_sd > 1e-8 else 0.0
        sig_fund: SignalDirection = "BEARISH" if f_z > 2.0 else "BULLISH" if f_z < -2.0 else "NEUTRAL"
        return make_indicator("ml_funding_skew", "Funding Rate Z & Skew", "Quantitative & Statistical ML", sig_fund, clip_unit(-f_z / 2.5), float(f_arr[-1]), min(100.0, abs(f_z) * 35.0), f"Funding={f_arr[-1]:+.4f}%, Z={f_z:+.2f}σ, Skew={f_skew:+.2f}", get_wr("ml_funding_skew"), regime_fit)

    def _oi_regime() -> Dict[str, Any]:
        oi_clean = [x for x in (safe_opt_float(v) for v in oi_hist) if x is not None and x > 0]
        if len(oi_clean) < 4:
            return make_indicator("ml_oi_regime", "Open Interest Regime", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Open Interest feed unavailable", get_wr("ml_oi_regime"), regime_fit)
        prev_oi = oi_clean[max(0, len(oi_clean) - 4)]
        oi_delta = ((oi_clean[-1] - prev_oi) / max(prev_oi, 1e-9)) * 100.0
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
        return make_indicator("ml_oi_regime", "Open Interest Regime", "Quantitative & Statistical ML", oi_sig, oi_s, oi_delta, min(100.0, abs(oi_delta) * 40.0), f"{oi_lbl} (ΔP={p_delta:+.2f}%, ΔOI={oi_delta:+.2f}%)", get_wr("ml_oi_regime"), regime_fit)

    def _obi_dom() -> Dict[str, Any]:
        if not orderbook or not orderbook.bids or not orderbook.asks:
            return make_indicator("ml_obi_dom", "Orderbook Imbalance (OBI)", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: L2 orderbook depth missing", get_wr("ml_obi_dom"), regime_fit)
        b_vol = sum(safe_float(row[1], 0.0) for row in orderbook.bids[:20] if isinstance(row, (list, tuple)) and len(row) >= 2)
        a_vol = sum(safe_float(row[1], 0.0) for row in orderbook.asks[:20] if isinstance(row, (list, tuple)) and len(row) >= 2)
        if b_vol + a_vol <= 0:
            return make_indicator("ml_obi_dom", "Orderbook Imbalance (OBI)", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Empty orderbook quantities", get_wr("ml_obi_dom"), regime_fit)
        obi = (b_vol - a_vol) / max(b_vol + a_vol, 1e-9)
        sig_obi: SignalDirection = "BULLISH" if obi > 0.25 else "BEARISH" if obi < -0.25 else "NEUTRAL"
        return make_indicator("ml_obi_dom", "Orderbook Imbalance (OBI)", "Quantitative & Statistical ML", sig_obi, clip_unit(obi * 1.5), obi, min(100.0, abs(obi) * 140.0), f"Top-20 OBI={obi:+.3f} (Bid={b_vol:.1f}, Ask={a_vol:.1f})", get_wr("ml_obi_dom"), regime_fit)

    def _hawkes() -> Dict[str, Any]:
        if len(agg_trades) < 20:
            return make_indicator("ml_hawkes_intensity", "Hawkes Process Intensity λ(t)", "Quantitative & Statistical ML", "DATA_UNAVAILABLE", None, None, None, "DATA_UNAVAILABLE: Live AggTrades timestamps required", get_wr("ml_hawkes_intensity"), regime_fit)
        t_sec = np.array([safe_float(t.time, 0.0) / 1000.0 for t in agg_trades], dtype=float)
        t_end = float(np.max(t_sec))
        span = max(t_end - float(np.min(t_sec)), 1.0)
        mu_rate = len(agg_trades) / span
        beta_h = 1.0
        alpha_h = 0.55
        buy_dt = np.array([min(100.0, max(0.0, t_end - safe_float(t.time, 0.0) / 1000.0)) for t in agg_trades if not t.isBuyerMaker])
        sell_dt = np.array([min(100.0, max(0.0, t_end - safe_float(t.time, 0.0) / 1000.0)) for t in agg_trades if t.isBuyerMaker])
        lam_buy = mu_rate * 0.5 + float(np.sum(alpha_h * np.exp(-beta_h * buy_dt))) if len(buy_dt) else mu_rate * 0.5
        lam_sell = mu_rate * 0.5 + float(np.sum(alpha_h * np.exp(-beta_h * sell_dt))) if len(sell_dt) else mu_rate * 0.5
        lam_tot = lam_buy + lam_sell
        imb_h = (lam_buy - lam_sell) / max(lam_tot, 1e-9)
        sig_hk: SignalDirection = "BULLISH" if imb_h > 0.15 else "BEARISH" if imb_h < -0.15 else "NEUTRAL"
        return make_indicator("ml_hawkes_intensity", "Hawkes Process Intensity λ(t)", "Quantitative & Statistical ML", sig_hk, clip_unit(imb_h * 2.0), lam_tot, min(100.0, abs(imb_h) * 180.0), f"λ_tot={lam_tot:.2f}/s, Buy/Sell Skew={imb_h:+.2f}", get_wr("ml_hawkes_intensity"), regime_fit)

    specs = [
        ("ml_lorentzian_knn", "Lorentzian KNN Classifier", 45, _lorentzian),
        ("ml_kalman_filter", "Kalman Filter Trend", 8, _kalman),
        ("ml_hmm_regime", "Hidden Markov Model (3-State HMM)", 15, _hmm),
        ("ml_hurst_exponent", "Hurst Exponent (R/S)", 25, _hurst),
        ("ml_fractal_dim", "Fractal Dimension (FD)", 25, _fractal),
        ("ml_spectral_fft", "Spectral Cycle (FFT)", 16, _fft),
        ("ml_wavelet_mom", "Haar Wavelet Momentum", 8, _wavelet),
        ("ml_btc_beta", "Cross-Asset Beta vs BTC", 15, _btc_beta),
        ("ml_btc_dump_guard", "BTC Dump Guard Veto", 10, _btc_dump_guard),
        ("ml_spot_perp_basis", "Spot-Perp Basis Spread", 2, _spot_perp_basis),
        ("ml_funding_skew", "Funding Rate Z & Skew", 2, _funding_skew),
        ("ml_oi_regime", "Open Interest Regime", 4, _oi_regime),
        ("ml_obi_dom", "Orderbook Imbalance (OBI)", 2, _obi_dom),
        ("ml_hawkes_intensity", "Hawkes Process Intensity λ(t)", 2, _hawkes),
    ]
    for ind_id, name, min_b, fn in specs:
        results.append(safe_run_indicator(ind_id, name, "Quantitative & Statistical ML", min_b, n_len, get_wr, regime_fit, fn))

    # 65. Dynamic Hybrid Weighting Index (0.6*Hist_WR + 0.4*Regime_Fit)
    def _hybrid_weight() -> Dict[str, Any]:
        w_mean = float(np.mean([safe_float(x["dynamicWeight"], 0.5) for x in results])) if results else 0.5
        dir_scores = [safe_opt_float(x["score"]) for x in results if x.get("score") is not None]
        valid_scores = [s for s in dir_scores if s is not None]
        ml_consensus = float(np.mean(valid_scores)) if valid_scores else 0.0
        sig_hw: SignalDirection = "BULLISH" if ml_consensus > 0.12 else "BEARISH" if ml_consensus < -0.12 else "NEUTRAL"
        return make_indicator("ml_hybrid_weighting", "Dynamic Hybrid Weighting", "Quantitative & Statistical ML", sig_hw, clip_unit(ml_consensus), w_mean, regime_fit * 100.0, f"Mean DynamicWeight={w_mean:.3f} (0.6*WR + 0.4*RegimeFit={regime_fit:.2f})", get_wr("ml_hybrid_weighting"), regime_fit)

    results.append(safe_run_indicator("ml_hybrid_weighting", "Dynamic Hybrid Weighting", "Quantitative & Statistical ML", 2, n_len, get_wr, regime_fit, _hybrid_weight))

    return results, safe_float(hurst_h, 0.5), safe_float(regime_fit, 0.5), str(hmm_state_label)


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
    veto_modes: Optional[Dict[str, str]] = None,
    weight_multipliers: Optional[Dict[str, float]] = None,
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    df = sanitize_candles_df(candles_primary)
    if df is None or len(df) < 15:
        raise HTTPException(status_code=422, detail="At least 15 valid finite OHLCV candles are required")

    df_1h = sanitize_candles_df(candles_1h)
    if df_1h is not None and len(df_1h) < 20:
        df_1h = None
    df_4h = sanitize_candles_df(candles_4h)
    if df_4h is not None and len(df_4h) < 20:
        df_4h = None
    df_btc = sanitize_candles_df(btc_candles_primary)
    if df_btc is not None and len(df_btc) < 25:
        df_btc = None

    veto_map = veto_modes or {}
    mult_map = weight_multipliers or {}

    def get_wr(ind_id: str) -> float:
        return safe_float(historical_win_rates.get(ind_id, 0.55), 0.55)

    closes = clean_array(df["close"].to_numpy(dtype=float))
    hurst_pre, _ = compute_hurst_rs(closes)
    w_pre = min(14, len(df))
    tr1_s = safe_float(np.sum(true_range(df)[-w_pre:]), 0.0)
    r14 = max(safe_float(df["high"].tail(w_pre).max() - df["low"].tail(w_pre).min(), 1e-9), 1e-9)
    chop_pre = float(np.clip(100.0 * math.log10(max(tr1_s / r14, 1.0)) / math.log10(max(w_pre, 2)), 0.0, 100.0))
    regime_fit = float(np.clip(abs(hurst_pre - 0.5) * 1.4 + (1.0 - chop_pre / 100.0) * 0.5, 0.15, 1.0))

    c1 = compute_trend_12(df, get_wr, regime_fit)
    c2 = compute_oscillators_vol_14(df, get_wr, regime_fit)
    c3, poc_price = compute_volume_orderflow_12(df, agg_trades, get_wr, regime_fit)
    c4, chop14, order_blocks, fvg_zones = compute_smc_session_12(df, df_1h, df_4h, get_wr, regime_fit)
    c5, hurst_h, _, hmm_state = compute_ml_quant_15(
        df, df_btc, agg_trades, orderbook, oi_hist, funding_pct, spot_price, perp_price, chop14, get_wr
    )

    all_65 = c1 + c2 + c3 + c4 + c5
    for item in all_65:
        ind_id = item["id"]
        learned_mult = float(np.clip(safe_float(mult_map.get(ind_id, 1.0), 1.0), 0.45, 1.45))
        item["dynamicWeight"] = round(safe_float(item.get("dynamicWeight"), 0.5) * learned_mult, 4)
        item["weightMultiplier"] = round(learned_mult, 2)
        item["vetoMode"] = veto_map.get(ind_id, "HARD_VETO")

    active = [x for x in all_65 if x["status"] == "ACTIVE" and x["score"] is not None]
    unavailable = [x["id"] for x in all_65 if x["status"] != "ACTIVE"]

    w_sum = sum(safe_float(x["dynamicWeight"], 0.0) for x in active)
    weighted_score = (sum(safe_float(x["score"], 0.0) * safe_float(x["dynamicWeight"], 0.0) for x in active) / w_sum * 100.0) if w_sum > 0 else 0.0
    master_score = int(round(float(np.clip(safe_float(weighted_score, 0.0), -100.0, 100.0))))
    confidence_pct = round(min(100.0, abs(safe_float(weighted_score, 0.0))), 2)

    veto_reasons: List[str] = []
    soft_warnings: List[str] = []
    if chop14 > 61.8:
        msg = f"CHOP(14)={chop14:.1f} > 61.8 (Ranging)"
        if veto_map.get("smc_chop_14", "HARD_VETO") == "SOFT_WARNING":
            soft_warnings.append(f"[Soft-Warning] {msg}")
        else:
            veto_reasons.append(msg)
    btc_veto_item = next((x for x in all_65 if x["id"] == "ml_btc_dump_guard"), None)
    if btc_veto_item and btc_veto_item.get("meta", {}).get("veto"):
        if veto_map.get("ml_btc_dump_guard", "HARD_VETO") == "SOFT_WARNING":
            soft_warnings.append("[Soft-Warning] BTC Dump Guard caution")
        else:
            veto_reasons.append("BTC Dump Guard Veto Active")

    action = "STRONG BUY" if master_score >= 65 and not veto_reasons else "STRONG SELL" if master_score <= -65 and not veto_reasons else "NO TRADE / NEUTRAL"

    atr14 = wilder_atr(df, 14)
    last_atr = max(safe_float(atr14[-1], 1e-9), 1e-9)
    last_close = safe_float(closes[-1], 0.0)

    return sanitize_json_value({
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
        "softWarnings": soft_warnings,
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
    })


def map_cluster_category(cluster_name: str) -> str:
    c = (cluster_name or "").lower()
    if "trend" in c:
        return "Trend"
    if "oscillator" in c or "volatility" in c:
        return "Oscillators"
    if "volume" in c or "vpvr" in c or "orderflow" in c:
        return "Orderflow/VPVR"
    if "smc" in c or "price action" in c:
        return "SMC"
    return "Quant/ML"


def build_indicator_audit_explanation(
    ind_id: str,
    name: str,
    cluster: str,
    direction: str,
    outcome_is_tp: bool,
    is_failed: bool,
    e_score: float,
    h_score: float,
    e_signal: str,
    h_signal: str,
    e_note: str,
    regime: str,
    chop14: float,
    hurst_h: float,
) -> str:
    score_str = f"{e_score:+.2f}σ → {h_score:+.2f}σ"
    if is_failed:
        if outcome_is_tp:
            if ind_id in ("ml_btc_dump_guard", "smc_chop_14", "vol_mean_rev_z", "ml_funding_skew", "ml_oi_regime"):
                return f"False Veto Alert: Printed {e_signal} ({e_note}) against a profitable {direction} move. Veto threshold was too sensitive in {regime} (CHOP={chop14:.1f})."
            if ind_id.startswith("tr_"):
                return f"Lagging Trend Mismatch: Remained {e_signal} ({score_str}) at Entry because lagging MAs had not flipped yet before the {direction} expansion ({e_note})."
            if ind_id.startswith("osc_") or ind_id.startswith("vol_"):
                return f"Premature Counter-Signal: Flagged {e_signal} ({score_str}) calling exhaustion too early during a strong {direction} trend continuation ({e_note})."
            if ind_id.startswith("of_"):
                return f"Orderflow False Warning: Read {e_signal} ({score_str}) on temporary absorption/pullback despite underlying {direction} demand ({e_note})."
            return f"False Opposition at Entry: Scored {e_score:+.2f}σ ({e_signal}) opposing the winning {direction} setup ({e_note})."
        else:
            if ind_id.startswith("tr_"):
                return f"Bull/Bear Trap Confirmation: Issued {e_signal} ({score_str}) in {regime} (H={hurst_h:.2f}, CHOP={chop14:.1f}), failing to protect against HTF rejection ({e_note})."
            if ind_id.startswith("osc_") or ind_id.startswith("vol_"):
                return f"Momentum Exhaustion Miss: Confirmed {direction} entry at {e_score:+.2f}σ ({e_note}), then degraded to {h_score:+.2f}σ ({h_signal}) into SL."
            if ind_id.startswith("of_"):
                return f"Orderflow Fakeout: Short-term volume/VWAP spike ({e_note}) lacked sustained follow-through ({score_str}), fading straight into liquidity stops."
            if ind_id.startswith("smc_"):
                return f"Invalidated Structure Confirmation: {e_signal} setup ({e_note}) was swept/mitigated as stop-hunt pressure pushed score to {h_score:+.2f}σ."
            return f"False ML/Quant Conviction: Projected {e_signal} ({score_str}) despite unstable regime metrics (CHOP={chop14:.1f}, H={hurst_h:.2f}; {e_note})."
    else:
        if outcome_is_tp:
            if ind_id.startswith("tr_"):
                return f"Sustained Trend Capture: Aligned cleanly with {direction} ({score_str}) inside {regime} (H={hurst_h:.2f}), riding expansion cleanly ({e_note})."
            if ind_id.startswith("osc_") or ind_id.startswith("vol_"):
                return f"Optimal Momentum Entry: Timed {direction} acceleration cleanly at {e_score:+.2f}σ without overextension ({e_note})."
            if ind_id.startswith("of_"):
                return f"Institutional Flow Confirmation: Verified genuine {direction} participation ({score_str}; {e_note}) backing price expansion."
            if ind_id.startswith("smc_"):
                return f"High-Probability Liquidity/Structure Edge: Confirmed {direction} displacement ({e_note}) that held cleanly toward Take-Profit."
            return f"Accurate Quant Regime Edge: Model captured positive {direction} expectancy ({score_str}) with strong regime fit ({e_note})."
        else:
            if e_signal != h_signal and h_signal != "NEUTRAL":
                return f"Early Reversal Defense: Flipped from {e_signal} to {h_signal} ({score_str}) and flagged the adverse shift before SL sweep ({e_note})."
            return f"Accurate Veto / Warning: Refused confirming {direction} ({e_signal}, {score_str}) inside {regime} (CHOP={chop14:.1f}), warning of losing setup ({e_note})."


def build_bangla_mix_three_part_analysis(
    ind_id: str,
    name: str,
    direction: str,
    outcome: str,
    outcome_is_tp: bool,
    audit_group: str,
    is_data_unavailable: bool,
    is_veto_flag: bool,
    e_score: float,
    h_score: float,
    e_signal: str,
    h_signal: str,
    e_note: str,
    regime: str,
    chop14: float,
    hurst_h: float,
) -> Dict[str, str]:
    trade_sign = -1.0 if direction == "SHORT" else 1.0
    outcome_tag = f"{str(outcome or 'TP').upper()} Hit" if outcome_is_tp else "SL Hit"
    clean_note = e_note if e_note and e_note != "None" else f"{e_signal} ({e_score:+.2f}σ)"

    if is_data_unavailable:
        return {
            "whatHappened": f"Entry থেকে {outcome_tag} পর্যন্ত {name} ইনঅ্যাক্টিভ ({e_signal}) ছিল—প্রয়োজনীয় লাইভ মার্কেট ডাটা ({clean_note}) পাওয়া যায়নি।",
            "why": f"{name} গণনা করার জন্য পর্যাপ্ত লাইভ Orderbook, AggTrades, Open Interest বা Candle হিস্ট্রি ({clean_note}) উপস্থিত না থাকায় Zero-Mock নীতিতে এটি DATA_UNAVAILABLE রাখা হয়েছে।",
            "recommendedAction": f"ভবিষ্যতে {name} সচল রাখতে এক্সচেঞ্জ লাইভ ফিড কানেকশন নিশ্চিত করুন; ডাটা না থাকলে একে ট্রেড ডিসিশনে কাউন্ট করবেন না।",
        }

    if audit_group == "FAILED":
        if outcome_is_tp:
            return {
                "whatHappened": f"Entry সময়ে {name} এই উইনিং {direction} ট্রেডের বিপক্ষে {e_signal} ({e_score:+.2f}σ) ওয়ার্নিং বা বাধা দেখিয়েছিল ({clean_note}), কিন্তু প্রাইস রিভার্স না করে {outcome_tag} ({h_signal}, {h_score:+.2f}σ) করেছে।",
                "why": f"{regime} (CHOP={chop14:.1f}, H={hurst_h:.2f}) রিজিমে {name}-এর থ্রেশহোল্ড অতিরিক্ত কড়া থাকায় অথবা ল্যাগিং রিডিং ({clean_note})-এর কারণে আসল {direction} মুভের বিরুদ্ধে False Veto/Opposition তৈরি হয়েছিল।",
                "recommendedAction": (
                    f"{name}-এর Hard-Veto রুল শিথিল করে SOFT_WARNING মোডে সেট করুন যাতে শক্তিশালী ট্রেন্ড ট্রেড অকারণে ব্লক না হয়।"
                    if is_veto_flag
                    else f"{name}-এর Vote Weight কিছুটা কমিয়ে সফট ফিল্টার হিসেবে ব্যবহার করুন এবং HTF 1H/4H ট্রেন্ডকে অগ্রাধিকার দিন।"
                ),
            }

        why_text = f"Quant/ML মডেল ({clean_note}) অস্থিতিশীল রিজিমে (CHOP={chop14:.1f}, H={hurst_h:.2f}) ওভারকনফিডেন্ট {e_signal} ({e_score:+.2f}σ) কনভিকশন দিয়েছিল।"
        action_text = f"{name}-এর Vote Weight কমিয়ে 1x–2x করুন এবং CHOP > 60 রিজিমে এর কনফার্মেশন স্কোর ডাউনওয়েট করুন।"

        if ind_id in ("osc_rsi_14", "osc_stoch_rsi", "osc_mfi_14", "osc_cci_20", "osc_williams_r", "osc_ultimate"):
            why_text = f"Exhaustion উপেক্ষা করে {clean_note} জোনে দেরিতে Momentum চেজ করেছে; এন্ট্রির পর বাই/সেল চাপ শেষ হয়ে প্রাইস রিভার্স করে {h_score:+.2f}σ-এ নেমে SL Sweep করেছে।"
            action_text = (
                "Oversold জোনে (যেমন RSI < 32 বা CCI < -120) নতুন BEARISH এন্ট্রি না ধরে OVERSOLD_VETO সেট করুন।"
                if direction == "SHORT"
                else "Overbought জোনে (যেমন RSI > 68 বা CCI > +120) নতুন BULLISH এন্ট্রি না ধরে OVERBOUGHT_VETO সেট করুন।"
            )
        elif ind_id == "vol_mean_rev_z" or ind_id.startswith("vol_"):
            why_text = f"প্রাইস ইতিমধ্যে {e_score:+.2f}σ এক্সট্রিমে প্রসারিত থাকা সত্ত্বেও ({clean_note}) Mean-Reversion বা Volatility ঝুঁকি না ধরে Trap-এ এন্ট্রি কনফার্ম করেছিল।"
            action_text = "Z-Score Anti-Chase ব্লক ±1.5σ-তে টাইট করুন এবং Volatility Squeeze/Band এক্সট্রিমে নতুন এন্ট্রি WAIT_PULLBACK হিসেবে আটকান।"
        elif ind_id == "tr_adx":
            why_text = f"দুর্বল বা সাইডওয়েজ ট্রেন্ডের ({clean_note}, CHOP={chop14:.1f}) মধ্যেও {e_signal} সিগন্যাল দিয়েছিল, ফলে ট্রেন্ড সাসটেইন না করে SL Hit হয়েছে।"
            action_text = "ADX থ্রেশহোল্ড 20 থেকে বাড়িয়ে 25 করুন এবং ADX < 25 হলে সব ট্রেন্ড-ফলোয়িং সিগন্যাল BLOCK করুন।"
        elif ind_id.startswith("tr_"):
            why_text = f"Smoothing পিরিয়ড ল্যাগিং থাকায় {regime} (H={hurst_h:.2f}, CHOP={chop14:.1f}) মার্কেটে HTF রিজেকশন দেরিতে ধরেছে এবং Bull/Bear Trap-এ {e_signal} কনফার্ম করেছে ({clean_note})।"
            action_text = f"{name}-এর Vote Weight 1x–2x এ কমিয়ে আনুন এবং HTF (1H + 4H) স্ট্রিক্ট Alignment ছাড়া এন্ট্রি এলাউ করবেন না।"
        elif ind_id.startswith("of_"):
            why_text = f"Entry-তে ভলিউম/Orderflow ইম্পালস ({clean_note}) দেখালেও তাতে প্রকৃত প্রাতিষ্ঠানিক ফলো-থ্রু ছিল না—ক্লাইম্যাক্স বা Fakeout ভলিউমে লিকুইডিটি স্টপ হান্ট হয়েছে।"
            action_text = "Volume Spike কনফার্মেশন ফিল্টার ন্যূনতম 1.6x–1.8x SMA20-এ টাইট করুন এবং CVD/VWAP ডাইভার্জেন্স চেক যোগ করুন।"
        elif ind_id.startswith("smc_"):
            why_text = f"SMC স্ট্রাকচার বা জোন ({clean_note}) আসল ডিসপ্লেসমেন্ট ধরে রাখতে পারেনি; বিপরীত লিকুইডিটি সুইপে {e_signal} থেকে ভেঙে {h_signal} ({h_score:+.2f}σ) হয়েছে।"
            action_text = "SMC জোন ক্যান্ডেল ক্লোজ দিয়ে ব্রেক না হওয়া পর্যন্ত এন্ট্রি নেবেন না এবং CHOP > 61.8 হলে CHOPPER_VETO সক্রিয় রাখুন।"

        return {
            "whatHappened": f"Entry সময়ে {name} {e_signal} ({e_score:+.2f}σ) সিগন্যাল দিয়ে {direction} ট্রেড কনফার্ম করেছিল ({clean_note}), কিন্তু পরে প্রাইস রিভার্স করে {h_signal} ({h_score:+.2f}σ) হয়ে SL Hit করেছে।",
            "why": why_text,
            "recommendedAction": action_text,
        }

    if audit_group == "WARNED":
        if outcome_is_tp:
            return {
                "whatHappened": f"Entry সময়ে {name} সঠিকভাবে {direction} দিকে {e_signal} ({e_score:+.2f}σ) কনফার্মেশন দিয়েছিল ({clean_note}) এবং {outcome_tag} পর্যন্ত ({h_signal}, {h_score:+.2f}σ) শক্তিশালী এজ ধরে রেখেছে।",
                "why": f"{regime} (H={hurst_h:.2f}, CHOP={chop14:.1f}) রিজিমে ইন্ডিকেটরটির সিগন্যাল ({clean_note}) প্রকৃত মার্কেট মোমেন্টাম ও প্রাতিষ্ঠানিক ফ্লোর সাথে নির্ভুলভাবে সামঞ্জস্যপূর্ণ ছিল।",
                "recommendedAction": "বর্তমান সেটিংস ঠিক আছে — সঠিকভাবে উইনিং ট্রেড কনফার্ম করেছে; চাইলে এর Vote Weight 4x–5x এ বুস্ট রাখতে পারেন।",
            }

        warn_why = f"Entry-র আগেই {name} এই {direction} ডিরেকশনের বিপরীতে Exhaustion, Divergence অথবা দুর্বল স্ট্রেংথ ({clean_note}) শনাক্ত করে ট্রেডের বিপক্ষে ওয়ার্নিং দিয়েছিল।"
        if e_signal != h_signal and h_signal != "NEUTRAL" and h_score * trade_sign <= -0.15:
            warn_why = f"Entry-র পরপরই {name} দুর্বল মোমেন্টাম ও রিভার্সাল চাপ ধরে {e_signal} থেকে দ্রুত {h_signal} ({h_score:+.2f}σ)-এ ফ্লিপ করে লসের আগে আগাম সতর্ক করেছিল ({clean_note})।"
        elif ind_id in ("ml_btc_dump_guard", "ml_btc_beta"):
            warn_why = f"Entry-র আগেই BTC Correlation Drag ও Macro দুর্বলতা ({clean_note}) শনাক্ত করে অল্টকয়েন/পেয়ারটির ঝুঁকিপূর্ণ মুভের বিপক্ষে ওয়ার্নিং দিয়েছিল।"
        elif ind_id in ("smc_chop_14", "tr_adx"):
            warn_why = f"মার্কেটে পর্যাপ্ত ট্রেন্ড শক্তি না থাকায় (CHOP={chop14:.1f}, H={hurst_h:.2f}; {clean_note}) সাইডওয়েজ/চপ ঝুঁকির বিপক্ষে আগে থেকেই সতর্ক করেছিল।"

        return {
            "whatHappened": f"Entry সময়েই এই ইন্ডিকেটরটি ট্রেডের বিপক্ষে ওয়ার্নিং দিয়েছিল ({e_signal}, {e_score:+.2f}σ; {clean_note}), যা পরে SL Hit ({h_signal}, {h_score:+.2f}σ) হওয়ার মাধ্যমে সঠিক প্রমাণিত হয়েছে।",
            "why": warn_why,
            "recommendedAction": "এই ইন্ডিকেটরের Veto Weight বাড়িয়ে দিন যাতে ভবিষ্যতে এটি ওয়ার্নিং দিলে ঝুঁকিপূর্ণ ট্রেড সরাসরি ব্লক হয়।",
        }

    return {
        "whatHappened": f"Entry ({e_signal}, {e_score:+.2f}σ) থেকে {outcome_tag} ({h_signal}, {h_score:+.2f}σ) পর্যন্ত এটি NEUTRAL বা সাইডওয়েজ অবস্থায় ছিল, কোনো শক্তিশালী ডিরেকশন দেয়নি ({clean_note})।",
        "why": f"মার্কেটে তখন পর্যাপ্ত দিকনির্দেশক Momentum ছিল না অথবা রিডিংটি ({clean_note}) থ্রেশহোল্ড ব্যান্ড/ইচিমোকু ক্লাউডের ভেতরে অবস্থান করছিল (CHOP={chop14:.1f}, H={hurst_h:.2f})।",
        "recommendedAction": "একে একক এন্ট্রি কনফার্মেশন হিসেবে ব্যবহার না করে শুধুমাত্র সেকেন্ডারি ট্রেন্ড বা সাইডওয়েজ ফিল্টার হিসেবে রাখুন।",
    }


# ---------------------------------------------------------------------------
# FastAPI Application & Exception Handlers
# ---------------------------------------------------------------------------

app = FastAPI(title="Asraful Crypto Signal — 65-Indicator Quant Engine", version="2.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=500,
        content={
            "ok": False,
            "error": str(exc),
            "errorType": type(exc).__name__,
            "traceback": traceback.format_exc(),
        },
    )


@app.get("/healthz")
def healthz() -> Dict[str, Any]:
    return {
        "ok": True,
        "engine": "python-fastapi-quant65",
        "version": "2.1.0",
        "hmmlearn": HAS_HMMLEARN,
        "timestamp": int(time.time() * 1000),
    }


@app.post("/evaluate")
def evaluate_endpoint(payload: MarketEvaluationPayload) -> JSONResponse:
    try:
        oi_clean = [x for x in (safe_opt_float(v) for v in (payload.open_interest_history or [])) if x is not None]
        fund_clean = [x for x in (safe_opt_float(v) for v in (payload.funding_rates_pct or [])) if x is not None]
        result = evaluate_all_65(
            symbol=(payload.symbol or "BTCUSDT").upper(),
            timeframe=payload.timeframe or "15m",
            candles_primary=payload.candles_primary or [],
            candles_1h=payload.candles_1h or [],
            candles_4h=payload.candles_4h or [],
            btc_candles_primary=payload.btc_candles_primary or [],
            agg_trades=payload.agg_trades or [],
            orderbook=payload.orderbook,
            oi_hist=oi_clean,
            funding_pct=fund_clean,
            spot_price=payload.spot_price,
            perp_price=payload.perp_price,
            historical_win_rates=payload.historical_win_rates or {},
            veto_modes=payload.veto_modes or {},
            weight_multipliers=payload.weight_multipliers or {},
        )
        return JSONResponse(status_code=200, content=sanitize_json_value(result))
    except HTTPException:
        raise
    except Exception as exc:
        return JSONResponse(
            status_code=500,
            content={
                "ok": False,
                "endpoint": "/evaluate",
                "error": str(exc),
                "errorType": type(exc).__name__,
                "traceback": traceback.format_exc(),
            },
        )


@app.post("/post-mortem")
def post_mortem_endpoint(payload: PostMortemPayload) -> JSONResponse:
    try:
        prim = payload.candles_primary or []
        if len(prim) < 15:
            raise HTTPException(status_code=422, detail="At least 15 candles_primary bars required")

        entry_ts = safe_float(payload.entry_timestamp, 0.0)
        hit_ts = safe_float(payload.hit_timestamp, 0.0)

        entry_bars = [c for c in prim if safe_float(c.openTime, 0.0) <= entry_ts] if entry_ts > 0 else []
        hit_bars = [c for c in prim if safe_float(c.openTime, 0.0) <= hit_ts] if hit_ts > 0 else []

        if len(entry_bars) < 25:
            entry_bars = prim[:max(25, len(prim) // 2)]
        if len(hit_bars) < 25:
            hit_bars = prim

        c1h = payload.candles_1h or []
        c4h = payload.candles_4h or []
        btc_prim = payload.btc_candles_primary or []
        aggs = payload.agg_trades or []

        entry_1h = ([c for c in c1h if safe_float(c.openTime, 0.0) <= entry_ts] if entry_ts > 0 else []) or c1h
        hit_1h = ([c for c in c1h if safe_float(c.openTime, 0.0) <= hit_ts] if hit_ts > 0 else []) or c1h
        entry_4h = ([c for c in c4h if safe_float(c.openTime, 0.0) <= entry_ts] if entry_ts > 0 else []) or c4h
        hit_4h = ([c for c in c4h if safe_float(c.openTime, 0.0) <= hit_ts] if hit_ts > 0 else []) or c4h
        entry_btc = ([c for c in btc_prim if safe_float(c.openTime, 0.0) <= entry_ts] if entry_ts > 0 else []) or btc_prim
        hit_btc = ([c for c in btc_prim if safe_float(c.openTime, 0.0) <= hit_ts] if hit_ts > 0 else []) or btc_prim

        oi_clean = [x for x in (safe_opt_float(v) for v in (payload.open_interest_history or [])) if x is not None]
        fund_clean = [x for x in (safe_opt_float(v) for v in (payload.funding_rates_pct or [])) if x is not None]
        hist_wr = payload.historical_win_rates or {}
        veto_modes = payload.veto_modes or {}
        weight_multipliers = payload.weight_multipliers or {}
        sym = (payload.symbol or "BTCUSDT").upper()
        tf = payload.timeframe or "15m"

        entry_eval = evaluate_all_65(
            symbol=sym,
            timeframe=tf,
            candles_primary=entry_bars,
            candles_1h=entry_1h,
            candles_4h=entry_4h,
            btc_candles_primary=entry_btc,
            agg_trades=[t for t in aggs if safe_float(t.time, 0.0) <= entry_ts] if entry_ts > 0 else aggs,
            orderbook=payload.orderbook,
            oi_hist=oi_clean,
            funding_pct=fund_clean,
            spot_price=payload.spot_price,
            perp_price=payload.perp_price,
            historical_win_rates=hist_wr,
            veto_modes=veto_modes,
            weight_multipliers=weight_multipliers,
        )

        hit_eval = evaluate_all_65(
            symbol=sym,
            timeframe=tf,
            candles_primary=hit_bars,
            candles_1h=hit_1h,
            candles_4h=hit_4h,
            btc_candles_primary=hit_btc,
            agg_trades=[t for t in aggs if safe_float(t.time, 0.0) <= hit_ts] if hit_ts > 0 else aggs,
            orderbook=payload.orderbook,
            oi_hist=oi_clean,
            funding_pct=fund_clean,
            spot_price=payload.spot_price,
            perp_price=payload.perp_price,
            historical_win_rates=hist_wr,
            veto_modes=veto_modes,
            weight_multipliers=weight_multipliers,
        )

        dir_norm = (payload.direction or "LONG").upper()
        trade_sign = -1.0 if dir_norm == "SHORT" else 1.0
        outcome_norm = (payload.outcome or "SL").upper()
        outcome_is_tp = outcome_norm.startswith("TP")
        entry_regime = str(entry_eval["regime"].get("hmmState", "CHOP"))
        chop_entry = safe_float(entry_eval["regime"].get("chop14"), 50.0)
        hurst_entry = safe_float(entry_eval["regime"].get("hurstH"), 0.5)

        entry_map = {x["id"]: x for x in entry_eval["indicators"]}
        hit_map = {x["id"]: x for x in hit_eval["indicators"]}

        misleading: List[Dict[str, Any]] = []
        failed_indicators: List[Dict[str, Any]] = []
        succeeded_indicators: List[Dict[str, Any]] = []
        neutral_indicators: List[Dict[str, Any]] = []
        all_indicators: List[Dict[str, Any]] = []
        flipped_at_hit: List[Dict[str, Any]] = []

        for ind_id, e_ind in entry_map.items():
            h_ind = hit_map.get(ind_id)
            is_unavailable = e_ind.get("status") != "ACTIVE"
            e_score = safe_float(e_ind.get("score"), 0.0)
            h_score = safe_float(h_ind.get("score") if h_ind else None, 0.0)
            e_signal = str(e_ind.get("signal", "DATA_UNAVAILABLE" if is_unavailable else "NEUTRAL"))
            h_signal = str(h_ind.get("signal", e_signal)) if h_ind else e_signal
            aligned_at_entry = e_score * trade_sign
            category = map_cluster_category(str(e_ind.get("cluster", "")))

            if (not is_unavailable) and h_ind and h_ind.get("status") == "ACTIVE":
                if (aligned_at_entry > 0 and h_score * trade_sign < 0) or (e_signal != h_signal and h_signal != "NEUTRAL"):
                    flipped_at_hit.append({
                        "indicatorId": ind_id,
                        "name": e_ind["name"],
                        "entrySignal": e_signal,
                        "hitSignal": h_signal,
                        "deltaScore": round(h_score - e_score, 4),
                    })

            is_veto_flag = bool(e_ind.get("meta", {}).get("veto") or e_ind.get("meta", {}).get("overextended") or (ind_id == "smc_chop_14" and chop_entry > 61.8))

            audit_group = "NEUTRAL"
            failure_mode: Optional[str] = None
            audit_status_label = "Data Unavailable" if is_unavailable else "Neutral / Sideways"

            if not is_unavailable:
                if outcome_is_tp:
                    if aligned_at_entry < -0.10 or is_veto_flag:
                        audit_group = "FAILED"
                        failure_mode = "FALSE_VETO" if is_veto_flag else "FALSE_OPPOSITION"
                        audit_status_label = "False Veto" if is_veto_flag else "False Opposition"
                    elif aligned_at_entry >= 0.10:
                        audit_group = "WARNED"
                        audit_status_label = "Confirmed / Winning"
                else:
                    if aligned_at_entry > 0.10:
                        audit_group = "FAILED"
                        failure_mode = "FALSE_CONFIRMATION"
                        audit_status_label = "False / Misleading"
                    elif aligned_at_entry <= -0.10 or (e_signal != h_signal and h_score * trade_sign <= -0.15) or is_veto_flag:
                        audit_group = "WARNED"
                        audit_status_label = "Warned Against Trade"

            tri = build_bangla_mix_three_part_analysis(
                ind_id, e_ind["name"], dir_norm, outcome_norm, outcome_is_tp,
                audit_group, is_unavailable, is_veto_flag, e_score, h_score,
                e_signal, h_signal, str(e_ind.get("note", "")),
                entry_regime, chop_entry, hurst_entry,
            )

            explanation = tri["whatHappened"] if is_unavailable else build_indicator_audit_explanation(
                ind_id, e_ind["name"], e_ind["cluster"], dir_norm, outcome_is_tp,
                audit_group == "FAILED", e_score, h_score, e_signal, h_signal,
                str(e_ind.get("note", "")), entry_regime, chop_entry, hurst_entry,
            )

            item: Dict[str, Any] = {
                "indicatorId": ind_id,
                "name": e_ind["name"],
                "cluster": e_ind["cluster"],
                "category": category,
                "auditGroup": audit_group,
                "auditStatusLabel": audit_status_label,
                "entryScore": round(e_score, 4),
                "hitScore": round(h_score, 4),
                "entrySignal": e_signal,
                "hitSignal": h_signal,
                "deltaScore": round(h_score - e_score, 4),
                "explanation": explanation,
                "whatHappened": tri["whatHappened"],
                "why": tri["why"],
                "recommendedAction": tri["recommendedAction"],
                "note": e_ind.get("note", ""),
            }
            if failure_mode:
                item["failureMode"] = failure_mode

            all_indicators.append(item)
            if audit_group == "FAILED":
                failed_indicators.append(item)
                if not outcome_is_tp:
                    misleading.append(item)
            elif audit_group == "WARNED":
                succeeded_indicators.append(item)
            else:
                neutral_indicators.append(item)

        misleading.sort(key=lambda x: x["entryScore"] * trade_sign, reverse=True)
        failed_indicators.sort(key=lambda x: abs(x["entryScore"]), reverse=True)
        succeeded_indicators.sort(key=lambda x: abs(x["entryScore"]), reverse=True)
        neutral_indicators.sort(key=lambda x: (1 if x["entrySignal"] == "DATA_UNAVAILABLE" else 0, -abs(x["entryScore"])))

        out = {
            "symbol": sym,
            "direction": dir_norm,
            "outcome": outcome_norm,
            "entryTimestamp": int(safe_float(entry_bars[-1].openTime, 0.0)),
            "hitTimestamp": int(safe_float(hit_bars[-1].openTime, 0.0)),
            "entryCandlesCount": len(entry_bars),
            "hitCandlesCount": len(hit_bars),
            "entryMasterScore": entry_eval["masterScore"],
            "hitMasterScore": hit_eval["masterScore"],
            "entryRegime": entry_eval["regime"],
            "hitRegime": hit_eval["regime"],
            "orderBlocksAtHit": hit_eval["orderBlocks"],
            "fvgZonesAtHit": hit_eval["fvgZones"],
            "misleadingIndicators": misleading[:12],
            "failedIndicators": failed_indicators,
            "succeededIndicators": succeeded_indicators,
            "neutralIndicators": neutral_indicators,
            "allIndicators": all_indicators,
            "flippedAtHit": flipped_at_hit[:16],
            "entryAudit": entry_eval,
            "hitAudit": hit_eval,
        }
        return JSONResponse(status_code=200, content=sanitize_json_value(out))
    except HTTPException:
        raise
    except Exception as exc:
        return JSONResponse(
            status_code=500,
            content={
                "ok": False,
                "endpoint": "/post-mortem",
                "error": str(exc),
                "errorType": type(exc).__name__,
                "traceback": traceback.format_exc(),
            },
        )


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("PYTHON_WORKER_PORT", "8000"))
    uvicorn.run(app, host="0.0.0.0", port=port)
