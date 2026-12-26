"""
24/7 Zero-Downtime Binance Futures WebSocket Client with:
  - <symbol>@depth20@100ms (Top-20 Order Book DOM for OBI)
  - <symbol>@kline_15m, <symbol>@kline_1h, <symbol>@kline_4h (Multi-timeframe OHLCV)
  - !forceOrder@arr (Real-time liquidation stream for squeeze/sweep detection)
  - 500-candle rolling deque buffer for sub-250ms calculation latency
  - Exponential backoff auto-reconnect
"""

from __future__ import annotations

import asyncio
from collections import deque
import json
import time
from typing import Awaitable, Callable, Deque, Dict, List, Optional, Tuple
import aiohttp
import pandas as pd
import websockets

BINANCE_VISION_KLINES = "https://data-api.binance.vision/api/v3/klines"
BINANCE_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines"
BYBIT_LINEAR_KLINES = "https://api.bybit.com/v5/market/kline"
MAX_CANDLES = 500
TIMEFRAMES = ("15m", "1h", "4h")


class MarketStreamBuffer:
    def __init__(self) -> None:
        # (symbol, tf) -> deque of dicts
        self.candles: Dict[Tuple[str, str], Deque[Dict[str, float]]] = {}
        # symbol -> {"bids": [(p, q)...], "asks": [(p, q)...], "ts": int}
        self.order_books: Dict[str, Dict] = {}
        # symbol -> deque of recent forceOrder liquidation events (last 5 mins)
        self.liquidations: Dict[str, Deque[Dict]] = {}
        self.last_prices: Dict[str, float] = {}

    def seed_candles(self, symbol: str, tf: str, rows: List[Dict[str, float]]) -> None:
        dq: Deque[Dict[str, float]] = deque(rows[-MAX_CANDLES:], maxlen=MAX_CANDLES)
        self.candles[(symbol.upper(), tf)] = dq
        if dq:
            self.last_prices[symbol.upper()] = dq[-1]["close"]

    def upsert_candle(self, symbol: str, tf: str, bar: Dict[str, float]) -> None:
        key = (symbol.upper(), tf)
        dq = self.candles.setdefault(key, deque(maxlen=MAX_CANDLES))
        if dq and dq[-1]["open_time"] == bar["open_time"]:
            dq[-1] = bar
        elif not dq or bar["open_time"] > dq[-1]["open_time"]:
            dq.append(bar)
        self.last_prices[symbol.upper()] = bar["close"]

    def get_df(self, symbol: str, tf: str) -> pd.DataFrame:
        dq = self.candles.get((symbol.upper(), tf))
        if not dq:
            return pd.DataFrame(columns=["open_time", "open", "high", "low", "close", "volume"])
        return pd.DataFrame(list(dq))

    def update_depth(self, symbol: str, bids: List[Tuple[float, float]], asks: List[Tuple[float, float]]) -> None:
        self.order_books[symbol.upper()] = {
            "bids": bids[:20],
            "asks": asks[:20],
            "ts": int(time.time() * 1000),
        }

    def record_force_order(self, symbol: str, side: str, qty: float, price: float, ts_ms: int) -> None:
        sym = symbol.upper()
        dq = self.liquidations.setdefault(sym, deque(maxlen=100))
        dq.append({
            "side": side,  # SELL = long liquidated; BUY = short liquidated
            "notional": qty * price,
            "price": price,
            "ts": ts_ms,
        })

    def get_recent_liquidation_pressure(self, symbol: str, lookback_ms: int = 300_000) -> Dict[str, float]:
        cutoff = int(time.time() * 1000) - lookback_ms
        dq = self.liquidations.get(symbol.upper(), deque())
        long_liq_usd = 0.0
        short_liq_usd = 0.0
        for ev in dq:
            if ev["ts"] >= cutoff:
                if ev["side"] == "SELL":
                    long_liq_usd += ev["notional"]
                else:
                    short_liq_usd += ev["notional"]
        return {
            "long_liq_usd": round(long_liq_usd, 2),
            "short_liq_usd": round(short_liq_usd, 2),
        }


