#!/usr/bin/env python3
"""
AccurateOBIEngine — Dual-layer real-time Orderbook Imbalance (OBI) engine for ACSB.

Reads JSON snapshot lines from stdin and writes JSON evaluation results to stdout.
Implements:
  1. Spoofing Wall Detector (depth=20, >40% single-level share disappearing/updating within 5s; 10s cleanup)
  2. Spread Guard (mid_price, spread_pct; NEUTRAL with reason="HIGH_SPREAD" if > 0.05%)
  3. Distance-Weighted OBI (w_i = exp(-0.15 * i) for i = 0..19)
  4. EMA Smoothing (period=5, alpha=2/(5+1)) & Z-Score (z_window=20, min 10 samples)
  5. Order Flow Imbalance (OFI) on cleaned bid/ask volumes
  6. Volume-Weighted Mid Price (Micro-Price)
  7. Signal Confirmation & 3-Tick Persistence Check
  8. Cross-Module Veto (BTC dump guard / negative spot-perp basis <= -0.10) & Confidence Boost (+15)
  9. Dynamic Weight Scaling (dyn_weight in [0.5, 3.0], default 1.0 until >= 5 outcomes)
"""

from collections import deque
import json
import math
import sys
import time
from typing import Any, Deque, Dict, List, Optional, Tuple


Level = Tuple[float, float]


def _normalize_levels(raw: Any, depth: int = 20, descending: bool = False) -> List[Level]:
    """Parses [[price, qty], ...] safely into positive float tuples capped at depth."""
    if not isinstance(raw, list):
        return []
    out: List[Level] = []
    for row in raw:
        if isinstance(row, (list, tuple)) and len(row) >= 2:
            try:
                p = float(row[0])
                q = float(row[1])
            except (TypeError, ValueError):
                continue
        elif isinstance(row, dict):
            try:
                p = float(row.get("price", row.get("p", 0)))
                q = float(row.get("qty", row.get("volume", row.get("v", 0))))
            except (TypeError, ValueError):
                continue
        else:
            continue
        if math.isfinite(p) and math.isfinite(q) and p > 0.0 and q > 0.0:
            out.append((p, q))
    out.sort(key=lambda x: x[0], reverse=descending)
    return out[:depth]


