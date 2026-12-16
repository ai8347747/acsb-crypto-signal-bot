"""
Asraful Crypto Signal — 24/7 Hybrid Python Background Quant Worker Orchestrator
Runs asyncio WebSocket streams, 6 Institutional Indicators, 4-Agent AI Pipeline,
Firebase Firestore sync, Telegram alerts, and HTTP /healthz + /telemetry probes.
"""

from __future__ import annotations

import asyncio
import os
import signal
import time
from typing import Any, Dict, List
import aiohttp
from aiohttp import web
from dotenv import load_dotenv

from multi_agent import evaluate_multi_agent_pipeline, run_agent3_llm_post_mortem
from public_feeds import fetch_all_public_feeds
from state_sync import HybridStateSync
from ws_client import FuturesWebSocketClient, MarketStreamBuffer

load_dotenv()

DEFAULT_SYMBOLS = [
    "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT",
    "DOGEUSDT", "ADAUSDT", "SUIUSDT", "AVAXUSDT", "LINKUSDT",
    "DOTUSDT", "TRXUSDT", "TONUSDT", "LTCUSDT", "NEARUSDT",
    "APTUSDT", "UNIUSDT", "ICPUSDT", "ARBUSDT", "OPUSDT",
]

HEALTH_PORT = int(os.getenv("PYTHON_WORKER_PORT", "3002"))


