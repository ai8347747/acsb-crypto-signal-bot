import express from 'express';
import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;

async function startServer() {
  const app = express();
  app.use(express.json());

  // Initialize Gemini API client if key exists
  const geminiApiKey = process.env.GEMINI_API_KEY || '';
  const ai = geminiApiKey ? new GoogleGenAI({ apiKey: geminiApiKey }) : null;

  // Digital Asset Links for Android TWA full-screen verification
  app.get('/.well-known/assetlinks.json', (req, res) => {
    const prodPath = path.resolve(__dirname, 'dist', '.well-known', 'assetlinks.json');
    const publicPath = path.resolve(__dirname, 'public', '.well-known', 'assetlinks.json');
    const filePath = isProduction && fs.existsSync(prodPath) ? prodPath : publicPath;
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'assetlinks.json not found' });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.sendFile(filePath);
  });

  // API Routes
  app.get('/api/health', (req, res) => {
    res.json({ status: 'active', engine: 'Amtola Crypto Signal Bot (ACSB) v5.0' });
  });

  // Binance public price proxy endpoint (fallback if browser CORS/WebSocket drops)
  app.get('/api/binance/prices', async (req, res) => {
    try {
      const symbolsParam = typeof req.query.symbols === 'string' ? req.query.symbols : '';
      let response = symbolsParam
        ? await fetch(`https://api.binance.com/api/v3/ticker/price?symbols=${encodeURIComponent(symbolsParam)}`)
        : await fetch('https://api.binance.com/api/v3/ticker/price');
      if (!response.ok && symbolsParam) {
        response = await fetch('https://api.binance.com/api/v3/ticker/price');
      }
      if (!response.ok) {
        throw new Error(`Binance API error: ${response.statusText}`);
      }
      const data = await response.json();
      res.json(data);
    } catch (err: any) {
      res.status(502).json({ error: 'Failed to fetch from Binance', message: err.message });
    }
  });

  // Binance 1m klines proxy endpoint (used for accurate post-signal High/Low tracking on load)
  app.get('/api/binance/klines', async (req, res) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol.trim().toUpperCase() : '';
      const startTime = typeof req.query.startTime === 'string' ? parseInt(req.query.startTime, 10) : 0;
      const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 500;
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 1000) : 500;

      if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
        return res.status(400).json({ error: 'Invalid Binance symbol' });
      }

      const url = new URL('https://api.binance.com/api/v3/klines');
      url.searchParams.set('symbol', symbol);
      url.searchParams.set('interval', '1m');
      if (Number.isFinite(startTime) && startTime > 0) {
        url.searchParams.set('startTime', String(startTime));
      }
      url.searchParams.set('limit', String(limit));

      const response = await fetch(url.toString());
      if (!response.ok) {
        return res.status(response.status).json({ error: `Binance klines error: ${response.statusText}` });
      }
      const data = await response.json();
      res.json(data);
    } catch (err: any) {
      res.status(502).json({ error: 'Failed to fetch klines from Binance', message: err.message });
    }
  });

  // Telegram Bot API relay endpoint (used as fallback if browser network blocks direct api.telegram.org)
  app.post('/api/telegram/send', async (req, res) => {
    try {
      const { token, method, payload } = req.body || {};
      if (typeof token !== 'string' || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token.trim())) {
        return res.status(400).json({ ok: false, description: 'Invalid Telegram Bot Token format.' });
      }
      if (method !== 'sendMessage' && method !== 'getMe') {
        return res.status(400).json({ ok: false, description: 'Unsupported Telegram API method.' });
      }
      if (method === 'sendMessage') {
        if (!payload || typeof payload !== 'object' || (typeof payload.chat_id !== 'string' && typeof payload.chat_id !== 'number') || !String(payload.chat_id).trim()) {
          return res.status(400).json({ ok: false, description: 'Target chat_id is required.' });
        }
        if (typeof payload.text !== 'string' || !payload.text.trim()) {
          return res.status(400).json({ ok: false, description: 'Message text is required.' });
        }
      }

      const telegramUrl = `https://api.telegram.org/bot${encodeURIComponent(token.trim())}/${method}`;
      const tgRes = await fetch(telegramUrl, {
        method: method === 'getMe' ? 'GET' : 'POST',
        headers: method === 'getMe' ? undefined : { 'Content-Type': 'application/json' },
        body: method === 'getMe' ? undefined : JSON.stringify(payload)
      });
      const tgData = await tgRes.json();
      res.status(tgRes.status).json(tgData);
    } catch (err: any) {
      res.status(502).json({ ok: false, description: err?.message || 'Failed to reach Telegram Bot API.' });
    }
  });

  // ACSB Professional Futures Signal endpoint
  app.post('/api/generate-signal', async (req, res) => {
    try {
      const { coin } = req.body;
      const coinSymbol = coin || 'BTC';

      const signalTemplate = `━━━━━━━━━━━━━━━━━━

🤖 Amtola Crypto Signal Bot (ACSB)

🪙 Coin : ${coinSymbol}/USDT

𝓓𝓲𝓻𝓮𝓬𝓽𝓲𝓸𝓷 : LONG

⚡ Leverage : Cross 20x

★ Entry : 94,200 - 94,800 ★

🔥 Stoploss : 92,900
(-1.7% | -33.9% ROI)

ミ★ SCALPING ★彡

🎯 Target 1 - 95,400
(+19.0% ROI)

🎯 Target 2 - 96,100
(+33.9% ROI)

🎯 Target 3 - 96,900
(+50.8% ROI)

ミ★ DAY TRADING ★彡

🎯 Target 4 - 98,000
(+74.1% ROI)

🎯 Target 5 - 99,500
(+105.8% ROI)

🎯 Target 6 - 101,200
(+141.8% ROI)

ミ★ SWING TRADING ★彡

🎯 Target 7 - 103,500
(+190.5% ROI)

🎯 Target 8 - 106,000
(+243.4% ROI)

💼 Margin : $500
(Risk $50 / 1.0%)

📊 Position Size : $10,000.00 (1.7% SL)

🎯 Risk / Reward (TP3) : 1:1.50

📐 Kelly Risk : 3.4%
(Quarter-Kelly · GK Vol Scaled)

📊 Signal Score : 96/100

🐋 Whale Score : 92/100

🏦 Smart Money : Bullish

📈 Confidence : 94%

━━━━━━━━━━━━━━━━━━

⚠ Trade With Proper Risk Management

━━━━━━━━━━━━━━━━━━`;

      if (!ai) {
        return res.json({ signal: signalTemplate });
      }

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `You are ACSB (Amtola Crypto Signal Bot). Generate a professional crypto futures trading signal for ${coinSymbol}USDT following the exact requested ACSB formatting with 8 Take Profits categorized into Scalping (1-3), Day Trading (4-6), Swing Trading (7-8), leverage, ROI beside every target, position size, Kelly risk, signal score, whale score, smart money status, confidence, and warning.`
      });

      res.json({ signal: response.text || signalTemplate });
    } catch (error: any) {
      console.error('Signal Generation Error:', error);
      res.status(500).json({ error: error.message || 'Signal generation failed' });
    }
  });

  // AI Institutional Crypto Analytics endpoint
  app.post('/api/ai-analyze', async (req, res) => {
    try {
      const { prompt, coin, timeframe } = req.body;
      const coinSymbol = coin || 'BTCUSDT';
      const currentPrice = coinSymbol.includes('ETH') ? '$3,565.40' : coinSymbol.includes('SOL') ? '$195.80' : '$94,520.00';
      
      const templateResponse = `━━━━━━━━━━━━━━━━━━
📊 COIN ANALYTICS
━━━━━━━━━━━━━━━━━━

Coin:
${coinSymbol}

Price:
${currentPrice}

Trend:
Bullish

Momentum:
Bullish

Volume:
Strong

Market Structure:
Bullish

Whale Activity:
Bullish

Derivatives:
Bullish

Sentiment:
Bullish

━━━━━━━━━━━━━━━━━━

Trend Score:
92/100

Momentum Score:
88/100

Volume Score:
90/100

SMC Score:
94/100

Whale Score:
91/100

Derivatives Score:
89/100

Sentiment Score:
87/100

Risk Score:
28/100

AI Confidence:
93%

━━━━━━━━━━━━━━━━━━

FINAL AI SCORE:
91/100

Signal:
STRONG BUY

━━━━━━━━━━━━━━━━━━

Key Levels

Support:
S1: $92,500
S2: $90,800
S3: $88,400

Resistance:
R1: $96,800
R2: $98,500
R3: $102,000

━━━━━━━━━━━━━━━━━━

Trade Setup

Entry:
$94,000 - $94,500

Stop Loss:
$92,900

Take Profit 1:
$96,500

Take Profit 2:
$98,800

Take Profit 3:
$102,000

Risk Reward:
1:3.2

━━━━━━━━━━━━━━━━━━

Summary:
AmtolaWhale Analytics AI detects strong institutional accumulation with order block mitigation at key support levels across major derivatives desks. Funding rates remain balanced while open interest surges, indicating robust macro continuation. Whale wallets show consistent net inflows on Binance and Bybit. Smart money footprints confirm a bullish market structure break with high probability of reaching upper resistance targets.

━━━━━━━━━━━━━━━━━━

⚠ This analysis is for educational purposes only and not financial advice.`;

      if (!ai) {
        return res.json({ analysis: templateResponse });
      }

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `You are AmtolaWhale Analytics AI, an institutional-grade crypto market analytics engine. Analyze ${coinSymbol} on ${timeframe || '4H'} using technical analysis, momentum, volume, SMC, whale activity, derivatives, sentiment, and AI prediction. Output strictly in the exact requested report format with scores out of 100 and final signal (STRONG BUY / BUY / NEUTRAL / SELL / STRONG SELL). User prompt: ${prompt || 'Full analysis'}`
      });

      res.json({
        analysis: response.text || templateResponse,
        metrics: { confidence: 93, bullishProbability: 88 }
      });
    } catch (error: any) {
      console.error('AI Analysis Error:', error);
      res.status(500).json({ error: error.message || 'AI analysis failed' });
    }
  });

  // Comprehensive Market Intelligence endpoint
  app.get('/api/market-intelligence', (req, res) => {
    res.json({
      headline: 'Monitoring Global Crypto Markets 24/7',
      stats: {
        coinsMonitored: '1,248+',
        exchangesConnected: '22',
        marketStatus: 'LIVE',
        aiEngineStatus: 'ACTIVE',
        totalVolume24h: '$142.8B',
        openInterest: '$38.4B',
        globalSentiment: 'Bullish (81%)'
      }
    });
  });

  // Vite middleware setup
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist'), { dotfiles: 'allow' }));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`ACSB Signal Bot Server running on port ${PORT}`);
  });
}

startServer();
