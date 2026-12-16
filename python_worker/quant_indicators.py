"""
Asraful Crypto Signal — Institutional Quantitative Indicators Engine (NumPy/Pandas)
Implements 6 pro-level mathematical indicators normalized to [-1.0, +1.0].
"""

from __future__ import annotations

import math
from dataclasses import dataclass, asdict
from typing import Dict, List, Optional, Tuple
import numpy as np
import pandas as pd


def clip_unit(val: float) -> float:
    if not math.isfinite(val):
        return 0.0
    return float(max(-1.0, min(1.0, val)))


def zscore_normalize(series: np.ndarray, window: int = 50) -> Tuple[float, float, float, float]:
    """Return (raw_last, mean, std, clipped_z_unit) in [-1.0, +1.0]."""
    arr = np.asarray(series, dtype=np.float64)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return 0.0, 0.0, 0.0, 0.0
    tail = arr[-window:] if arr.size > window else arr
    raw_last = float(tail[-1])
    mu = float(np.mean(tail))
    sigma = float(np.std(tail))
    z = (raw_last - mu) / sigma if sigma > 1e-9 else 0.0
    # Divide by 2.0 so +/- 2 sigma maps cleanly to +/- 1.0 unit scale
    return raw_last, mu, sigma, clip_unit(z / 2.0)


@dataclass
class IndicatorOutput:
    id: str
    name: str
    raw_value: float
    mean: float
    std_dev: float
    z_score: float  # Standardized [-1.0, +1.0]
    signal_label: str  # BULLISH | BEARISH | NEUTRAL
    note: str

    def to_dict(self) -> Dict:
        return asdict(self)


def compute_order_book_imbalance(
    bids: List[Tuple[float, float]],
    asks: List[Tuple[float, float]],
) -> Tuple[float, float, float, IndicatorOutput]:
    """
    1. Order Book Imbalance (OBI / DOM Pressure):
       OBI = (sum(V_bid) - sum(V_ask)) / (sum(V_bid) + sum(V_ask)) over top-20 depth.
       OBI > +0.35 -> strong institutional buy-wall support
       OBI < -0.35 -> heavy sell-wall resistance
    """
    bid_vol = float(sum(float(q) for _, q in bids[:20])) if bids else 0.0
    ask_vol = float(sum(float(q) for _, q in asks[:20])) if asks else 0.0
    denom = bid_vol + ask_vol
    obi = (bid_vol - ask_vol) / denom if denom > 1e-9 else 0.0
    z_unit = clip_unit(obi / 0.5)  # +/-0.50 OBI -> +/-1.0
    label = "BULLISH" if obi > 0.35 else "BEARISH" if obi < -0.35 else "NEUTRAL"
    note = (
        f"Buy-wall DOM ({obi:+.3f} > +0.35)"
        if obi > 0.35
        else f"Sell-wall DOM ({obi:+.3f} < -0.35)"
        if obi < -0.35
        else f"Balanced DOM ({obi:+.3f})"
    )
    return obi, bid_vol, ask_vol, IndicatorOutput(
        id="obi-dom",
        name="Order Book Imbalance (OBI Top-20)",
        raw_value=round(obi, 4),
        mean=0.0,
        std_dev=0.35,
        z_score=round(z_unit, 4),
        signal_label=label,
        note=note,
    )


