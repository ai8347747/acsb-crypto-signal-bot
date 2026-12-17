# ACSB 24/7 Continuous Scanner & Forward-Test Deployment Guide

## 1. Environment Configuration
Copy `.env.example` to `.env` and populate your runtime keys (never commit `.env` to Git):

- `TELEGRAM_BOT_TOKEN` — Telegram Bot API token
- `TELEGRAM_CHAT_ID` — Channel or group ID for trade signals, TP/SL updates, and 6-hour heartbeats
- `TELEGRAM_ADMIN_CHAT_ID` — Optional admin chat ID for instant critical error alerts (falls back to `TELEGRAM_CHAT_ID`)
- `FIREBASE_SERVICE_ACCOUNT` — JSON string of Firebase Admin service account for Firestore forward-test persistence (`acsb_forward_test/state`), with automatic local fallback in `./data/forward-test-state.json`
- `BINANCE_API_KEY` / `BINANCE_API_SECRET` — Optional exchange API keys (public endpoints work keylessly with Binance Futures -> Bybit -> Binance Spot failover)
- `ENTRY_TIMEFRAME` (`15m` or `5m`), `SCAN_INTERVAL_MS` (`60000`), `COIN_COOLDOWN_HOURS` (`4`), `MAX_ACTIVE_SIGNALS` (`5`), `ROUND_TRIP_FEE_PCT` (`0.1`)

## 2. Docker Compose Deployment (Recommended for VPS)
```bash
docker compose up -d --build
docker compose logs -f acsb-scanner-worker
```
Health endpoints:
- Web Dashboard + API: `http://localhost:3000/api/healthz`
- Dedicated 24/7 Scanner Health: `http://localhost:3002/healthz`

## 3. PM2 VPS Deployment
```bash
npm install
npm run build
mkdir -p logs data
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```
Verify live worker status:
```bash
pm2 status
pm2 logs acsb-24-7-scanner
```