class FuturesWebSocketClient:
    def __init__(
        self,
        symbols: List[str],
        on_candle_closed: Callable[[str, str, MarketStreamBuffer], Awaitable[None]],
        on_price_tick: Optional[Callable[[str, float], Awaitable[None]]] = None,
    ) -> None:
        self.symbols = [s.upper() for s in symbols]
        self.on_candle_closed = on_candle_closed
        self.on_price_tick = on_price_tick
        self.buffer = MarketStreamBuffer()
        self.status = "CONNECTING"
        self._stop = False

    async def backfill(self, session: aiohttp.ClientSession) -> None:
        sem = asyncio.Semaphore(8)
        bybit_tf_map = {"1m": "1", "3m": "3", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1d": "D"}

        async def fetch_one(sym: str, tf: str) -> None:
            async with sem:
                for base_url in (BINANCE_VISION_KLINES, BINANCE_FAPI_KLINES):
                    url = f"{base_url}?symbol={sym}&interval={tf}&limit={MAX_CANDLES}"
                    try:
                        async with session.get(url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                            if resp.status != 200:
                                continue
                            raw = await resp.json()
                            if isinstance(raw, list) and raw:
                                bars = [
                                    {
                                        "open_time": int(k[0]),
                                        "open": float(k[1]),
                                        "high": float(k[2]),
                                        "low": float(k[3]),
                                        "close": float(k[4]),
                                        "volume": float(k[5]),
                                    }
                                    for k in raw
                                ]
                                self.buffer.seed_candles(sym, tf, bars)
                                return
                    except Exception:
                        continue

                # Fallback: Bybit public Futures API (/v5/market/kline)
                bybit_tf = bybit_tf_map.get(tf, "15")
                bybit_url = f"{BYBIT_LINEAR_KLINES}?category=linear&symbol={sym}&interval={bybit_tf}&limit={MAX_CANDLES}"
                try:
                    async with session.get(bybit_url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                        if resp.status != 200:
                            return
                        payload = await resp.json()
                        rows = (payload or {}).get("result", {}).get("list") or []
                        if rows:
                            bars = [
                                {
                                    "open_time": int(k[0]),
                                    "open": float(k[1]),
                                    "high": float(k[2]),
                                    "low": float(k[3]),
                                    "close": float(k[4]),
                                    "volume": float(k[5]),
                                }
                                for k in reversed(rows)
                            ]
                            bars.sort(key=lambda b: b["open_time"])
                            self.buffer.seed_candles(sym, tf, bars)
                except Exception:
                    pass

        tasks = [fetch_one(s, tf) for s in self.symbols for tf in TIMEFRAMES]
        await asyncio.gather(*tasks)

    async def _run_stream_group(self, streams: List[str], group_name: str) -> None:
        url = f"wss://fstream.binance.com/stream?streams={'/'.join(streams)}"
        attempt = 0
        while not self._stop:
            try:
                async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_size=2**22) as ws:
                    attempt = 0
                    self.status = "BINANCE_FUTURES_WS"
                    async for raw_msg in ws:
                        if self._stop:
                            break
                        msg = json.loads(raw_msg)
                        data = msg.get("data")
                        if not isinstance(data, dict):
                            continue
                        ev_type = data.get("e")

                        if ev_type == "kline" and "k" in data:
                            k = data["k"]
                            sym = str(k.get("s") or data.get("s", "")).upper()
                            tf = str(k.get("i", "15m"))
                            bar = {
                                "open_time": int(k["t"]),
                                "open": float(k["o"]),
                                "high": float(k["h"]),
                                "low": float(k["l"]),
                                "close": float(k["c"]),
                                "volume": float(k["v"]),
                            }
                            self.buffer.upsert_candle(sym, tf, bar)
                            if self.on_price_tick:
                                await self.on_price_tick(sym, bar["close"])
                            if k.get("x") is True:
                                await self.on_candle_closed(sym, tf, self.buffer)

                        elif ev_type == "depthUpdate" or ("bids" in data and "asks" in data):
                            stream_name = str(msg.get("stream", ""))
                            sym = str(data.get("s") or stream_name.split("@")[0]).upper()
                            bids = [(float(p), float(q)) for p, q in data.get("b", data.get("bids", []))[:20]]
                            asks = [(float(p), float(q)) for p, q in data.get("a", data.get("asks", []))[:20]]
                            if sym and (bids or asks):
                                self.buffer.update_depth(sym, bids, asks)

                        elif ev_type == "forceOrder" and "o" in data:
                            o = data["o"]
                            self.buffer.record_force_order(
                                symbol=str(o.get("s", "")),
                                side=str(o.get("S", "SELL")),
                                qty=float(o.get("q", 0)),
                                price=float(o.get("ap") or o.get("p", 0)),
                                ts_ms=int(data.get("E", int(time.time() * 1000))),
                            )
            except Exception as exc:
                self.status = "RECONNECTING"
                delay = min(30.0, 1.5 * (1.6 ** min(attempt, 6)))
                attempt += 1
                print(f"[PythonWS:{group_name}] Reconnecting in {delay:.1f}s ({exc})")
                await asyncio.sleep(delay)

    async def start(self, session: aiohttp.ClientSession) -> None:
        self._stop = False
        await self.backfill(session)

        # Split symbols cleanly into chunks + global !forceOrder@arr liquidation stream
        tasks = []
        chunk_size = 15
        for idx in range(0, len(self.symbols), chunk_size):
            chunk = self.symbols[idx : idx + chunk_size]
            streams: List[str] = []
            for sym in chunk:
                low = sym.lower()
                streams.extend([
                    f"{low}@depth20@100ms",
                    f"{low}@kline_15m",
                    f"{low}@kline_1h",
                    f"{low}@kline_4h",
                ])
            if idx == 0:
                streams.append("!forceOrder@arr")
            tasks.append(asyncio.create_task(self._run_stream_group(streams, f"g{idx // chunk_size}")))

        await asyncio.gather(*tasks)

    def stop(self) -> None:
        self._stop = True
