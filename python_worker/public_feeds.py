"""
Rate-limit-safe, TTL-cached async fetcher for free public market APIs:
  - Binance Futures REST (openInterestHist, topLongShortAccountRatio, fundingRate, depth)
  - Bybit V5 Public Open Interest API (cross-exchange OI validation)
  - Alternative.me Fear & Greed Index
  - CoinGecko Global Market Cap & BTC Dominance (BTC.D)
"""

from __future__ import annotations

import time
from typing import Any, Dict, List, Optional, Tuple
import aiohttp

BINANCE_FAPI = "https://fapi.binance.com"
BYBIT_OI_URL = "https://api.bybit.com/v5/market/open-interest"
FNG_URL = "https://api.alternative.me/fng/?limit=2"
COINGECKO_GLOBAL_URL = "https://api.coingecko.com/api/v3/global"


class AsyncTTLCache:
    def __init__(self) -> None:
        self._store: Dict[str, Tuple[float, Any]] = {}

    def get(self, key: str) -> Optional[Any]:
        item = self._store.get(key)
        if not item:
            return None
        expires_at, data = item
        if time.time() > expires_at:
            self._store.pop(key, None)
            return None
        return data

    def set(self, key: str, data: Any, ttl_sec: float) -> None:
        self._store[key] = (time.time() + ttl_sec, data)


_cache = AsyncTTLCache()


async def _fetch_json(
    session: aiohttp.ClientSession,
    url: str,
    timeout_sec: float = 7.0,
) -> Optional[Any]:
    try:
        async with session.get(url, timeout=aiohttp.ClientTimeout(total=timeout_sec)) as resp:
            if resp.status != 200:
                return None
            return await resp.json(content_type=None)
    except Exception:
        return None


async def fetch_binance_open_interest(
    session: aiohttp.ClientSession, symbol: str
) -> Optional[Dict[str, Any]]:
    sym = symbol.upper()
    key = f"bn_oi:{sym}"
    cached = _cache.get(key)
    if cached is not None:
        return cached

    url = f"{BINANCE_FAPI}/futures/data/openInterestHist?symbol={sym}&period=15m&limit=30"
    rows = await _fetch_json(session, url)
    if not isinstance(rows, list) or len(rows) < 2:
        return None
    hist = [float(r["sumOpenInterest"]) for r in rows if r.get("sumOpenInterest")]
    if len(hist) < 2:
        return None

    latest = hist[-1]
    prev = hist[max(0, len(hist) - 4)]
    delta_pct = ((latest - prev) / prev) * 100.0 if prev > 0 else 0.0
    result = {
        "symbol": sym,
        "latest_oi": latest,
        "prev_oi": prev,
        "oi_delta_pct": round(delta_pct, 3),
        "history": hist,
    }
    _cache.set(key, result, 60.0)
    return result


async def fetch_bybit_open_interest(
    session: aiohttp.ClientSession, symbol: str
) -> Optional[Dict[str, Any]]:
    """Bybit Public V5 API cross-exchange Open Interest validation."""
    sym = symbol.upper()
    key = f"bb_oi:{sym}"
    cached = _cache.get(key)
    if cached is not None:
        return cached

    url = f"{BYBIT_OI_URL}?category=linear&symbol={sym}&intervalTime=15min&limit=10"
    payload = await _fetch_json(session, url)
    lst = (payload or {}).get("result", {}).get("list")
    if not isinstance(lst, list) or len(lst) < 2:
        return None
    # Bybit returns newest-first
    vals = [float(x["openInterest"]) for x in reversed(lst) if x.get("openInterest")]
    if len(vals) < 2:
        return None
    latest = vals[-1]
    prev = vals[max(0, len(vals) - 4)]
    delta_pct = ((latest - prev) / prev) * 100.0 if prev > 0 else 0.0
    result = {
        "symbol": sym,
        "latest_oi": latest,
        "oi_delta_pct": round(delta_pct, 3),
    }
    _cache.set(key, result, 60.0)
    return result