async def run_worker() -> None:
    symbols_env = os.getenv("WORKER_SYMBOLS", "")
    symbols: List[str] = (
        [s.strip().upper() for s in symbols_env.split(",") if s.strip()]
        if symbols_env.strip()
        else DEFAULT_SYMBOLS
    )

    sync = HybridStateSync()
    state: Dict[str, Any] = sync.load_state()
    kill_switch_until: Dict[str, int] = {}
    latest_pipelines: Dict[str, Dict[str, Any]] = {}
    start_ts = time.time()

    connector = aiohttp.TCPConnector(limit=30)
    async with aiohttp.ClientSession(connector=connector) as session:

        async def handle_price_tick(symbol: str, price: float) -> None:
            active: List[Dict[str, Any]] = state.get("active_trades", [])
            if not active:
                return
            mutated = False
            remaining: List[Dict[str, Any]] = []
            now_ms = int(time.time() * 1000)

            for trade in active:
                if trade.get("symbol") != symbol:
                    remaining.append(trade)
                    continue

                is_long = trade.get("direction") == "LONG"
                hit_sl = price <= trade["stop_loss"] if is_long else price >= trade["stop_loss"]
                hit_tp2 = price >= trade["tp2"] if is_long else price <= trade["tp2"]
                hit_tp1 = price >= trade["tp1"] if is_long else price <= trade["tp1"]

                if hit_sl:
                    mutated = True
                    latest = latest_pipelines.get(symbol, {})
                    pm = await run_agent3_llm_post_mortem(
                        session=session,
                        trade=trade,
                        entry_indicators=trade.get("entry_indicators") or latest.get("indicators", []),
                        current_weights=state.get("vote_weights", {}),
                    )
                    state["vote_weights"] = pm["updated_vote_weights"]
                    closed_trade = {
                        **trade,
                        "status": "SL",
                        "closed_at": now_ms,
                        "exit_price": trade["stop_loss"],
                        "root_cause": pm["explanation"],
                    }
                    state.setdefault("closed_trades", []).insert(0, closed_trade)
                    state.setdefault("post_mortem_logs", []).insert(0, pm)
                    state["post_mortem_logs"] = state["post_mortem_logs"][:60]
                elif hit_tp2:
                    mutated = True
                    closed_trade = {
                        **trade,
                        "status": "TP2",
                        "closed_at": now_ms,
                        "exit_price": trade["tp2"],
                    }
                    state.setdefault("closed_trades", []).insert(0, closed_trade)
                else:
                    if hit_tp1 and trade.get("status") == "RUN":
                        trade["status"] = "TP1"
                        trade["tp1_hit_at"] = now_ms
                        mutated = True
                    remaining.append(trade)

            if mutated:
                state["active_trades"] = remaining
                state["closed_trades"] = state["closed_trades"][:250]
                sync.save_state(state)

        async def handle_candle_closed(symbol: str, tf: str, buf: MarketStreamBuffer) -> None:
            if tf != "15m":
                return
            df_15m = buf.get_df(symbol, "15m")
            df_1h = buf.get_df(symbol, "1h")
            df_4h = buf.get_df(symbol, "4h")

            feeds = await fetch_all_public_feeds(session, symbol)
            ob = buf.order_books.get(symbol)
            liqs = buf.get_recent_liquidation_pressure(symbol)

            result = evaluate_multi_agent_pipeline(
                symbol=symbol,
                df_15m=df_15m,
                df_1h=df_1h,
                df_4h=df_4h,
                order_book=ob,
                public_feeds=feeds,
                liquidations=liqs,
                vote_weights=state.get("vote_weights"),
                kill_switch_until_ms=kill_switch_until.get(symbol),
            )
            if not result.get("ready"):
                return

            latest_pipelines[symbol] = result
            exec_verdict = result["agent4_execution"]
            if exec_verdict.get("kill_switch_triggered") and exec_verdict.get("kill_switch_until_ms"):
                kill_switch_until[symbol] = exec_verdict["kill_switch_until_ms"]

            state.setdefault("indicator_states", {})[symbol] = {
                "symbol": symbol,
                "timestamp": result["timestamp"],
                "latency_ms": result["compute_latency_ms"],
                "regime": result["agent1_regime"],
                "gatekeeper": result["agent2_gatekeeper"],
                "indicators": result["indicators"],
            }

            already_open = any(t.get("symbol") == symbol for t in state.get("active_trades", []))
            if not already_open and exec_verdict.get("execute_signal"):
                g2 = result["agent2_gatekeeper"]
                r1 = result["agent1_regime"]
                trade = {
                    "id": f"pyq-{symbol}-{int(time.time() * 1000)}",
                    "symbol": symbol,
                    "direction": exec_verdict["direction"],
                    "entry_price": exec_verdict["entry_price"],
                    "stop_loss": exec_verdict["stop_loss"],
                    "tp1": exec_verdict["tp1"],
                    "tp2": exec_verdict["tp2"],
                    "atr_14": exec_verdict["atr_14"],
                    "confluence_score": g2["confluence_score"],
                    "confidence_percent": g2["confidence_percent"],
                    "regime": r1["regime"],
                    "hurst_h": r1["hurst_h"],
                    "chop_14": r1["chop_14"],
                    "obi": g2["obi"],
                    "btc_dominance_pct": g2.get("btc_dominance_pct"),
                    "entry_indicators": result["indicators"],
                    "status": "RUN",
                    "created_at": int(time.time() * 1000),
                }
                state.setdefault("active_trades", []).insert(0, trade)
                sync.save_state(state)
                await sync.send_telegram_signal(session, trade)
            else:
                sync.save_state(state)

        ws_client = FuturesWebSocketClient(
            symbols=symbols,
            on_candle_closed=handle_candle_closed,
            on_price_tick=handle_price_tick,
        )

        # HTTP Health & Telemetry Probe Server
        app = web.Application()

        async def healthz(_req: web.Request) -> web.Response:
            return web.json_response({
                "ok": True,
                "ws_status": ws_client.status,
                "pairs_monitored": len(symbols),
                "active_trades": len(state.get("active_trades", [])),
                "all_time_wr": state.get("all_time_wr"),
                "today_wr": state.get("today_wr"),
                "uptime_sec": int(time.time() - start_ts),
            })

        async def telemetry(req: web.Request) -> web.Response:
            sym = req.query.get("symbol", "BTCUSDT").upper()
            return web.json_response({
                "symbol": sym,
                "pipeline": latest_pipelines.get(sym),
                "state_summary": {
                    "active_trades": state.get("active_trades", [])[:15],
                    "today_wr": state.get("today_wr"),
                    "all_time_wr": state.get("all_time_wr"),
                    "vote_weights": state.get("vote_weights"),
                    "post_mortem_logs": state.get("post_mortem_logs", [])[:10],
                },
            })

        app.router.add_get("/healthz", healthz)
        app.router.add_get("/telemetry", telemetry)

        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "0.0.0.0", HEALTH_PORT)
        await site.start()
        print(f"[PythonWorker] Health/Telemetry server listening on :{HEALTH_PORT}/healthz")

        async def heartbeat_loop() -> None:
            while True:
                await asyncio.sleep(3600)
                await sync.send_hourly_heartbeat(session, len(symbols), ws_client.status, state)

        hb_task = asyncio.create_task(heartbeat_loop())

        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, ws_client.stop)
            except NotImplementedError:
                pass

        try:
            await ws_client.start(session)
        finally:
            hb_task.cancel()
            await runner.cleanup()


if __name__ == "__main__":
    asyncio.run(run_worker())