def compute_anchored_vwap(df: pd.DataFrame) -> Tuple[Dict, IndicatorOutput]:
    """
    2. Anchored VWAP (AVWAP) + +/-2 sigma Standard Deviation Bands:
       Anchor VWAP from the most recent major swing high/low pivot in rolling 96 bars.
       AVWAP = sum(P_i * V_i) / sum(V_i)
    """
    if len(df) < 15:
        last_c = float(df["close"].iloc[-1]) if len(df) else 0.0
        meta = {
            "avwap": last_c,
            "upper_2sigma": last_c * 1.02,
            "lower_2sigma": last_c * 0.98,
            "anchor_type": "CLOSE",
            "anchor_price": last_c,
        }
        return meta, IndicatorOutput("avwap-2sigma", "Anchored VWAP (±2σ)", 0.0, 0.0, 1.0, 0.0, "NEUTRAL", "Insufficient bars")

    window = df.iloc[-96:].reset_index(drop=True)
    hi_idx = int(window["high"].idxmax())
    lo_idx = int(window["low"].idxmin())
    anchor_idx = max(hi_idx, lo_idx)
    anchor_type = "SWING_HIGH" if hi_idx >= lo_idx else "SWING_LOW"
    anchor_price = float(window["high"].iloc[anchor_idx] if anchor_type == "SWING_HIGH" else window["low"].iloc[anchor_idx])

    anchored = window.iloc[anchor_idx:]
    typical = (anchored["high"] + anchored["low"] + anchored["close"]) / 3.0
    vols = np.maximum(anchored["volume"].to_numpy(dtype=np.float64), 1e-9)
    tp_arr = typical.to_numpy(dtype=np.float64)

    cum_pv = np.cumsum(tp_arr * vols)
    cum_v = np.cumsum(vols)
    avwap_series = cum_pv / np.maximum(cum_v, 1e-9)
    avwap = float(avwap_series[-1])

    sq_diff = vols * ((tp_arr - avwap_series) ** 2)
    vw_var = float(np.sum(sq_diff) / np.maximum(np.sum(vols), 1e-9))
    vw_std = math.sqrt(max(0.0, vw_var))
    upper_2s = avwap + 2.0 * vw_std
    lower_2s = max(0.0, avwap - 2.0 * vw_std)

    last_close = float(df["close"].iloc[-1])
    last_low = float(df["low"].iloc[-1])
    last_high = float(df["high"].iloc[-1])

    sigma_dist = (last_close - avwap) / max(vw_std, last_close * 0.002)
    # Bounce near AVWAP / -2sigma is bullish; rejection at +2sigma is mean-reversion bearish
    if last_close >= avwap and last_low <= avwap * 1.003:
        z_unit = clip_unit(0.75)
        label = "BULLISH"
        note = f"Institutional bounce off {anchor_type} AVWAP (${avwap:.4g})"
    elif last_close <= avwap and last_high >= avwap * 0.997:
        z_unit = clip_unit(-0.75)
        label = "BEARISH"
        note = f"Rejection at {anchor_type} AVWAP (${avwap:.4g})"
    elif last_close > upper_2s:
        z_unit = clip_unit(-0.85)
        label = "BEARISH"
        note = f"Overextended above AVWAP +2σ (${upper_2s:.4g})"
    elif last_close < lower_2s:
        z_unit = clip_unit(0.85)
        label = "BULLISH"
        note = f"Mean-reversion stretch below AVWAP -2σ (${lower_2s:.4g})"
    else:
        z_unit = clip_unit(sigma_dist / 2.0)
        label = "BULLISH" if z_unit >= 0.2 else "BEARISH" if z_unit <= -0.2 else "NEUTRAL"
        note = f"{sigma_dist:+.2f}σ vs {anchor_type} AVWAP (${avwap:.4g})"

    meta = {
        "avwap": round(avwap, 6),
        "upper_2sigma": round(upper_2s, 6),
        "lower_2sigma": round(lower_2s, 6),
        "anchor_type": anchor_type,
        "anchor_price": round(anchor_price, 6),
        "sigma_distance": round(sigma_dist, 3),
    }
    return meta, IndicatorOutput(
        id="avwap-2sigma",
        name="Anchored VWAP (±2σ)",
        raw_value=round(sigma_dist, 4),
        mean=round(avwap, 6),
        std_dev=round(vw_std, 6),
        z_score=round(z_unit, 4),
        signal_label=label,
        note=note,
    )


