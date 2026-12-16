"""
Persistence & Alerting Layer for Python 24/7 Worker:
  - Firebase Admin SDK Firestore (primary) + local JSON state file backup
  - Instant Telegram formatted alerts & hourly healthcheck heartbeats
"""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List
import aiohttp

try:
    import firebase_admin
    from firebase_admin import credentials, firestore
except ImportError:  # pragma: no cover
    firebase_admin = None
    credentials = None
    firestore = None

BACKUP_PATH = Path(__file__).resolve().parent.parent / "data" / "python-quant-state.json"
FIREBASE_PROJECT_ID = "acsb-crypto-bot"


class HybridStateSync:
    def __init__(self) -> None:
        self.db = None
        self.tg_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        self.tg_chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()
        self._init_firebase()

    def _init_firebase(self) -> None:
        sa_raw = os.getenv("FIREBASE_SERVICE_ACCOUNT", "").strip()
        if not sa_raw or firebase_admin is None:
            print("[PythonSync] FIREBASE_SERVICE_ACCOUNT absent — using local JSON backup.")
            return
        try:
            sa_dict = json.loads(sa_raw)
            if not firebase_admin._apps:
                cred = credentials.Certificate(sa_dict)
                firebase_admin.initialize_app(cred, {"projectId": FIREBASE_PROJECT_ID})
            self.db = firestore.client()
            print("[PythonSync] Connected to Firebase Firestore (acsb-crypto-bot)")
        except Exception as exc:
            print(f"[PythonSync] Firebase init warning: {exc}")
            self.db = None

    def load_state(self) -> Dict[str, Any]:
        if self.db is not None:
            try:
                doc = self.db.collection("acsb_python_quant_state").document("master").get()
                if doc.exists:
                    return doc.to_dict() or {}
            except Exception:
                pass
        if BACKUP_PATH.exists():
            try:
                return json.loads(BACKUP_PATH.read_text(encoding="utf-8"))
            except Exception:
                pass
        return {
            "active_trades": [],
            "closed_trades": [],
            "indicator_states": {},
            "vote_weights": {},
            "post_mortem_logs": [],
            "today_wr": {"wins": 0, "losses": 0, "win_rate_pct": 0.0},
            "all_time_wr": {"wins": 0, "losses": 0, "win_rate_pct": 0.0, "total_closed": 0},
            "updated_at": int(time.time() * 1000),
        }

    def save_state(self, state: Dict[str, Any]) -> None:
        state["updated_at"] = int(time.time() * 1000)
        self._recompute_wr(state)
        try:
            BACKUP_PATH.parent.mkdir(parents=True, exist_ok=True)
            BACKUP_PATH.write_text(json.dumps(state, indent=2), encoding="utf-8")
        except Exception:
            pass

        if self.db is not None:
            try:
                self.db.collection("acsb_python_quant_state").document("master").set(state, merge=True)
            except Exception as exc:
                print(f"[PythonSync] Firestore save warning: {exc}")

    @staticmethod
    def _recompute_wr(state: Dict[str, Any]) -> None:
        closed: List[Dict[str, Any]] = state.get("closed_trades", [])
        today_utc = datetime.now(timezone.utc).date()

        all_wins = sum(1 for t in closed if t.get("status") in ("TP1", "TP2"))
        all_losses = sum(1 for t in closed if t.get("status") == "SL")
        all_total = all_wins + all_losses
        state["all_time_wr"] = {
            "wins": all_wins,
            "losses": all_losses,
            "total_closed": all_total,
            "win_rate_pct": round((all_wins / all_total) * 100.0, 1) if all_total > 0 else 0.0,
        }

        today_wins = 0
        today_losses = 0
        for t in closed:
            ts = int(t.get("closed_at") or t.get("created_at") or 0)
            if ts > 0 and datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc).date() == today_utc:
                if t.get("status") in ("TP1", "TP2"):
                    today_wins += 1
                elif t.get("status") == "SL":
                    today_losses += 1
        today_total = today_wins + today_losses
        state["today_wr"] = {
            "wins": today_wins,
            "losses": today_losses,
            "total_closed": today_total,
            "win_rate_pct": round((today_wins / today_total) * 100.0, 1) if today_total > 0 else 0.0,
        }

    async def send_telegram_signal(self, session: aiohttp.ClientSession, trade: Dict[str, Any]) -> bool:
        if not self.tg_token or not self.tg_chat_id:
            return False
        direction = trade["direction"]
        icon = "🟢" if direction == "LONG" else "🔴"
        html = (
            f"{icon} <b>PRO QUANT {direction} SIGNAL</b> · <b>{trade['symbol']}</b>\n\n"
            f"📊 <b>Score:</b> {trade['confluence_score']:+d} ({trade['confidence_percent']}% Conf)\n"
            f"🧠 <b>Regime:</b> {trade['regime']} · <b>Hurst:</b> {trade['hurst_h']:.3f} · <b>CHOP:</b> {trade['chop_14']:.1f}\n"
            f"🌊 <b>OBI:</b> {trade['obi']:+.3f} · <b>BTC.D:</b> {trade.get('btc_dominance_pct') or 'N/A'}%\n\n"
            f"🎯 <b>EP:</b> ${trade['entry_price']}\n"
            f"✅ <b>TP1 (2.0x ATR):</b> ${trade['tp1']}\n"
            f"🚀 <b>TP2 (3.5x ATR):</b> ${trade['tp2']}\n"
            f"🛑 <b>SL (1.5x ATR):</b> ${trade['stop_loss']}"
        )
        return await self._post_telegram(session, html, silent=False)

    async def send_hourly_heartbeat(
        self, session: aiohttp.ClientSession, pairs_count: int, ws_status: str, state: Dict[str, Any]
    ) -> bool:
        if not self.tg_token or not self.tg_chat_id:
            return False
        wr = state.get("all_time_wr", {})
        html = (
            f"💓 <b>ACSB Python Quant Worker Heartbeat</b>\n"
            f"• Stream: <code>{ws_status}</code> ({pairs_count} Futures pairs)\n"
            f"• Active RUN Trades: {len(state.get('active_trades', []))}\n"
            f"• All-Time W/R: {wr.get('win_rate_pct', 0.0)}% ({wr.get('wins', 0)}W / {wr.get('losses', 0)}L)"
        )
        return await self._post_telegram(session, html, silent=True)

    async def _post_telegram(
        self, session: aiohttp.ClientSession, html: str, silent: bool = False
    ) -> bool:
        url = f"https://api.telegram.org/bot{self.tg_token}/sendMessage"
        try:
            async with session.post(
                url,
                json={
                    "chat_id": self.tg_chat_id,
                    "text": html,
                    "parse_mode": "HTML",
                    "disable_notification": silent,
                },
                timeout=aiohttp.ClientTimeout(total=8),
            ) as resp:
                return resp.status == 200
        except Exception:
            return False