class AccurateOBIEngine:
    def __init__(
        self,
        depth: int = 20,
        decay_lambda: float = 0.15,
        ema_period: int = 5,
        z_window: int = 20,
        z_min_samples: int = 10,
        z_threshold: float = 1.5,
        obi_threshold: float = 0.35,
        spread_limit_pct: float = 0.05,
        spoof_share_threshold: float = 0.40,
        spoof_window_sec: float = 5.0,
        tracker_ttl_sec: float = 10.0,
        persistence_count: int = 3,
        max_outcomes: int = 50,
    ) -> None:
        self.depth = depth
        self.decay_lambda = decay_lambda
        self.ema_period = max(2, int(ema_period))
        self.alpha = 2.0 / (self.ema_period + 1.0)
        self.z_window = max(10, int(z_window))
        self.z_min_samples = max(2, int(z_min_samples))
        self.z_threshold = float(z_threshold)
        self.obi_threshold = float(obi_threshold)
        self.spread_limit_pct = float(spread_limit_pct)
        self.spoof_share_threshold = float(spoof_share_threshold)
        self.spoof_window_sec = float(spoof_window_sec)
        self.tracker_ttl_sec = float(tracker_ttl_sec)
        self.persistence_count = max(1, int(persistence_count))

        # Spoofing trackers: price_key -> {qty, first_seen, last_seen, share, active_in_prev, flagged_until}
        self._bid_tracker: Dict[str, Dict[str, Any]] = {}
        self._ask_tracker: Dict[str, Dict[str, Any]] = {}

        # Rolling signal state
        self._obi_ema: Optional[float] = None
        self._ema_history: Deque[float] = deque(maxlen=self.z_window)
        self._prev_bid_vol: Optional[float] = None
        self._prev_ask_vol: Optional[float] = None

        # 3-tick persistence state
        self._last_raw_signal: int = 0
        self._raw_streak: int = 0

        # Rolling trade outcomes (1 = win, 0 = loss)
        self._outcomes: Deque[int] = deque(maxlen=max_outcomes)

        self._last_result: Optional[Dict[str, Any]] = None

    def record_outcome(self, outcome: Any) -> float:
        """Records a trade outcome (1 for win, 0 for loss) and returns updated dyn_weight."""
        try:
            val = 1 if float(outcome) >= 0.5 else 0
            self._outcomes.append(val)
        except (TypeError, ValueError):
            pass
        return self.get_dyn_weight()

    def get_win_rate(self) -> Optional[float]:
        if not self._outcomes:
            return None
        return sum(self._outcomes) / len(self._outcomes)

    def get_dyn_weight(self) -> float:
        if len(self._outcomes) < 5:
            return 1.0
        win_rate = sum(self._outcomes) / len(self._outcomes)
        return round(max(0.5, min(3.0, 0.5 + (win_rate * 2.5))), 2)

    @staticmethod
    def _price_key(price: float) -> str:
        return f"{price:.8f}"

    def _cleanup_tracker(self, tracker: Dict[str, Dict[str, Any]], now_ts: float) -> None:
        stale_keys = [k for k, v in tracker.items() if (now_ts - v["last_seen"]) > self.tracker_ttl_sec]
        for k in stale_keys:
            del tracker[k]

    def _detect_and_clean_side(
        self,
        levels: List[Level],
        tracker: Dict[str, Dict[str, Any]],
        now_ts: float,
    ) -> Tuple[List[Level], bool, List[float]]:
        """
        Detects spoofing walls on one side of the top-20 book.
        A level accounting for >40% of total side volume that disappears or updates
        within 5 seconds sets spoof_detected=True and is excluded from calculation.
        Tracker entries older than 10 seconds are pruned.
        """
        self._cleanup_tracker(tracker, now_ts)
        total_vol = sum(q for _, q in levels)
        curr_map: Dict[str, Level] = {self._price_key(p): (p, q) for p, q in levels}

        spoof_detected = False
        excluded_prices: List[float] = []
        excluded_keys = set()

        # 1) Check previously tracked large levels (>40%) that disappeared or updated within 5s
        for key, entry in list(tracker.items()):
            age_since_first = now_ts - entry["first_seen"]
            was_large = entry["share"] > self.spoof_share_threshold

            if entry.get("flagged_until", 0.0) > now_ts and key in curr_map:
                spoof_detected = True
                excluded_keys.add(key)
                excluded_prices.append(curr_map[key][0])

            if not was_large or not entry.get("active_in_prev", False):
                continue

            if age_since_first <= self.spoof_window_sec:
                if key not in curr_map:
                    # Large wall vanished within 5 seconds
                    spoof_detected = True
                    entry["flagged_until"] = now_ts + self.spoof_window_sec
                    entry["active_in_prev"] = False
                    excluded_keys.add(key)
                    excluded_prices.append(entry["price"])
                else:
                    _, curr_qty = curr_map[key]
                    prev_qty = entry["qty"]
                    # Large wall materially updated/pulled within 5 seconds
                    if abs(curr_qty - prev_qty) / (prev_qty + 1e-9) > 1e-6:
                        spoof_detected = True
                        entry["flagged_until"] = now_ts + self.spoof_window_sec
                        excluded_keys.add(key)
                        excluded_prices.append(curr_map[key][0])

        # 2) Mark disappeared entries inactive and update tracker for current levels
        for key, entry in tracker.items():
            if key not in curr_map:
                entry["active_in_prev"] = False

        for key, (price, qty) in curr_map.items():
            share = (qty / total_vol) if total_vol > 0.0 else 0.0
            prev = tracker.get(key)
            if prev is None:
                tracker[key] = {
                    "price": price,
                    "qty": qty,
                    "share": share,
                    "first_seen": now_ts,
                    "last_seen": now_ts,
                    "active_in_prev": True,
                    "flagged_until": 0.0,
                }
            else:
                age_since_first = now_ts - prev["first_seen"]
                qty_changed = abs(qty - prev["qty"]) / (prev["qty"] + 1e-9) > 1e-6
                # Newly appearing or updated >40% wall within 5 seconds
                if share > self.spoof_share_threshold and qty_changed and age_since_first <= self.spoof_window_sec:
                    spoof_detected = True
                    excluded_keys.add(key)
                    excluded_prices.append(price)
                    prev["flagged_until"] = now_ts + self.spoof_window_sec
                prev["qty"] = qty
                prev["share"] = max(prev["share"], share) if age_since_first <= self.spoof_window_sec else share
                prev["last_seen"] = now_ts
                prev["active_in_prev"] = True

        cleaned = [(p, q) for p, q in levels if self._price_key(p) not in excluded_keys]
        return cleaned, spoof_detected, excluded_prices

    def update(self, snapshot: Dict[str, Any]) -> Dict[str, Any]:
        # Allow optional dynamic tuning parameters from Node/UI
        if "ema_period" in snapshot and snapshot["ema_period"] is not None:
            try:
                new_period = max(2, min(50, int(snapshot["ema_period"])))
                if new_period != self.ema_period:
                    self.ema_period = new_period
                    self.alpha = 2.0 / (self.ema_period + 1.0)
            except (TypeError, ValueError):
                pass
        if "z_threshold" in snapshot and snapshot["z_threshold"] is not None:
            try:
                self.z_threshold = max(0.5, min(5.0, float(snapshot["z_threshold"])))
            except (TypeError, ValueError):
                pass

        # Optional trade outcome feedback (1 win / 0 loss)
        raw_outcome = snapshot.get("trade_outcome", snapshot.get("outcome"))
        if raw_outcome is not None:
            self.record_outcome(raw_outcome)

        raw_ts = snapshot.get("ts", snapshot.get("timestamp"))
        if raw_ts is not None:
            try:
                ts_val = float(raw_ts)
                # Normalize ms timestamps to seconds
                now_ts = ts_val / 1000.0 if ts_val > 1e11 else ts_val
            except (TypeError, ValueError):
                now_ts = time.time()
        else:
            now_ts = time.time()

        btc_dump_guard = bool(snapshot.get("btc_dump_guard", snapshot.get("btcDumpGuard", False)))
        try:
            spot_perp_basis = float(snapshot.get("spot_perp_basis", snapshot.get("spotPerpBasis", 0.0)) or 0.0)
        except (TypeError, ValueError):
            spot_perp_basis = 0.0
        try:
            beta_support = float(snapshot.get("beta_support", snapshot.get("betaSupport", 0.0)) or 0.0)
        except (TypeError, ValueError):
            beta_support = 0.0
        try:
            oi_support = float(snapshot.get("oi_support", snapshot.get("oiSupport", 0.0)) or 0.0)
        except (TypeError, ValueError):
            oi_support = 0.0

        raw_bids = _normalize_levels(snapshot.get("bids", []), depth=self.depth, descending=True)
        raw_asks = _normalize_levels(snapshot.get("asks", []), depth=self.depth, descending=False)

        dyn_weight = self.get_dyn_weight()
        win_rate = self.get_win_rate()

        if not raw_bids or not raw_asks:
            result = {
                "symbol": str(snapshot.get("symbol", "DEFAULT")).upper(),
                "signal": "NEUTRAL",
                "raw_signal": 0,
                "reason": "EMPTY_ORDERBOOK",
                "obi_weighted": 0.0,
                "obi_ema": round(self._obi_ema, 6) if self._obi_ema is not None else 0.0,
                "z_score": 0.0,
                "ofi": 0.0,
                "micro_price": 0.0,
                "mid_price": 0.0,
                "spread_pct": 0.0,
                "spoof_detected": False,
                "confidence": 0,
                "dyn_weight": dyn_weight,
                "persistence_streak": 0,
                "persistence_required": self.persistence_count,
                "veto_applied": False,
                "confidence_boosted": False,
                "ema_period": self.ema_period,
                "z_threshold": round(self.z_threshold, 2),
                "outcomes_count": len(self._outcomes),
                "win_rate": round(win_rate * 100.0, 2) if win_rate is not None else None,
                "bid_vol_clean": 0.0,
                "ask_vol_clean": 0.0,
                "ts": round(now_ts * 1000),
            }
            self._last_result = result
            return result

        # 1. Spoofing Wall Detector
        clean_bids, bid_spoof, bid_excluded = self._detect_and_clean_side(raw_bids, self._bid_tracker, now_ts)
        clean_asks, ask_spoof, ask_excluded = self._detect_and_clean_side(raw_asks, self._ask_tracker, now_ts)
        spoof_detected = bid_spoof or ask_spoof

        # Use cleaned levels; if an entire side was purged, keep safe reference for spread only
        eval_bids = clean_bids if clean_bids else raw_bids
        eval_asks = clean_asks if clean_asks else raw_asks

        best_bid_p, best_bid_v = eval_bids[0]
        best_ask_p, best_ask_v = eval_asks[0]

        # 2. Spread Guard
        mid_price = (best_bid_p + best_ask_p) / 2.0
        spread_pct = ((best_ask_p - best_bid_p) / mid_price) * 100.0 if mid_price > 0.0 else 0.0

        # 6. Volume-Weighted Mid Price (Micro-Price)
        micro_price = (best_bid_p * best_ask_v + best_ask_p * best_bid_v) / (best_bid_v + best_ask_v + 1e-9)

        if spread_pct > self.spread_limit_pct:
            # Spread too wide — return NEUTRAL immediately without polluting persistence streak
            self._last_raw_signal = 0
            self._raw_streak = 0
            result = {
                "symbol": str(snapshot.get("symbol", "DEFAULT")).upper(),
                "signal": "NEUTRAL",
                "raw_signal": 0,
                "reason": "HIGH_SPREAD",
                "obi_weighted": 0.0,
                "obi_ema": round(self._obi_ema, 6) if self._obi_ema is not None else 0.0,
                "z_score": 0.0,
                "ofi": 0.0,
                "micro_price": round(micro_price, 8),
                "mid_price": round(mid_price, 8),
                "spread_pct": round(spread_pct, 6),
                "spoof_detected": spoof_detected,
                "excluded_levels_count": len(bid_excluded) + len(ask_excluded),
                "confidence": 0,
                "dyn_weight": dyn_weight,
                "persistence_streak": 0,
                "persistence_required": self.persistence_count,
                "veto_applied": True,
                "confidence_boosted": False,
                "ema_period": self.ema_period,
                "z_threshold": round(self.z_threshold, 2),
                "outcomes_count": len(self._outcomes),
                "win_rate": round(win_rate * 100.0, 2) if win_rate is not None else None,
                "bid_vol_clean": round(sum(q for _, q in eval_bids), 4),
                "ask_vol_clean": round(sum(q for _, q in eval_asks), 4),
                "ts": round(now_ts * 1000),
            }
            self._last_result = result
            return result

        # 3. Distance-Weighted OBI (w_i = exp(-0.15 * i) for i = 0..19)
        weighted_bid = 0.0
        weighted_ask = 0.0
        for i, (_, qty) in enumerate(eval_bids[: self.depth]):
            w_i = math.exp(-self.decay_lambda * i)
            weighted_bid += w_i * qty
        for i, (_, qty) in enumerate(eval_asks[: self.depth]):
            w_i = math.exp(-self.decay_lambda * i)
            weighted_ask += w_i * qty

        obi_weighted = (weighted_bid - weighted_ask) / (weighted_bid + weighted_ask + 1e-9)

        # 4. EMA Smoothing (period=5, alpha=2/(5+1)) & Z-Score (z_window=20, min 10)
        if self._obi_ema is None:
            self._obi_ema = obi_weighted
        else:
            self._obi_ema = (self.alpha * obi_weighted) + ((1.0 - self.alpha) * self._obi_ema)

        self._ema_history.append(self._obi_ema)
        z_score = 0.0
        if len(self._ema_history) >= self.z_min_samples:
            mean_val = sum(self._ema_history) / len(self._ema_history)
            variance = sum((x - mean_val) ** 2 for x in self._ema_history) / len(self._ema_history)
            std_val = math.sqrt(variance)
            z_score = (self._obi_ema - mean_val) / (std_val + 1e-6)

        # 5. Order Flow Imbalance (OFI) on cleaned bid/ask volumes
        curr_bid_vol = sum(q for _, q in eval_bids)
        curr_ask_vol = sum(q for _, q in eval_asks)
        if self._prev_bid_vol is None or self._prev_ask_vol is None:
            ofi = 0.0
        else:
            ofi = (curr_bid_vol - self._prev_bid_vol) - (curr_ask_vol - self._prev_ask_vol)
        self._prev_bid_vol = curr_bid_vol
        self._prev_ask_vol = curr_ask_vol

        # 7. Signal Confirmation & 3-Tick Persistence Check
        if (
            self._obi_ema > self.obi_threshold
            and z_score > self.z_threshold
            and ofi > 0.0
            and micro_price > mid_price
        ):
            raw_signal = 1
        elif (
            self._obi_ema < -self.obi_threshold
            and z_score < -self.z_threshold
            and ofi < 0.0
            and micro_price < mid_price
        ):
            raw_signal = -1
        else:
            raw_signal = 0

        if raw_signal != 0 and raw_signal == self._last_raw_signal:
            self._raw_streak += 1
        elif raw_signal != 0:
            self._last_raw_signal = raw_signal
            self._raw_streak = 1
        else:
            self._last_raw_signal = 0
            self._raw_streak = 0

        signal = "NEUTRAL"
        reason = "NO_SIGNAL"
        if raw_signal == 1:
            if self._raw_streak >= self.persistence_count:
                signal = "LONG"
                reason = "CONFIRMED_LONG"
            else:
                reason = f"PERSISTENCE_WAIT_{self._raw_streak}/{self.persistence_count}"
        elif raw_signal == -1:
            if self._raw_streak >= self.persistence_count:
                signal = "SHORT"
                reason = "CONFIRMED_SHORT"
            else:
                reason = f"PERSISTENCE_WAIT_{self._raw_streak}/{self.persistence_count}"
        elif len(self._ema_history) < self.z_min_samples:
            reason = f"WARMING_ZSCORE_{len(self._ema_history)}/{self.z_min_samples}"

        # 8. Cross-Module Veto & Confidence Boost
        veto_applied = False
        if signal == "LONG" and (btc_dump_guard or spot_perp_basis <= -0.10):
            signal = "NEUTRAL"
            veto_applied = True
            reason = "BTC_DUMP_GUARD" if btc_dump_guard else "NEGATIVE_BASIS"

        confidence = int(min(100, abs(self._obi_ema) * 100.0))
        confidence_boosted = False
        if signal == "LONG" and beta_support > 0.0 and oi_support > 0.0:
            confidence = int(min(100, confidence + 15))
            confidence_boosted = True
        elif signal == "SHORT" and beta_support < 0.0 and oi_support < 0.0:
            confidence = int(min(100, confidence + 15))
            confidence_boosted = True

        result = {
            "symbol": str(snapshot.get("symbol", "DEFAULT")).upper(),
            "signal": signal,
            "raw_signal": raw_signal,
            "reason": reason,
            "obi_weighted": round(obi_weighted, 6),
            "obi_ema": round(self._obi_ema, 6),
            "z_score": round(z_score, 4),
            "ofi": round(ofi, 4),
            "micro_price": round(micro_price, 8),
            "mid_price": round(mid_price, 8),
            "spread_pct": round(spread_pct, 6),
            "spoof_detected": spoof_detected,
            "excluded_levels_count": len(bid_excluded) + len(ask_excluded),
            "confidence": confidence,
            "dyn_weight": dyn_weight,
            "persistence_streak": self._raw_streak,
            "persistence_required": self.persistence_count,
            "veto_applied": veto_applied,
            "confidence_boosted": confidence_boosted,
            "ema_period": self.ema_period,
            "z_threshold": round(self.z_threshold, 2),
            "samples_count": len(self._ema_history),
            "outcomes_count": len(self._outcomes),
            "win_rate": round(win_rate * 100.0, 2) if win_rate is not None else None,
            "bid_vol_clean": round(curr_bid_vol, 4),
            "ask_vol_clean": round(curr_ask_vol, 4),
            "ts": round(now_ts * 1000),
        }
        self._last_result = result
        return result