def compute_oi_delta_squeeze(
    price_delta_pct: float,
    oi_delta_pct: Optional[float],
    bybit_oi_delta_pct: Optional[float] = None,
) -> Tuple[Dict, IndicatorOutput]:
    """
    3. Open Interest (OI) Delta & Liquidation Squeeze Detector:
       DeltaOI% = ((OI_t - OI_{t-1}) / OI_{t-1}) * 100
       Price up + OI up -> Genuine long buildup (Bullish)
       Price up + OI down -> Short-squeeze / liquidation pump -> VETO BUY
    """
    if oi_delta_pct is None:
        meta = {
            "oi_delta_pct": None,
            "bybit_oi_delta_pct": bybit_oi_delta_pct,
            "regime": "NEUTRAL",
            "blocks_buy": False,
            "blocks_sell": False,
        }
        return meta, IndicatorOutput("oi-delta", "OI Delta & Squeeze", 0.0, 0.0, 1.0, 0.0, "NEUTRAL", "OI feed pending")

    combined_oi_delta = (
        0.7 * oi_delta_pct + 0.3 * bybit_oi_delta_pct
        if bybit_oi_delta_pct is not None
        else oi_delta_pct
    )

    blocks_buy = False
    blocks_sell = False
    regime = "NEUTRAL"
    z_unit = clip_unit(combined_oi_delta / 2.5)
    label = "NEUTRAL"

    if price_delta_pct >= 0.25 and combined_oi_delta >= 0.35:
        regime = "VALIDATED_LONG_BUILDUP"
        z_unit = clip_unit(min(1.0, 0.45 + combined_oi_delta / 3.0))
        label = "BULLISH"
        note = f"Price +{price_delta_pct:.2f}% + OI +{combined_oi_delta:.2f}% genuine buildup"
    elif price_delta_pct >= 0.30 and combined_oi_delta <= -0.30:
        regime = "SHORT_SQUEEZE_TRAP"
        blocks_buy = True
        z_unit = clip_unit(-0.70)
        label = "BEARISH"
        note = f"Short-squeeze pump: Price +{price_delta_pct:.2f}% while OI {combined_oi_delta:.2f}% (VETO BUY)"
    elif price_delta_pct <= -0.25 and combined_oi_delta >= 0.35:
        regime = "VALIDATED_SHORT_BUILDUP"
        z_unit = clip_unit(-min(1.0, 0.45 + combined_oi_delta / 3.0))
        label = "BEARISH"
        note = f"Price {price_delta_pct:.2f}% + OI +{combined_oi_delta:.2f}% short buildup"
    elif price_delta_pct <= -0.30 and combined_oi_delta <= -0.30:
        regime = "LONG_LIQUIDATION_FLUSH"
        blocks_sell = True
        z_unit = clip_unit(0.65)
        label = "BULLISH"
        note = f"Long liquidation flush: Price {price_delta_pct:.2f}% while OI {combined_oi_delta:.2f}% (VETO SELL)"
    else:
        note = f"OI Delta {combined_oi_delta:+.2f}% | Price {price_delta_pct:+.2f}%"

    meta = {
        "oi_delta_pct": round(oi_delta_pct, 3),
        "bybit_oi_delta_pct": round(bybit_oi_delta_pct, 3) if bybit_oi_delta_pct is not None else None,
        "combined_oi_delta_pct": round(combined_oi_delta, 3),
        "price_delta_pct": round(price_delta_pct, 3),
        "regime": regime,
        "blocks_buy": blocks_buy,
        "blocks_sell": blocks_sell,
    }
    return meta, IndicatorOutput(
        id="oi-delta",
        name="OI Delta & Squeeze Detector",
        raw_value=round(combined_oi_delta, 4),
        mean=0.0,
        std_dev=2.5,
        z_score=round(z_unit, 4),
        signal_label=label,
        note=note,
    )