async def fetch_top_long_short_account_ratio(
    session: aiohttp.ClientSession, symbol: str
) -> Optional[Dict[str, Any]]:
    sym = symbol.upper()
    key = f"bn_tlsa:{sym}"
    cached = _cache.get(key)
    if cached is not None:
        return cached

    url = f"{BINANCE_FAPI}/futures/data/topLongShortAccountRatio?symbol={sym}&period=15m&limit=10"
    rows = await _fetch_json(session, url)
    if not isinstance(rows, list) or not rows:
        return None
    latest = rows[-1]
    result = {
        "symbol": sym,
        "long_account_pct": round(float(latest.get("longAccount", 0)) * 100.0, 2),
        "short_account_pct": round(float(latest.get("shortAccount", 0)) * 100.0, 2),
        "long_short_ratio": round(float(latest.get("longShortRatio", 1)), 3),
    }
    _cache.set(key, result, 60.0)
    return result


async def fetch_funding_rates(
    session: aiohttp.ClientSession, symbol: str
) -> Optional[List[float]]:
    sym = symbol.upper()
    key = f"bn_fund:{sym}"
    cached = _cache.get(key)
    if cached is not None:
        return cached

    url = f"{BINANCE_FAPI}/fapi/v1/fundingRate?symbol={sym}&limit=30"
    rows = await _fetch_json(session, url)
    if not isinstance(rows, list) or not rows:
        return None
    rates_pct = [float(r["fundingRate"]) * 100.0 for r in rows if r.get("fundingRate") is not None]
    if not rates_pct:
        return None
    _cache.set(key, rates_pct, 90.0)
    return rates_pct


async def fetch_depth_snapshot(
    session: aiohttp.ClientSession, symbol: str
) -> Optional[Dict[str, List[Tuple[float, float]]]]:
    sym = symbol.upper()
    key = f"bn_depth:{sym}"
    cached = _cache.get(key)
    if cached is not None:
        return cached

    url = f"{BINANCE_FAPI}/fapi/v1/depth?symbol={sym}&limit=20"
    data = await _fetch_json(session, url)
    if not isinstance(data, dict) or "bids" not in data or "asks" not in data:
        return None
    result = {
        "bids": [(float(p), float(q)) for p, q in data["bids"][:20]],
        "asks": [(float(p), float(q)) for p, q in data["asks"][:20]],
    }
    _cache.set(key, result, 15.0)
    return result


async def fetch_fear_and_greed(session: aiohttp.ClientSession) -> Optional[Dict[str, Any]]:
    cached = _cache.get("fng")
    if cached is not None:
        return cached

    payload = await _fetch_json(session, FNG_URL)
    rows = (payload or {}).get("data")
    if not isinstance(rows, list) or not rows:
        return None
    val = int(rows[0]["value"])
    result = {
        "value": val,
        "classification": rows[0].get("value_classification", "Neutral"),
        "risk_multiplier": 0.65 if (val < 20 or val > 80) else 1.0,
    }
    _cache.set("fng", result, 300.0)
    return result


async def fetch_btc_dominance(session: aiohttp.ClientSession) -> Optional[Dict[str, Any]]:
    """CoinGecko Global Public API for live BTC.D Dominance filter."""
    cached = _cache.get("cg_global")
    if cached is not None:
        return cached

    payload = await _fetch_json(session, COINGECKO_GLOBAL_URL)
    data = (payload or {}).get("data")
    if not isinstance(data, dict):
        return None
    mcap_pct = data.get("market_cap_percentage", {})
    btc_d = float(mcap_pct.get("btc", 0.0))
    if btc_d <= 0:
        return None
    result = {
        "btc_dominance_pct": round(btc_d, 2),
        "eth_dominance_pct": round(float(mcap_pct.get("eth", 0.0)), 2),
        "market_cap_change_24h_pct": round(float(data.get("market_cap_change_percentage_24h_usd", 0.0)), 2),
    }
    _cache.set("cg_global", result, 300.0)
    return result


async def fetch_all_public_feeds(
    session: aiohttp.ClientSession, symbol: str
) -> Dict[str, Any]:
    import asyncio

    (
        bn_oi,
        bb_oi,
        top_ls,
        funding_rates,
        fng,
        btc_dom,
    ) = await asyncio.gather(
        fetch_binance_open_interest(session, symbol),
        fetch_bybit_open_interest(session, symbol),
        fetch_top_long_short_account_ratio(session, symbol),
        fetch_funding_rates(session, symbol),
        fetch_fear_and_greed(session),
        fetch_btc_dominance(session),
    )

    return {
        "symbol": symbol.upper(),
        "fetched_at": int(time.time() * 1000),
        "binance_oi": bn_oi,
        "bybit_oi": bb_oi,
        "top_long_short": top_ls,
        "funding_rates_pct": funding_rates or [],
        "fear_greed": fng,
        "btc_dominance": btc_dom,
    }