def main() -> None:
    """Line-by-line JSON streaming loop over stdin/stdout with per-symbol state isolation."""
    engines: Dict[str, AccurateOBIEngine] = {}
    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        req_id = None
        try:
            payload = json.loads(text)
            if not isinstance(payload, dict):
                raise ValueError("Expected JSON object snapshot")
            req_id = payload.get("reqId")
            sym = str(payload.get("symbol", "DEFAULT")).upper().strip() or "DEFAULT"
            if sym not in engines:
                engines[sym] = AccurateOBIEngine()
            engine = engines[sym]

            if payload.get("cmd") == "record_outcome":
                dw = engine.record_outcome(payload.get("outcome"))
                out: Dict[str, Any] = {
                    "ok": True,
                    "symbol": sym,
                    "dyn_weight": dw,
                    "outcomes_count": len(engine._outcomes),
                    "win_rate": round((engine.get_win_rate() or 0.0) * 100.0, 2)
                    if engine.get_win_rate() is not None
                    else None,
                }
            else:
                out = engine.update(payload)

            if req_id is not None:
                out["reqId"] = req_id
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            err_obj: Dict[str, Any] = {
                "signal": "NEUTRAL",
                "raw_signal": 0,
                "reason": f"ENGINE_ERROR: {exc}",
                "error": str(exc),
                "spoof_detected": False,
                "confidence": 0,
                "dyn_weight": 1.0,
            }
            if req_id is not None:
                err_obj["reqId"] = req_id
            sys.stdout.write(json.dumps(err_obj) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
