#!/usr/bin/env node
/**
 * ACSB 24/7 Cloud Worker (GitHub Actions + Firebase Admin SDK + super_ten_engine.py)
 *
 * Designed for stateless serverless execution via `--single-run`:
 *   node bot_worker.js --single-run
 *
 * Zero Termux, zero PM2, zero always-on browser required.
 * Strictly append-only persistence in Firestore:
 *   - signals_history      (every evaluated LONG/SHORT/NEUTRAL/VETOED signal snapshot)
 *   - trades_portfolio     (every opened, TP1/TP2/TP3, BE, and soft-closed SL trade)
 *   - indicator_settings   (deduplication cooldown keys + SUPER TEN dyn_weight snapshots)
 *   - postmortem_logs      (root-cause log entries on SL closes)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { SuperTenBridge } from './superTenBridge.js';
import {
  appendPermanentSignal,
  appendPermanentTrade,
  appendPermanentPostMortem,
  appendPermanentSettings,
  getDateKeyDhaka
} from './permanentLog.js';
import {
  buildNewSignalTelegramMessage,
  buildFollowUpTelegramMessage,
  getAppBaseUrl
} from './telegramDeepLinks.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Lightweight optional .env loader (no external dependency required)
try {
  const envRaw = await fs.readFile(path.join(__dirname, '.env'), 'utf8');
  for (const line of envRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
} catch {
  // .env is optional (GitHub Actions injects Secrets directly into process.env)
}

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'acsb-crypto-bot';
const SINGLE_RUN = process.argv.includes('--single-run');
const ENTRY_TIMEFRAME = (process.env.SCAN_TIMEFRAME || '15m').trim();
const DEFAULT_LEVERAGE = Math.max(1, Number(process.env.DEFAULT_LEVERAGE || 10));
const LOOP_INTERVAL_MS = 15_000;
const MAX_RUNTIME_MS = Math.max(60_000, Number(process.env.MAX_RUNTIME_MS || 5 * 60 * 60 * 1000));
const EXCHANGE_INFO_CACHE_TTL_MS = 30 * 60 * 1000;
const SCAN_BATCH_SIZE = Math.max(1, Math.min(8, Number(process.env.SCAN_BATCH_SIZE || 4)));
const SCAN_BATCH_DELAY_MS = Math.max(100, Number(process.env.SCAN_BATCH_DELAY_MS || 350));
const MAX_ACTIVE_TRADES = Math.max(1, Number(process.env.MAX_ACTIVE_TRADES || 12));

const DEFAULT_SYMBOLS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT',
  'TRXUSDT', 'DOTUSDT', 'LTCUSDT', 'BCHUSDT', 'NEARUSDT'
];

const BINANCE_REST_HOSTS = [
  'https://fapi.binance.com',
  'https://api.binance.com',
  'https://data-api.binance.vision'
];

const COL_SIGNALS = 'signals_history';
const COL_TRADES = 'trades_portfolio';
const COL_SETTINGS = 'indicator_settings';
const COL_POSTMORTEM = 'postmortem_logs';

let cachedUniverseSymbols = [];
let cachedUniverseAtMs = 0;
let rateLimitPauseUntilMs = 0;
let stopRequested = false;

async function fetchAllActiveFuturesPairs() {
  const now = Date.now();
  if (cachedUniverseSymbols.length > 0 && now - cachedUniverseAtMs < EXCHANGE_INFO_CACHE_TTL_MS) {
    return cachedUniverseSymbols;
  }

  // Primary: ALL active USDT perpetual futures pairs from Binance Futures
  const fapiInfo = await fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/exchangeInfo', 10000);
  if (Array.isArray(fapiInfo?.symbols) && fapiInfo.symbols.length > 0) {
    const pairs = fapiInfo.symbols
      .filter(
        (s) =>
          s &&
          s.status === 'TRADING' &&
          s.contractType === 'PERPETUAL' &&
          s.quoteAsset === 'USDT' &&
          typeof s.symbol === 'string' &&
          /^[A-Z0-9]+USDT$/.test(s.symbol)
      )
      .map((s) => s.symbol);
    if (pairs.length > 0) {
      cachedUniverseSymbols = Array.from(new Set(pairs)).sort();
      cachedUniverseAtMs = now;
      console.log(`[Worker] Discovered ${cachedUniverseSymbols.length} active USDT perpetual futures pairs.`);
      return cachedUniverseSymbols;
    }
  }

  // Fallback: Binance Spot / Vision USDT trading pairs
  for (const host of ['https://api.binance.com', 'https://data-api.binance.vision']) {
    const info = await fetchJsonWithTimeout(`${host}/api/v3/exchangeInfo`, 10000);
    if (Array.isArray(info?.symbols) && info.symbols.length > 0) {
      const pairs = info.symbols
        .filter(
          (s) =>
            s &&
            s.status === 'TRADING' &&
            s.quoteAsset === 'USDT' &&
            s.isSpotTradingAllowed !== false &&
            typeof s.symbol === 'string' &&
            /^[A-Z0-9]+USDT$/.test(s.symbol)
        )
        .map((s) => s.symbol);
      if (pairs.length > 0) {
        cachedUniverseSymbols = Array.from(new Set(pairs)).sort();
        cachedUniverseAtMs = now;
        console.log(`[Worker] Futures exchangeInfo unavailable — loaded ${cachedUniverseSymbols.length} active USDT pairs via ${host}.`);
        return cachedUniverseSymbols;
      }
    }
  }

  return cachedUniverseSymbols.length > 0 ? cachedUniverseSymbols : DEFAULT_SYMBOLS;
}

async function resolveScanSymbols() {
  const raw = (process.env.SCAN_SYMBOLS || '').trim();
  if (raw && raw.toUpperCase() !== 'ALL') {
    const list = raw
      .split(',')
      .map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
      .filter(Boolean)
      .map((s) => (s.endsWith('USDT') ? s : `${s}USDT`));
    if (list.length > 0) return Array.from(new Set(list));
  }
  return fetchAllActiveFuturesPairs();
}

function formatPair(symbol) {
  const clean = String(symbol || '').toUpperCase();
  return clean.endsWith('USDT') ? `${clean.slice(0, -4)}/USDT` : clean;
}

function formatPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.01) return n.toFixed(5);
  return n.toFixed(7);
}

function computeRoiPct(direction, entryPrice, targetPrice, leverageNum) {
  const ep = Number(entryPrice);
  const tp = Number(targetPrice);
  const lev = Number(leverageNum) > 0 ? Number(leverageNum) : 1;
  if (!Number.isFinite(ep) || ep <= 0 || !Number.isFinite(tp) || tp <= 0) return 0;
  const move = direction === 'LONG' ? (tp - ep) / ep : (ep - tp) / ep;
  return Number((move * lev * 100).toFixed(2));
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Firebase Admin SDK initialization (via FIREBASE_SERVICE_ACCOUNT JSON secret)
// ---------------------------------------------------------------------------

let firestoreUnavailableInRun = false;
let firestoreWarningPrinted = false;

function isFirestoreDisabledError(err) {
  const code = err?.code;
  const text = `${String(err?.message || '')} ${String(err?.details || '')}`;
  return (
    code === 7 ||
    code === 'permission-denied' ||
    /Cloud Firestore API has not been used|firestore\.googleapis\.com|SERVICE_DISABLED|PERMISSION_DENIED/i.test(text)
  );
}

function handleWorkerFirestoreError(context, err) {
  if (isFirestoreDisabledError(err)) {
    firestoreUnavailableInRun = true;
    if (!firestoreWarningPrinted) {
      firestoreWarningPrinted = true;
      console.warn(
        `[Worker] Cloud Firestore API disabled or denied on ${FIREBASE_PROJECT_ID} — continuing with local JSONL & Telegram. Enable at https://console.developers.google.com/apis/api/firestore.googleapis.com/overview?project=${FIREBASE_PROJECT_ID}`
      );
    }
    return;
  }
  console.warn(`[Worker] Firestore ${context} warning:`, err?.message || err);
}

async function safeFirestoreSet(db, collectionName, docId, payload) {
  if (!db || firestoreUnavailableInRun) return false;
  try {
    await db.collection(collectionName).doc(docId).set(payload, { merge: true });
    return true;
  } catch (err) {
    handleWorkerFirestoreError(`write ${collectionName}/${docId}`, err);
    return false;
  }
}

function initFirebaseAdmin() {
  try {
    if (getApps().length > 0) {
      return getFirestore(getApp());
    }
    const rawSa = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    const rawCredPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();

    if (rawSa) {
      const sa = JSON.parse(rawSa);
      if (typeof sa.private_key === 'string' && !sa.private_key.includes('\n')) {
        sa.private_key = sa.private_key.replace(/\\n/g, '\n');
      }
      const app = initializeApp({
        credential: cert(sa),
        projectId: sa.project_id || FIREBASE_PROJECT_ID
      });
      console.log(`[Worker] Firebase Admin initialized (project=${sa.project_id || FIREBASE_PROJECT_ID}).`);
      return getFirestore(app);
    }

    if (rawCredPath) {
      const app = initializeApp({ projectId: FIREBASE_PROJECT_ID });
      console.log(`[Worker] Firebase Admin initialized via GOOGLE_APPLICATION_CREDENTIALS.`);
      return getFirestore(app);
    }

    console.warn('[Worker] FIREBASE_SERVICE_ACCOUNT not set — running in local JSONL fallback mode.');
    return null;
  } catch (err) {
    console.warn('[Worker] Firebase Admin init failed:', err?.message || err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Resilient Live Market Data Fetchers (Binance Futures -> Spot -> Vision Mirror)
// ---------------------------------------------------------------------------

async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
  const waitMs = rateLimitPauseUntilMs - Date.now();
  if (waitMs > 0) {
    await sleep(Math.min(waitMs, 60_000));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (res.status === 429 || res.status === 418) {
      const retryAfterSec = Number(res.headers.get('retry-after') || 0);
      const backoffMs =
        retryAfterSec > 0
          ? retryAfterSec * 1000
          : res.status === 418
          ? 120_000
          : 20_000;
      rateLimitPauseUntilMs = Math.max(rateLimitPauseUntilMs, Date.now() + backoffMs);
      console.warn(`[Worker] Exchange rate limit HTTP ${res.status} — backing off ${Math.round(backoffMs / 1000)}s`);
      return null;
    }
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseKlines(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((k) => Array.isArray(k) && k.length >= 6)
    .map((k) => ({
      time: Number(k[0]),
      openTime: Number(k[0]),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
      closeTime: Number(k[6] || k[0]),
      takerBuyBase: Number(k[9] || 0)
    }))
    .filter((b) => Number.isFinite(b.close) && b.close > 0);
}

async function fetchKlines(symbol, interval, limit = 160) {
  for (const host of BINANCE_REST_HOSTS) {
    const prefix = host.includes('fapi.') ? '/fapi/v1/klines' : '/api/v3/klines';
    const url = `${host}${prefix}?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    const raw = await fetchJsonWithTimeout(url, 6000);
    const parsed = parseKlines(raw);
    if (parsed.length >= 30) return parsed;
  }
  return [];
}

async function fetchOrderbookL2(symbol, limit = 20) {
  for (const host of BINANCE_REST_HOSTS) {
    const prefix = host.includes('fapi.') ? '/fapi/v1/depth' : '/api/v3/depth';
    const url = `${host}${prefix}?symbol=${encodeURIComponent(symbol)}&limit=${limit}`;
    const d = await fetchJsonWithTimeout(url, 5000);
    if (Array.isArray(d?.bids) && Array.isArray(d?.asks) && d.bids.length > 0 && d.asks.length > 0) {
      return {
        bids: d.bids.slice(0, limit).map((r) => [parseFloat(r[0]), parseFloat(r[1])]),
        asks: d.asks.slice(0, limit).map((r) => [parseFloat(r[0]), parseFloat(r[1])])
      };
    }
  }
  return { bids: [], asks: [] };
}

async function fetchLivePrices(symbols) {
  const map = {};
  for (const host of BINANCE_REST_HOSTS) {
    const prefix = host.includes('fapi.') ? '/fapi/v1/ticker/price' : '/api/v3/ticker/price';
    const raw = await fetchJsonWithTimeout(`${host}${prefix}`, 6000);
    if (Array.isArray(raw) && raw.length > 0) {
      const symSet = new Set(symbols);
      for (const row of raw) {
        if (row?.symbol && symSet.has(row.symbol)) {
          const p = parseFloat(row.price);
          if (Number.isFinite(p) && p > 0) map[row.symbol] = p;
        }
      }
      if (Object.keys(map).length > 0) return map;
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Telegram Dispatch Helper (standardized ACSB header + dual deep links)
// ---------------------------------------------------------------------------

async function sendTelegram(html, options = {}) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) {
    return { ok: false, skipped: true, messageId: null };
  }

  const payload = {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (options.reply_markup) payload.reply_markup = options.reply_markup;
  if (Number.isFinite(Number(options.reply_to_message_id)) && Number(options.reply_to_message_id) > 0) {
    payload.reply_to_message_id = Math.floor(Number(options.reply_to_message_id));
    payload.allow_sending_without_reply = true;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      console.error(`[Telegram] Error HTTP ${res.status}: ${json?.description || res.statusText}`);
      return { ok: false, skipped: false, messageId: null, error: json?.description || res.statusText };
    }
    return { ok: true, skipped: false, messageId: Number(json?.result?.message_id) || null };
  } catch (err) {
    console.error('[Telegram] Network failure:', err?.message || err);
    return { ok: false, skipped: false, messageId: null, error: err?.message || String(err) };
  }
}

// ---------------------------------------------------------------------------
// Core Single Scan Cycle
// ---------------------------------------------------------------------------

async function runSingleScanCycle(db, bridge, runStartedAtMs = Date.now()) {
  const startedAt = Date.now();
  const symbols = await resolveScanSymbols();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const appBaseUrl = getAppBaseUrl();
  console.log(
    `[Worker] Starting scan cycle | Symbols=${symbols.length} | Batch=${SCAN_BATCH_SIZE} | TF=${ENTRY_TIMEFRAME} | AppURL=${appBaseUrl} | Firestore=${db ? 'CONNECTED' : 'LOCAL_JSONL'}`
  );

  // 1. Load cooldown dedup keys & active open trades from Firestore
  let cooldownMap = {};
  let activeTrades = [];
  if (db && !firestoreUnavailableInRun) {
    try {
      const cdSnap = await db.collection(COL_SETTINGS).doc('worker_cooldowns').get();
      if (cdSnap.exists) {
        const rawKeys = cdSnap.data()?.keys;
        if (rawKeys && typeof rawKeys === 'object') cooldownMap = { ...rawKeys };
      }
    } catch (err) {
      handleWorkerFirestoreError('read worker_cooldowns', err);
    }

    if (!firestoreUnavailableInRun) {
      try {
        const activeSnap = await db
          .collection(COL_TRADES)
          .where('archived', '==', false)
          .limit(60)
          .get();
        activeTrades = activeSnap.docs.map((d) => ({ doc_id: d.id, ...d.data() }));
      } catch (err) {
        handleWorkerFirestoreError('read active trades', err);
      }
    }
  }

  // 2. Fetch live prices & BTC benchmark candles
  const [livePrices, btcCandles] = await Promise.all([
    fetchLivePrices(symbols.includes('BTCUSDT') ? symbols : ['BTCUSDT', ...symbols]),
    fetchKlines('BTCUSDT', ENTRY_TIMEFRAME, 160)
  ]);

  let updatedTrades = 0;
  let newSignalsEmitted = 0;
  let snapshotsRecorded = 0;
  const latestDynWeights = {};
  const activeSymbols = new Set(activeTrades.map((t) => String(t.symbol || '').toUpperCase()));

  // 3. Evaluate existing open trades for TP1 / TP2 / TP3 / BE / SL updates
  for (const trade of activeTrades) {
    const sym = String(trade.symbol || '').toUpperCase();
    const px = livePrices[sym];
    if (!Number.isFinite(px) || px <= 0) continue;

    const isLong = trade.direction === 'LONG';
    const entryPrice = Number(trade.entryPrice || 0);
    const stopLossPrice = Number(trade.stopLossPrice || 0);
    const lev = Number(trade.leverageNum || DEFAULT_LEVERAGE);
    const targets = Array.isArray(trade.targets) ? trade.targets.map((t) => ({ ...t })) : [];
    if (entryPrice <= 0 || stopLossPrice <= 0 || targets.length === 0) continue;

    let highestTpHit = Number(trade.highestTpHit || 0);
    let breakevenActive = Boolean(trade.breakevenActive);
    let nextSl = stopLossPrice;
    let stoppedOut = Boolean(trade.stoppedOut);
    let status = trade.raw_status || trade.status || 'MONITORING';
    let archived = Boolean(trade.archived);
    let changed = false;

    const tp1AlertSent = Boolean(trade.tp1AlertSent);
    const tp2AlertSent = Boolean(trade.tp2AlertSent);
    const beAlertSent = Boolean(trade.beAlertSent);
    const slAlertSent = Boolean(trade.slAlertSent);

    const nextFlags = {
      newAlertSent: Boolean(trade.newAlertSent ?? true),
      tp1AlertSent,
      tp2AlertSent,
      beAlertSent,
      slAlertSent
    };

    const createdMs = Date.parse(trade.created_at || '') || Number(trade.createdAtMs || startedAt);
    const periodText = formatDuration(startedAt - createdMs);

    // Check Stop Loss first
    const slHit = isLong ? px <= nextSl : px >= nextSl;
    if (slHit && !stoppedOut) {
      stoppedOut = true;
      archived = true;
      status = 'STOPPED OUT';
      changed = true;
      const slRoi = computeRoiPct(trade.direction, entryPrice, nextSl, lev);

      if (!nextFlags.slAlertSent) {
        const msg = buildFollowUpTelegramMessage({
          signalId: trade.id || trade.doc_id,
          signalCode: trade.signalCode,
          eventType: 'SL',
          pair: trade.pair || formatPair(sym),
          timeframe: trade.timeframe || ENTRY_TIMEFRAME,
          direction: trade.direction,
          leverageNum: lev,
          entryPrice,
          eventPrice: nextSl,
          stopLossPrice: nextSl,
          breakevenActive,
          roiPct: slRoi,
          periodText,
          chatId,
          telegramMessageId: trade.telegramMessageId,
          tab: 'portfolio'
        });
        const res = await sendTelegram(msg.html, {
          reply_markup: msg.reply_markup,
          reply_to_message_id: msg.reply_to_message_id
        });
        if (res.ok || res.skipped) nextFlags.slAlertSent = true;
      }

      // Record post-mortem root cause (append-only)
      const pmDoc = {
        id: `pm-${trade.doc_id}-${startedAt}`,
        doc_id: `pm-${trade.doc_id}-${startedAt}`,
        indicatorId: 'ml_obi_dom',
        pair: trade.pair || formatPair(sym),
        symbol: sym,
        direction: trade.direction,
        timeframe: trade.timeframe || ENTRY_TIMEFRAME,
        entryPrice,
        stopLossPrice: nextSl,
        slRoiPct: slRoi,
        timestamp: startedAt,
        rootCauseTag: breakevenActive ? 'STOPPED_AT_BREAKEVEN' : 'STOP_LOSS_HIT',
        diagnosticNote: breakevenActive
          ? 'Runner reversed to breakeven SL after TP1 protection.'
          : 'Live price hit Stop Loss before completing final target.',
        created_at: new Date(startedAt).toISOString(),
        updated_at: new Date(startedAt).toISOString(),
        date_key: getDateKeyDhaka(startedAt),
        archived: false
      };
      await appendPermanentPostMortem(pmDoc, 'WORKER_SL_POSTMORTEM');
      await safeFirestoreSet(db, COL_POSTMORTEM, pmDoc.doc_id, pmDoc);

      // Feed negative outcome back to SUPER TEN engine for dynamic weight tuning
      try {
        await bridge.recordOutcome(sym, 'ml_obi_dom', 0);
      } catch {
        // Non-fatal outcome update
      }
    } else {
      // Check TP1 / TP2 / TP3
      for (const tp of targets) {
        if (tp.hit) continue;
        const targetPrice = Number(tp.price || 0);
        if (targetPrice <= 0) continue;
        const reached = isLong ? px >= targetPrice : px <= targetPrice;
        if (!reached) continue;

        tp.hit = true;
        tp.hitAt = startedAt;
        const roi = computeRoiPct(trade.direction, entryPrice, targetPrice, lev);
        tp.hitRoiPct = roi;
        if (Number(tp.level || 1) > highestTpHit) highestTpHit = Number(tp.level || 1);
        status = `TP${highestTpHit} HIT ✅`;
        changed = true;

        let movedToBe = false;
        if (Number(tp.level) === 1 && !breakevenActive) {
          const shouldBe = isLong ? nextSl < entryPrice : nextSl > entryPrice;
          if (shouldBe) {
            nextSl = entryPrice;
            breakevenActive = true;
            movedToBe = true;
          }
        }

        const isFinalTp = Number(tp.level) >= targets.length;
        if (isFinalTp) {
          archived = true;
        }

        const shouldSendTp =
          (Number(tp.level) === 1 && !nextFlags.tp1AlertSent) ||
          (Number(tp.level) === 2 && !nextFlags.tp2AlertSent) ||
          Number(tp.level) >= 3;

        if (shouldSendTp) {
          const msg = buildFollowUpTelegramMessage({
            signalId: trade.id || trade.doc_id,
            signalCode: trade.signalCode,
            eventType: Number(tp.level) === 2 ? 'TP2' : Number(tp.level) === 1 ? 'TP1' : 'TP3',
            targetLevel: Number(tp.level),
            pair: trade.pair || formatPair(sym),
            timeframe: trade.timeframe || ENTRY_TIMEFRAME,
            direction: trade.direction,
            leverageNum: lev,
            entryPrice,
            eventPrice: targetPrice,
            stopLossPrice: nextSl,
            breakevenActive,
            roiPct: roi,
            periodText,
            chatId,
            telegramMessageId: trade.telegramMessageId,
            tab: isFinalTp ? 'portfolio' : 'signals'
          });
          const res = await sendTelegram(msg.html, {
            reply_markup: msg.reply_markup,
            reply_to_message_id: msg.reply_to_message_id
          });
          if (res.ok || res.skipped) {
            if (Number(tp.level) === 1) nextFlags.tp1AlertSent = true;
            if (Number(tp.level) === 2) nextFlags.tp2AlertSent = true;
          }
        }

        if (movedToBe && !nextFlags.beAlertSent) {
          const beMsg = buildFollowUpTelegramMessage({
            signalId: trade.id || trade.doc_id,
            signalCode: trade.signalCode,
            eventType: 'BE',
            pair: trade.pair || formatPair(sym),
            timeframe: trade.timeframe || ENTRY_TIMEFRAME,
            direction: trade.direction,
            leverageNum: lev,
            entryPrice,
            eventPrice: entryPrice,
            stopLossPrice: entryPrice,
            breakevenActive: true,
            roiPct: 0,
            periodText,
            chatId,
            telegramMessageId: trade.telegramMessageId,
            tab: 'signals'
          });
          const beRes = await sendTelegram(beMsg.html, {
            reply_markup: beMsg.reply_markup,
            reply_to_message_id: beMsg.reply_to_message_id
          });
          if (beRes.ok || beRes.skipped) nextFlags.beAlertSent = true;
        }

        try {
          await bridge.recordOutcome(sym, 'ml_obi_dom', 1);
        } catch {
          // Non-fatal outcome update
        }
      }
    }

    if (changed) {
      updatedTrades += 1;
      const nowIso = new Date(startedAt).toISOString();
      const updatedDoc = {
        ...trade,
        live_price: px,
        stopLossPrice: nextSl,
        stopLossFormatted: formatPrice(nextSl),
        breakevenActive,
        targets,
        highestTpHit,
        stoppedOut,
        status: archived ? 'CLOSED' : status,
        raw_status: status,
        isClosedHistory: archived,
        archived,
        ...nextFlags,
        updated_at: nowIso,
        updated_date_key: getDateKeyDhaka(startedAt)
      };

      await appendPermanentTrade(updatedDoc, archived ? 'WORKER_TRADE_CLOSED' : 'WORKER_TRADE_UPDATE');
      await safeFirestoreSet(db, COL_TRADES, trade.doc_id, updatedDoc);
      await sleep(200);
    }
  }

  // 4. Evaluate ALL symbols in small rate-limit-safe batches via super_ten_engine.py
  const cooldownUpdates = {};
  for (let i = 0; i < symbols.length; i += SCAN_BATCH_SIZE) {
    if (stopRequested || (!SINGLE_RUN && Date.now() - runStartedAtMs >= MAX_RUNTIME_MS)) {
      console.log(`[Worker] Shutdown window reached during scan (${i}/${symbols.length} scanned) — exiting cycle cleanly.`);
      break;
    }

    const batch = symbols.slice(i, i + SCAN_BATCH_SIZE);
    await Promise.all(batch.map(async (symbol) => {
    try {
      const [candlesPrimary, candles1h, candles4h, orderbook] = await Promise.all([
        fetchKlines(symbol, ENTRY_TIMEFRAME, 160),
        fetchKlines(symbol, '1h', 160),
        fetchKlines(symbol, '4h', 120),
        fetchOrderbookL2(symbol, 20)
      ]);
      if (candlesPrimary.length < 40) return;

      const latestCandle = candlesPrimary[candlesPrimary.length - 1];
      const candleTime = Number(latestCandle.openTime || startedAt);
      const btcRef = symbol === 'BTCUSDT' ? candlesPrimary : btcCandles;

      const superTen = await bridge.evaluateSnapshot(
        {
          symbol,
          candles_primary: candlesPrimary,
          candles_1h: candles1h,
          candles_4h: candles4h,
          btc_candles_primary: btcRef,
          agg_trades: [],
          orderbook,
          ts: startedAt
        },
        8000
      );

      if (!superTen || !superTen.master) return;
      snapshotsRecorded += 1;

      // Capture dynamic weights emitted by super_ten_engine.py
      if (superTen.indicators && typeof superTen.indicators === 'object') {
        for (const [indId, indVal] of Object.entries(superTen.indicators)) {
          if (indVal && typeof indVal.dyn_weight === 'number') {
            latestDynWeights[indId] = indVal.dyn_weight;
          }
        }
      }

      const statusLabel = String(superTen.master.status_label || 'NEUTRAL').toUpperCase();
      const direction = String(superTen.master.signal || 'NEUTRAL').toUpperCase();
      const vetoReasons = Array.isArray(superTen.master.veto_reasons) ? superTen.master.veto_reasons : [];
      const docId = `${symbol}_${ENTRY_TIMEFRAME}_${candleTime}`;
      const dedupKey = `${symbol}_${ENTRY_TIMEFRAME}_${direction}_${candleTime}`;
      const nowIso = new Date(startedAt).toISOString();
      const dateKey = getDateKeyDhaka(candleTime);

      const signalSnapshot = {
        id: docId,
        doc_id: docId,
        dedup_key: dedupKey,
        symbol,
        pair: formatPair(symbol),
        timeframe: ENTRY_TIMEFRAME,
        status_label: statusLabel,
        direction,
        master_score_pct: Number(superTen.master.score_pct || 0),
        agree_long: Number(superTen.master.agree_long || 0),
        agree_short: Number(superTen.master.agree_short || 0),
        directional_total: Number(superTen.master.directional_total || 0),
        veto_reasons: vetoReasons,
        risk: superTen.risk || null,
        super_ten_indicators: superTen.indicators || null,
        source: 'GITHUB_ACTIONS_SUPER_TEN',
        created_at: new Date(candleTime).toISOString(),
        updated_at: nowIso,
        date_key: dateKey,
        archived: false
      };

      // Append-only snapshot persistence for actionable or vetoed readings
      await appendPermanentSignal(signalSnapshot, `SUPER_TEN_${statusLabel}`);
      await safeFirestoreSet(db, COL_SIGNALS, docId, signalSnapshot);

      const isActionable =
        (statusLabel === 'LONG' || statusLabel === 'SHORT') &&
        (direction === 'LONG' || direction === 'SHORT') &&
        vetoReasons.length === 0 &&
        superTen.risk &&
        Number(superTen.risk.entry || latestCandle.close) > 0 &&
        Number(superTen.risk.stop_loss || 0) > 0;

      if (!isActionable) return;
      if (cooldownMap[dedupKey]) return;
      if (activeSymbols.has(symbol)) return;
      if (activeTrades.length >= MAX_ACTIVE_TRADES) return;

      const entryPrice = Number(superTen.risk.entry || latestCandle.close);
      const stopLossPrice = Number(superTen.risk.stop_loss);
      const tp1 = Number(superTen.risk.tp1 || (direction === 'LONG' ? entryPrice * 1.012 : entryPrice * 0.988));
      const tp2 = Number(superTen.risk.tp2 || (direction === 'LONG' ? entryPrice * 1.022 : entryPrice * 0.978));
      const tp3 = Number(superTen.risk.tp3 || (direction === 'LONG' ? entryPrice * 1.036 : entryPrice * 0.964));

      const targets = [
        {
          level: 1,
          label: 'TP1',
          price: tp1,
          priceFormatted: formatPrice(tp1),
          expectedRoiPct: computeRoiPct(direction, entryPrice, tp1, DEFAULT_LEVERAGE),
          hit: false
        },
        {
          level: 2,
          label: 'TP2',
          price: tp2,
          priceFormatted: formatPrice(tp2),
          expectedRoiPct: computeRoiPct(direction, entryPrice, tp2, DEFAULT_LEVERAGE),
          hit: false
        },
        {
          level: 3,
          label: 'TP3',
          price: tp3,
          priceFormatted: formatPrice(tp3),
          expectedRoiPct: computeRoiPct(direction, entryPrice, tp3, DEFAULT_LEVERAGE),
          hit: false
        }
      ];

      const riskReward = Number(Math.abs(tp2 - entryPrice) / Math.max(1e-9, Math.abs(entryPrice - stopLossPrice))).toFixed(2);
      const signalCode = `SIG-${String(candleTime).slice(-4)}`;

      const tgMsg = buildNewSignalTelegramMessage({
        signalId: docId,
        signalCode,
        pair: formatPair(symbol),
        timeframe: ENTRY_TIMEFRAME,
        direction,
        leverageNum: DEFAULT_LEVERAGE,
        entryRange: `$${formatPrice(entryPrice)}`,
        entryPrice,
        stopLossFormatted: `$${formatPrice(stopLossPrice)}`,
        stopLossPrice,
        targets,
        score: Number(superTen.master.score_pct || 0),
        riskReward: `1:${riskReward}`,
        analysisSentiment: direction === 'LONG' ? 'Bullish' : 'Bearish',
        reasonBreakdown: `SUPER TEN (${superTen.master.agree_long}L/${superTen.master.agree_short}S of ${superTen.master.directional_total})`
      });

      const tgRes = await sendTelegram(tgMsg.html, { reply_markup: tgMsg.reply_markup });

      const tradeDoc = {
        id: docId,
        doc_id: docId,
        signalCode,
        dedup_key: dedupKey,
        symbol,
        pair: formatPair(symbol),
        direction,
        timeframe: ENTRY_TIMEFRAME,
        leverageNum: DEFAULT_LEVERAGE,
        leverageLabel: `Cross ${DEFAULT_LEVERAGE}x`,
        entryPrice,
        entryRange: `$${formatPrice(entryPrice)}`,
        live_price: Number(livePrices[symbol] || entryPrice),
        stopLossPrice,
        stopLossFormatted: formatPrice(stopLossPrice),
        originalStopLossPrice: stopLossPrice,
        breakevenActive: false,
        targets,
        highestTpHit: 0,
        stoppedOut: false,
        status: 'ACTIVE',
        raw_status: 'ACTIVE',
        isClosedHistory: false,
        archived: false,
        score: Number(superTen.master.score_pct || 0),
        riskReward: `1:${riskReward}`,
        analysisSentiment: direction === 'LONG' ? 'Bullish' : 'Bearish',
        reasonBreakdown: `SUPER TEN Confluence ${Number(superTen.master.score_pct || 0).toFixed(1)}%`,
        telegramMessageId: tgRes.messageId ?? null,
        newAlertSent: Boolean(tgRes.ok),
        tp1AlertSent: false,
        tp2AlertSent: false,
        beAlertSent: false,
        slAlertSent: false,
        source: 'GITHUB_ACTIONS_SUPER_TEN',
        createdAtMs: candleTime,
        created_at: new Date(candleTime).toISOString(),
        updated_at: nowIso,
        date_key: dateKey
      };

      await appendPermanentTrade(tradeDoc, 'WORKER_TRADE_OPENED');
      await safeFirestoreSet(db, COL_TRADES, docId, tradeDoc);

      cooldownMap[dedupKey] = nowIso;
      cooldownUpdates[dedupKey] = nowIso;
      activeTrades.push(tradeDoc);
      activeSymbols.add(symbol);
      newSignalsEmitted += 1;
      console.log(`[Worker] NEW SIGNAL emitted: ${tradeDoc.pair} ${direction} (${tradeDoc.score}%) | docId=${docId}`);
      await sleep(300);
    } catch (err) {
      console.warn(`[Worker] Error processing ${symbol}:`, err?.message || err);
    }
    }));

    if (i + SCAN_BATCH_SIZE < symbols.length) {
      await sleep(SCAN_BATCH_DELAY_MS);
    }
  }

  // 5. Persist updated cooldown keys & SUPER TEN dynamic weights (append-only snapshot + latest)
  const nowIso = new Date().toISOString();
  const dateKey = getDateKeyDhaka(Date.now());
  if (Object.keys(cooldownUpdates).length > 0 && db && !firestoreUnavailableInRun) {
    await safeFirestoreSet(db, COL_SETTINGS, 'worker_cooldowns', {
      doc_id: 'worker_cooldowns',
      keys: cooldownMap,
      updated_at: nowIso,
      date_key: dateKey
    });
  }

  if (Object.keys(latestDynWeights).length > 0) {
    const weightsPayload = {
      doc_id: 'super_ten_weights',
      dyn_weights: latestDynWeights,
      updated_at: nowIso,
      created_at: nowIso,
      date_key: dateKey,
      source: 'GITHUB_ACTIONS_SUPER_TEN',
      archived: false
    };
    await appendPermanentSettings(weightsPayload, 'SUPER_TEN_DYN_WEIGHTS');
    await safeFirestoreSet(db, COL_SETTINGS, 'super_ten_weights', weightsPayload);
  }

  console.log(
    `[Worker] Scan complete in ${Date.now() - startedAt}ms | Evaluated=${snapshotsRecorded}/${symbols.length} | UpdatedTrades=${updatedTrades} | NewSignals=${newSignalsEmitted}`
  );
}

async function main() {
  const runStartedAtMs = Date.now();
  const db = initFirebaseAdmin();
  const bridge = new SuperTenBridge({ autoStart: false });

  const handleShutdownSignal = (sig) => {
    console.log(`[Worker] Received ${sig} — finishing current step and exiting cleanly.`);
    stopRequested = true;
  };
  process.on('SIGINT', handleShutdownSignal);
  process.on('SIGTERM', handleShutdownSignal);

  try {
    if (SINGLE_RUN) {
      await runSingleScanCycle(db, bridge, runStartedAtMs);
      return;
    }

    console.log(
      `[Worker] Starting continuous full-market loop | Pause=15s | MaxRuntime=${Math.round(MAX_RUNTIME_MS / 60000)}m`
    );

    let cycle = 0;
    while (!stopRequested && Date.now() - runStartedAtMs < MAX_RUNTIME_MS) {
      cycle += 1;
      try {
        await runSingleScanCycle(db, bridge, runStartedAtMs);
      } catch (err) {
        console.warn(`[Worker] Cycle #${cycle} error (continuing loop):`, err?.message || err);
      }

      if (stopRequested || Date.now() - runStartedAtMs >= MAX_RUNTIME_MS) {
        break;
      }

      console.log(`[Worker] Cycle #${cycle} complete — pausing 15s before next full scan...`);
      await new Promise((r) => setTimeout(r, 15000));
    }

    console.log(
      `[Worker] Clean shutdown after ${cycle} cycles (${Math.round((Date.now() - runStartedAtMs) / 60000)}m elapsed).`
    );
  } finally {
    process.removeListener('SIGINT', handleShutdownSignal);
    process.removeListener('SIGTERM', handleShutdownSignal);
    bridge.close();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('[Worker] Fatal error:', err?.message || err);
    process.exit(1);
  });
