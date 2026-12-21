"""
Multi-Agent AI Architecture (Sequential 4-Agent Pipeline):
  Agent 1 — Hurst & Chop Regime Agent (Deterministic Math)
  Agent 2 — Orderflow & Derivatives Gatekeeper Agent (Deterministic Math + VETO power)
  Agent 3 — LLM Post-Mortem & Auto-Tuning Agent (Google Gemini Free Tier / Groq Llama 3.3 Free Tier)
  Agent 4 — Dynamic Risk & Volatility Execution Agent (75% floor, 1.5/2.0/3.5 ATR, 30m 3x ATR Kill-Switch)
"""

from __future__ import annotations

import json
import os
import time
from typing import Any, Dict, List, Optional
import aiohttp
import numpy as np
import pandas as pd

from quant_indicators import (
    IndicatorOutput,
    compute_anchored_vwap,
    compute_choppiness_index,
    compute_funding_zscore,
    compute_hurst_exponent,
    compute_oi_delta_squeeze,
    compute_order_book_imbalance,
)

DEFAULT_VOTE_WEIGHTS: Dict[str, int] = {
    "obi-dom": 3,
    "avwap-2sigma": 4,
    "oi-delta": 3,
    "funding-z": 3,
    "hurst": 3,
    "chop-14": 2,
}


def _ema(series: np.ndarray, period: int) -> np.ndarray:
    return pd.Series(series).ewm(span=period, adjust=False).mean().to_numpy()


def _mtf_bias(df: pd.DataFrame) -> str:
    if len(df) < 50:
        return "NEUTRAL"
    closes = df["close"].to_numpy(dtype=np.float64)
    e20 = _ema(closes, 20)[-1]
    e50 = _ema(closes, 50)[-1]
    lc = closes[-1]
    if lc > e20 >= e50:
        return "BULLISH"
    if lc < e20 <= e50:
        return "BEARISH"
    return "NEUTRAL"