def compute_funding_zscore(funding_rates_pct: List[float]) -> Tuple[Dict, IndicatorOutput]:
    """
    4. Funding Rate Z-Score (Crowd Sentiment Trap):
       Z_funding = (F_current - mu_F) / sigma_F over 30 intervals.
       Z > +2.0 -> suppress BUY; Z < -2.0 -> suppress SELL.
    """
    if not funding_rates_pct:
        meta = {"latest_rate_pct": None, "z_score": 0.0, "blocks_buy": False, "blocks_sell": False}
        return meta, IndicatorOutput("funding-z", "Funding Rate Z-Score", 0.0, 0.0, 1.0, 0.0, "NEUTRAL", "Funding feed pending")

    arr = np.asarray(funding_rates_pct[-30:], dtype=np.float64)
    current = float(arr[-1])
    mu_f = float(np.mean(arr))
    sigma_f = float(np.std(arr))
    z_funding = (current - mu_f) / sigma_f if sigma_f > 1e-6 else 0.0

    blocks_buy = z_funding > 2.0
    blocks_sell = z_funding < -2.0
    # Contrarian trap score: extreme positive funding -> bearish trap (-1); extreme negative -> short squeeze (+1)
    z_unit = clip_unit(-z_funding / 2.5)
    label = "BEARISH" if blocks_buy else "BULLISH" if blocks_sell else "NEUTRAL"
    note = (
        f"Crowded Long Trap (Z={z_funding:+.2f} > +2.0 — VETO BUY)"
        if blocks_buy
        else f"Crowded Short Trap (Z={z_funding:+.2f} < -2.0 — VETO SELL)"
        if blocks_sell
        else f"Funding {current:+.4f}% (Z={z_funding:+.2f})"
    )

    meta = {
        "latest_rate_pct": round(current, 5),
        "mean_rate_pct": round(mu_f, 5),
        "std_dev_pct": round(sigma_f, 5),
        "z_score": round(z_funding, 3),
        "blocks_buy": blocks_buy,
        "blocks_sell": blocks_sell,
    }
    return meta, IndicatorOutput(
        id="funding-z",
        name="Funding Rate Z-Score",
        raw_value=round(z_funding, 4),
        mean=round(mu_f, 5),
        std_dev=round(sigma_f, 5),
        z_score=round(z_unit, 4),
        signal_label=label,
        note=note,
    )


def compute_hurst_exponent(closes: np.ndarray, window: int = 100) -> Tuple[float, IndicatorOutput]:
    """
    5. Hurst Exponent (H — Trend vs. Mean-Reversion Classifier):
       Rescaled Range (R/S) time-series analysis over rolling 100 candles.
       H > 0.55 -> Trend-Continuation
       H < 0.45 -> Mean-Reversion
       0.45 <= H <= 0.55 -> Random-Walk Noise (Mutes signals)
    """
    arr = np.asarray(closes, dtype=np.float64)
    arr = arr[np.isfinite(arr)]
    if arr.size < 40:
        return 0.5, IndicatorOutput("hurst", "Hurst Exponent (100 R/S)", 0.5, 0.5, 0.1, 0.0, "NEUTRAL", "Insufficient history")

    tail = arr[-window:] if arr.size > window else arr
    log_returns = np.diff(np.log(np.maximum(tail, 1e-12)))
    if log_returns.size < 20:
        return 0.5, IndicatorOutput("hurst", "Hurst Exponent (100 R/S)", 0.5, 0.5, 0.1, 0.0, "NEUTRAL", "Insufficient returns")

    max_lag = min(32, max(12, log_returns.size // 2))
    lags: List[int] = []
    rs_vals: List[float] = []

    for n in [8, 12, 16, 20, 24, 32]:
        if n > max_lag:
            continue
        num_chunks = log_returns.size // n
        if num_chunks < 2:
            continue
        chunk_rs: List[float] = []
        for c in range(num_chunks):
            sub = log_returns[c * n : (c + 1) * n]
            mean_sub = np.mean(sub)
            dev = np.cumsum(sub - mean_sub)
            r = float(np.max(dev) - np.min(dev))
            s = float(np.std(sub, ddof=1)) if n > 1 else float(np.std(sub))
            if s > 1e-12 and r > 0:
                chunk_rs.append(r / s)
        if chunk_rs:
            lags.append(n)
            rs_vals.append(float(np.mean(chunk_rs)))

    if len(lags) >= 2:
        slope, _ = np.polyfit(np.log10(lags), np.log10(rs_vals), 1)
        hurst = float(max(0.05, min(0.95, slope)))
    else:
        hurst = 0.5

    # Directional persistence sign follows recent trend slope when H > 0.55
    recent_slope = float((tail[-1] - tail[max(0, tail.size - 10)]) / max(tail[max(0, tail.size - 10)], 1e-9))
    if hurst > 0.55:
        z_unit = clip_unit(math.copysign(min(1.0, (hurst - 0.5) * 4.0), recent_slope))
        label = "BULLISH" if z_unit >= 0 else "BEARISH"
        note = f"H={hurst:.3f} > 0.55 (Persistent Trend Regime)"
    elif hurst < 0.45:
        z_unit = clip_unit(-math.copysign(min(1.0, (0.5 - hurst) * 4.0), recent_slope))
        label = "BULLISH" if z_unit >= 0 else "BEARISH"
        note = f"H={hurst:.3f} < 0.45 (Mean-Reversion Regime)"
    else:
        z_unit = 0.0
        label = "NEUTRAL"
        note = f"H={hurst:.3f} in [0.45, 0.55] Random-Walk Noise (Muted)"

    return round(hurst, 4), IndicatorOutput(
        id="hurst",
        name="Hurst Exponent (100 R/S)",
        raw_value=round(hurst, 4),
        mean=0.5,
        std_dev=0.1,
        z_score=round(z_unit, 4),
        signal_label=label,
        note=note,
    )


def compute_choppiness_index(df: pd.DataFrame, period: int = 14) -> Tuple[float, float, IndicatorOutput]:
    """
    6. Choppiness Index (CHOP 14):
       CHOP = 100 * log10(sum_{i=1}^{14} ATR_i / (Max(High_14) - Min(Low_14))) / log10(14)
       CHOP > 61.8 -> Ranging/sideways; blocks breakout entries.
    """
    if len(df) < period + 2:
        return 50.0, 0.0, IndicatorOutput("chop-14", "Choppiness Index (14)", 50.0, 50.0, 12.0, 0.0, "NEUTRAL", "Insufficient bars")

    high = df["high"].to_numpy(dtype=np.float64)
    low = df["low"].to_numpy(dtype=np.float64)
    close = df["close"].to_numpy(dtype=np.float64)

    prev_close = np.roll(close, 1)
    prev_close[0] = close[0]
    tr = np.maximum(
        high - low,
        np.maximum(np.abs(high - prev_close), np.abs(low - prev_close)),
    )
    atr_series = pd.Series(tr).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()
    atr14 = float(atr_series[-1])

    sum_atr_14 = float(np.sum(tr[-period:]))
    max_high_14 = float(np.max(high[-period:]))
    min_low_14 = float(np.min(low[-period:]))
    rng = max(max_high_14 - min_low_14, 1e-12)

    ratio = max(1.0, sum_atr_14 / rng)
    chop = float(100.0 * math.log10(ratio) / math.log10(period))
    chop = float(max(0.0, min(100.0, chop)))

    recent_move = close[-1] - close[max(0, len(close) - 6)]
    if chop > 61.8:
        z_unit = 0.0
        label = "NEUTRAL"
        note = f"CHOP {chop:.1f} > 61.8 — Ranging/Choppy (Breakouts Blocked)"
    elif chop < 38.2:
        z_unit = clip_unit(math.copysign(0.85, recent_move))
        label = "BULLISH" if recent_move >= 0 else "BEARISH"
        note = f"CHOP {chop:.1f} < 38.2 — Strong Directional Expansion"
    else:
        strength = (61.8 - chop) / 23.6
        z_unit = clip_unit(math.copysign(max(0.1, strength * 0.6), recent_move))
        label = "BULLISH" if z_unit >= 0.2 else "BEARISH" if z_unit <= -0.2 else "NEUTRAL"
        note = f"CHOP {chop:.1f} — Transition Structure"

    return round(chop, 2), float(atr14), IndicatorOutput(
        id="chop-14",
        name="Choppiness Index (CHOP 14)",
        raw_value=round(chop, 2),
        mean=50.0,
        std_dev=11.8,
        z_score=round(z_unit, 4),
        signal_label=label,
        note=note,
    )