def evaluate_multi_agent_pipeline(
    symbol: str,
    df_15m: pd.DataFrame,
    df_1h: pd.DataFrame,
    df_4h: pd.DataFrame,
    order_book: Optional[Dict[str, Any]],
    public_feeds: Dict[str, Any],
    liquidations: Dict[str, float],
    vote_weights: Optional[Dict[str, int]] = None,
    kill_switch_until_ms: Optional[int] = None,
) -> Dict[str, Any]:
    t0 = time.perf_counter()
    now_ms = int(time.time() * 1000)
    weights = {**DEFAULT_VOTE_WEIGHTS, **(vote_weights or {})}

    if len(df_15m) < 40:
        return {"symbol": symbol, "ready": False, "reason": "Insufficient 15m candles"}

    closes = df_15m["close"].to_numpy(dtype=np.float64)
    last_close = float(closes[-1])
    prev4_close = float(closes[max(0, len(closes) - 5)])
    price_delta_pct = ((last_close - prev4_close) / prev4_close) * 100.0 if prev4_close > 0 else 0.0

    # Compute all 6 Institutional Indicators normalized [-1.0, +1.0]
    bids = (order_book or {}).get("bids", [])
    asks = (order_book or {}).get("asks", [])
    obi_val, bid_vol, ask_vol, ind_obi = compute_order_book_imbalance(bids, asks)

    avwap_meta, ind_avwap = compute_anchored_vwap(df_15m)

    bn_oi = public_feeds.get("binance_oi") or {}
    bb_oi = public_feeds.get("bybit_oi") or {}
    oi_meta, ind_oi = compute_oi_delta_squeeze(
        price_delta_pct=price_delta_pct,
        oi_delta_pct=bn_oi.get("oi_delta_pct"),
        bybit_oi_delta_pct=bb_oi.get("oi_delta_pct"),
    )

    funding_rates = public_feeds.get("funding_rates_pct") or []
    funding_meta, ind_funding = compute_funding_zscore(funding_rates)

    hurst_h, ind_hurst = compute_hurst_exponent(closes, window=100)
    chop_14, atr_14, ind_chop = compute_choppiness_index(df_15m, period=14)

    # ------------------------------------------------------------------
    # AGENT 1: Hurst & Chop Regime Classifier (Deterministic Math)
    # ------------------------------------------------------------------
    if chop_14 > 61.8 or (0.45 <= hurst_h <= 0.55):
        regime = "NOISE_CHOP"
        regime_weights = {
            "obi-dom": 0.20,
            "avwap-2sigma": 0.25,
            "oi-delta": 0.20,
            "funding-z": 0.20,
            "hurst": 0.05,
            "chop-14": 0.10,
        }
        muted = True
        regime_reason = f"H={hurst_h:.3f}, CHOP={chop_14:.1f} -> NOISE_CHOP (Breakouts Muted)"
    elif hurst_h > 0.55 and chop_14 <= 61.8:
        regime = "TRENDING"
        regime_weights = {
            "obi-dom": 0.20,
            "avwap-2sigma": 0.20,
            "oi-delta": 0.25,
            "funding-z": 0.10,
            "hurst": 0.15,
            "chop-14": 0.10,
        }
        muted = False
        regime_reason = f"H={hurst_h:.3f} > 0.55 & CHOP={chop_14:.1f} -> TRENDING Regime"
    else:
        regime = "MEAN_REVERTING"
        regime_weights = {
            "obi-dom": 0.25,
            "avwap-2sigma": 0.30,
            "oi-delta": 0.15,
            "funding-z": 0.15,
            "hurst": 0.10,
            "chop-14": 0.05,
        }
        muted = False
        regime_reason = f"H={hurst_h:.3f} < 0.45 -> MEAN_REVERTING Regime (AVWAP ±2σ prioritized)"

    indicators: List[IndicatorOutput] = [ind_obi, ind_avwap, ind_oi, ind_funding, ind_hurst, ind_chop]

    # Weighted confluence using both Regime Weights & Rolling Vote Weights (1x..5x)
    weighted_sum = 0.0
    total_weight = 0.0
    for ind in indicators:
        rw = regime_weights.get(ind.id, 0.15)
        vw = max(1, min(5, int(weights.get(ind.id, 3))))
        eff_w = rw * (vw / 3.0)
        weighted_sum += ind.z_score * eff_w
        total_weight += eff_w

    raw_score = int(round(max(-100.0, min(100.0, (weighted_sum / max(total_weight, 1e-9)) * 100.0))))
    if regime == "NOISE_CHOP":
        raw_score = int(round(raw_score * 0.45))

    confidence_pct = min(100, abs(raw_score))
    raw_action = (
        "STRONG BUY"
        if raw_score >= 75
        else "STRONG SELL"
        if raw_score <= -75
        else "NO TRADE / NEUTRAL"
    )

    # ------------------------------------------------------------------
    # AGENT 2: Orderflow & Derivatives Gatekeeper (Deterministic Math)
    # ------------------------------------------------------------------
    mtf_1h = _mtf_bias(df_1h)
    mtf_4h = _mtf_bias(df_4h)
    btc_dom = (public_feeds.get("btc_dominance") or {}).get("btc_dominance_pct")
    long_liq_usd = float(liquidations.get("long_liq_usd", 0.0))
    short_liq_usd = float(liquidations.get("short_liq_usd", 0.0))

    veto_reasons: List[str] = []
    if raw_action == "STRONG BUY":
        if muted:
            veto_reasons.append(regime_reason)
        if oi_meta.get("blocks_buy"):
            veto_reasons.append("OI Matrix Veto: Short-squeeze pump (Price up + OI down)")
        if funding_meta.get("blocks_buy"):
            veto_reasons.append(f"Funding Z-Score Veto ({funding_meta.get('z_score', 0):+.2f} > +2.0)")
        if obi_val < -0.35:
            veto_reasons.append(f"Heavy Sell-Wall OBI Veto ({obi_val:+.3f} < -0.35)")
        if mtf_1h == "BEARISH" or mtf_4h == "BEARISH":
            veto_reasons.append(f"MTF Bearish Veto (1H={mtf_1h}, 4H={mtf_4h})")
        if symbol != "BTCUSDT" and btc_dom and btc_dom > 59.5 and mtf_4h != "BULLISH":
            veto_reasons.append(f"BTC Dominance Filter ({btc_dom:.1f}% > 59.5% drains altcoin longs)")
    elif raw_action == "STRONG SELL":
        if muted:
            veto_reasons.append(regime_reason)
        if oi_meta.get("blocks_sell"):
            veto_reasons.append("OI Matrix Veto: Long liquidation flush exhaustion")
        if funding_meta.get("blocks_sell"):
            veto_reasons.append(f"Funding Z-Score Veto ({funding_meta.get('z_score', 0):+.2f} < -2.0)")
        if obi_val > 0.35:
            veto_reasons.append(f"Heavy Buy-Wall OBI Veto ({obi_val:+.3f} > +0.35)")
        if mtf_1h == "BULLISH" or mtf_4h == "BULLISH":
            veto_reasons.append(f"MTF Bullish Veto (1H={mtf_1h}, 4H={mtf_4h})")

    # Safety filter: reject signal if 4 or more indicators warn against the entry direction
    if raw_action == "STRONG BUY":
        opposing_count = sum(1 for ind in indicators if ind.z_score < -0.15)
        if opposing_count >= 4:
            veto_reasons.append(f"Opposing Indicators Veto ({opposing_count} indicators warn bearish)")
    elif raw_action == "STRONG SELL":
        opposing_count = sum(1 for ind in indicators if ind.z_score > 0.15)
        if opposing_count >= 4:
            veto_reasons.append(f"Opposing Indicators Veto ({opposing_count} indicators warn bullish)")

    vetoed = raw_action != "NO TRADE / NEUTRAL" and len(veto_reasons) > 0
    final_action = "NO TRADE / NEUTRAL" if vetoed else raw_action

    # ------------------------------------------------------------------
    # AGENT 4: Dynamic Risk & Volatility Execution Agent
    # ------------------------------------------------------------------
    ranges = (df_15m["high"] - df_15m["low"]).to_numpy(dtype=np.float64)
    avg_atr_24 = float(np.mean(ranges[-24:])) if ranges.size else atr_14
    last_range = float(ranges[-1]) if ranges.size else 0.0

    flash_spike = avg_atr_24 > 0 and last_range > 3.0 * avg_atr_24
    existing_kill = kill_switch_until_ms is not None and kill_switch_until_ms > now_ms
    kill_switch_triggered = flash_spike or existing_kill
    next_kill_until = (
        now_ms + 30 * 60 * 1000
        if flash_spike
        else kill_switch_until_ms
        if existing_kill
        else None
    )
    kill_reason = (
        f"Volatility Kill-Switch: candle range {last_range:.4g} > 3x ATR ({avg_atr_24:.4g}) — 30m pause"
        if flash_spike
        else "30m Volatility Kill-Switch cooldown active"
        if existing_kill
        else None
    )

    fng_mult = float((public_feeds.get("fear_greed") or {}).get("risk_multiplier", 1.0))
    base_risk_pct = 2.0 if confidence_pct >= 85 else 1.0
    final_risk_pct = round(base_risk_pct * fng_mult, 2)

    is_short = final_action == "STRONG SELL" or raw_score < 0
    sl_dist = 1.5 * atr_14
    leverage = float(public_feeds.get("leverage") or 10.0)
    if leverage <= 0:
        leverage = 10.0
    tp1_spot_move = 0.10 / leverage
    tp1_price_exact = (
        max(last_close * 0.05, last_close * (1.0 - tp1_spot_move))
        if is_short
        else last_close * (1.0 + tp1_spot_move)
    )
    tp2_dist = 3.5 * atr_14

    execute_signal = (
        not kill_switch_triggered
        and confidence_pct >= 75
        and not vetoed
        and final_action in ("STRONG BUY", "STRONG SELL")
    )

    suppressed_reason = (
        kill_reason
        if kill_switch_triggered
        else f"Confidence {confidence_pct}% < 75% No-Trade Zone"
        if confidence_pct < 75
        else veto_reasons[0]
        if vetoed
        else None
    )

    latency_ms = max(1, int(round((time.perf_counter() - t0) * 1000)))
    return {
        "ready": True,
        "symbol": symbol,
        "timestamp": now_ms,
        "compute_latency_ms": latency_ms,
        "indicators": [ind.to_dict() for ind in indicators],
        "agent1_regime": {
            "regime": regime,
            "hurst_h": hurst_h,
            "chop_14": chop_14,
            "muted": muted,
            "weights": regime_weights,
            "rationale": regime_reason,
        },
        "agent2_gatekeeper": {
            "approved": final_action != "NO TRADE / NEUTRAL",
            "vetoed": vetoed,
            "veto_reasons": veto_reasons,
            "raw_action": raw_action,
            "final_action": final_action,
            "confluence_score": raw_score,
            "confidence_percent": confidence_pct,
            "mtf_1h_bias": mtf_1h,
            "mtf_4h_bias": mtf_4h,
            "obi": obi_val,
            "bid_vol_top20": round(bid_vol, 2),
            "ask_vol_top20": round(ask_vol, 2),
            "oi_matrix": oi_meta,
            "funding": funding_meta,
            "avwap": avwap_meta,
            "btc_dominance_pct": btc_dom,
            "liquidations_5m": {"long_usd": long_liq_usd, "short_usd": short_liq_usd},
        },
        "agent4_execution": {
            "execute_signal": execute_signal,
            "suppressed_reason": suppressed_reason,
            "direction": "SHORT" if (execute_signal and is_short) else "LONG" if execute_signal else "NONE",
            "entry_price": last_close,
            "stop_loss": round(last_close + sl_dist if is_short else max(last_close * 0.1, last_close - sl_dist), 6),
            "tp1": round(tp1_price_exact, 6),
            "tp2": round(max(last_close * 0.1, last_close - tp2_dist) if is_short else last_close + tp2_dist, 6),
            "atr_14": round(atr_14, 6),
            "final_risk_pct": final_risk_pct,
            "kill_switch_triggered": kill_switch_triggered,
            "kill_switch_until_ms": next_kill_until,
            "kill_switch_reason": kill_reason,
        },
    }


async def run_agent3_llm_post_mortem(
    session: aiohttp.ClientSession,
    trade: Dict[str, Any],
    entry_indicators: List[Dict[str, Any]],
    current_weights: Dict[str, int],
) -> Dict[str, Any]:
    """
    Agent 3 — LLM Post-Mortem & Auto-Tuning Agent:
      Triggered whenever a trade hits Stop Loss (SL).
      Uses Google Gemini Free Tier (`gemini-4-hydrogen`) or Groq Llama 3.3 Free Tier
      (`llama-3.3-70b-versatile`) to identify misleading indicators & adjust Vote Weights (1x..5x).
    """
    weights = {**DEFAULT_VOTE_WEIGHTS, **(current_weights or {})}
    direction = trade.get("direction", "LONG")
    trade_sign = 1 if direction == "LONG" else -1

    # Deterministic misleading indicator identification by entry Z-score alignment with losing side
    ranked = sorted(
        entry_indicators,
        key=lambda x: float(x.get("z_score", 0.0)) * trade_sign,
        reverse=True,
    )
    misleading = [x for x in ranked if float(x.get("z_score", 0.0)) * trade_sign > 0.05][:3]
    if not misleading:
        misleading = ranked[:2]

    for m in misleading:
        ind_id = m.get("id")
        if ind_id in weights:
            weights[ind_id] = max(1, int(weights[ind_id]) - 1)

    prompt = (
        f"Quant Trade Post-Mortem for {trade.get('symbol')} ({direction}). "
        f"Entry: {trade.get('entry_price')}, SL: {trade.get('stop_loss')}. "
        f"Entry Indicator Z-Scores: {json.dumps([{ 'id': i.get('id'), 'z': i.get('z_score'), 'note': i.get('note') } for i in entry_indicators])}. "
        "Provide a concise 2-sentence institutional root-cause explanation identifying the misleading indicator trap."
    )

    llm_provider = "deterministic-quant"
    explanation = (
        f"SL sweep on {trade.get('symbol')} {direction} driven by misleading "
        + ", ".join(f"{m.get('name')} ({m.get('z_score'):+.2f}σ)" for m in misleading)
        + ". Vote weights tightened."
    )

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    groq_key = os.getenv("GROQ_API_KEY", "").strip()

    if gemini_key:
        try:
            from google import genai  # type: ignore

            client = genai.Client(api_key=gemini_key)
            resp = client.models.generate_content(model="gemini-4-hydrogen", contents=prompt)
            if getattr(resp, "text", None):
                explanation = resp.text.strip()
                llm_provider = "gemini-4-hydrogen"
        except Exception:
            pass

    if llm_provider == "deterministic-quant" and groq_key:
        try:
            async with session.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {groq_key}", "Content-Type": "application/json"},
                json={
                    "model": "llama-3.3-70b-versatile",
                    "messages": [{"role": "user", "content": prompt}],
                    "max_tokens": 180,
                },
                timeout=aiohttp.ClientTimeout(total=10),
            ) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    content = data["choices"][0]["message"]["content"]
                    if content:
                        explanation = content.strip()
                        llm_provider = "groq-llama-3.3-70b"
        except Exception:
            pass

    return {
        "symbol": trade.get("symbol"),
        "direction": direction,
        "llm_provider": llm_provider,
        "explanation": explanation,
        "misleading_indicators": misleading,
        "updated_vote_weights": weights,
        "timestamp": int(time.time() * 1000),
    }
