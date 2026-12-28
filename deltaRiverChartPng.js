/**
 * Zero-Dependency Pure Node.js PNG Chart Renderer for DeltaRiver Signal Alerts
 *
 * Renders an 800×440 RGBA PNG buffer using only built-in `node:zlib` (zero native C++ deps).
 * Displays:
 *   - Recent Candlesticks + Volume Histogram
 *   - Volume Profile Histogram + POC / VAH / VAL dashed levels
 *   - Entry / +10% Net TP / -5% Net SL horizontal levels
 *   - Cluster / CVD / DOM / DeltaRiver Bonus summary & matched tags
 */

import { deflateSync } from 'node:zlib';
import { normalizeDeltaRiverKlines } from './deltaRiverBonus.js';

// Precompute CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

// Compact 5x7 uppercase/ASCII bitmap font for crisp server-side labels
const FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ',': [0, 0, 0, 0, 4, 4, 8],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  '/': [1, 2, 2, 4, 8, 8, 16],
  '%': [25, 25, 2, 4, 8, 19, 19],
  '$': [4, 15, 20, 14, 5, 30, 4],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '|': [4, 4, 4, 4, 4, 4, 4]
};

function createCanvas(width, height, bgHex = '#080C12') {
  const [br, bg, bb] = hexToRgb(bgHex);
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    pixels[o] = br;
    pixels[o + 1] = bg;
    pixels[o + 2] = bb;
    pixels[o + 3] = 255;
  }

  const blendPixel = (x, y, r, g, b, alpha = 1) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
    const o = (iy * width + ix) * 4;
    if (alpha >= 0.99) {
      pixels[o] = r;
      pixels[o + 1] = g;
      pixels[o + 2] = b;
      pixels[o + 3] = 255;
    } else {
      const inv = 1 - alpha;
      pixels[o] = Math.round(r * alpha + pixels[o] * inv);
      pixels[o + 1] = Math.round(g * alpha + pixels[o + 1] * inv);
      pixels[o + 2] = Math.round(b * alpha + pixels[o + 2] * inv);
      pixels[o + 3] = 255;
    }
  };

  const fillRect = (x, y, w, h, hex, alpha = 1) => {
    const [r, g, b] = hexToRgb(hex);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.ceil(x + w));
    const y1 = Math.min(height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        blendPixel(px, py, r, g, b, alpha);
      }
    }
  };

  const hLine = (x0, x1, y, hex, alpha = 1, dash = 0) => {
    const [r, g, b] = hexToRgb(hex);
    const start = Math.max(0, Math.floor(Math.min(x0, x1)));
    const end = Math.min(width - 1, Math.ceil(Math.max(x0, x1)));
    const iy = Math.floor(y);
    for (let x = start; x <= end; x++) {
      if (dash > 0 && Math.floor((x - start) / dash) % 2 === 1) continue;
      blendPixel(x, iy, r, g, b, alpha);
    }
  };

  const vLine = (x, y0, y1, hex, alpha = 1) => {
    const [r, g, b] = hexToRgb(hex);
    const start = Math.max(0, Math.floor(Math.min(y0, y1)));
    const end = Math.min(height - 1, Math.ceil(Math.max(y0, y1)));
    const ix = Math.floor(x);
    for (let y = start; y <= end; y++) {
      blendPixel(ix, y, r, g, b, alpha);
    }
  };

  const drawText = (x, y, text, hex, scale = 2) => {
    const [r, g, b] = hexToRgb(hex);
    const upper = String(text ?? '').toUpperCase();
    let cx = Math.floor(x);
    const cy = Math.floor(y);
    for (let i = 0; i < upper.length; i++) {
      const ch = upper[i];
      const glyph = FONT_5X7[ch] || FONT_5X7[' '];
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row];
        for (let col = 0; col < 5; col++) {
          if (bits & (1 << (4 - col))) {
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                blendPixel(cx + col * scale + sx, cy + row * scale + sy, r, g, b, 1);
              }
            }
          }
        }
      }
      cx += 6 * scale;
      if (cx > width - 6 * scale) break;
    }
  };

  const toPngBuffer = () => {
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
      raw[y * (stride + 1)] = 0; // filter type 0 (None)
      pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const compressed = deflateSync(raw, { level: 6 });
    return Buffer.concat([
      signature,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', compressed),
      pngChunk('IEND', Buffer.alloc(0))
    ]);
  };

  return { fillRect, hLine, vLine, drawText, toPngBuffer };
}

function fmtPx(p) {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1000) return n.toFixed(1);
  if (n >= 10) return n.toFixed(2);
  if (n >= 1) return n.toFixed(3);
  return n.toFixed(5);
}

/**
 * Generates an 800×440 PNG Buffer showing recent candles, Volume Profile (POC/VAH/VAL),
 * Entry / +10% TP / -5% SL levels, and DeltaRiver Order Flow summary.
 */
export function renderDeltaRiverSignalPng({
  pair,
  symbol,
  timeframe = '15m',
  direction = 'LONG',
  leverage = 5,
  entryPrice,
  tpPrice,
  slPrice,
  baseScore,
  finalScore,
  klines = [],
  deltaRiverBonus = null,
  shadowMode = false
}) {
  const W = 800;
  const H = 440;
  const c = createCanvas(W, H, '#080C12');
  const isLong = String(direction).toUpperCase() === 'LONG';
  const dirColor = isLong ? '#10B981' : '#F43F5E';

  // Header & Footer panels
  c.fillRect(0, 0, W, 56, '#0F1622', 1);
  c.hLine(0, W - 1, 56, '#1E293B', 1);
  c.fillRect(0, 356, W, H - 356, '#0F1622', 1);
  c.hLine(0, W - 1, 356, '#1E293B', 1);

  // Header labels
  const labelPair = String(pair || symbol || 'PAIR').toUpperCase();
  c.drawText(20, 14, `${labelPair} ${timeframe} ${direction} ${leverage}X`, '#F8FAFC', 2);
  const triadPts = Number(deltaRiverBonus?.triadBonusPoints ?? deltaRiverBonus?.bonusPoints ?? 0);
  const pillars = Number(deltaRiverBonus?.confirmedPillars || 0);
  const pillarsTxt = pillars > 0 ? ` (${pillars}/3)` : '';
  const scoreLabel = `SCORE ${Math.round(finalScore ?? baseScore ?? 0)}% (BASE ${Math.round(baseScore ?? 0)} + TRIAD ${triadPts}${pillarsTxt})`;
  c.drawText(20, 35, scoreLabel, triadPts > 0 ? '#38BDF8' : '#94A3B8', 1);
  c.drawText(546, 21, 'TRIAD DR+BM+CG', '#38BDF8', 2);

  // Chart plot box
  const x0 = 24;
  const y0 = 74;
  const pw = 588;
  const ph = 264;
  c.fillRect(x0, y0, pw, ph, '#0B0E14', 1);
  c.hLine(x0, x0 + pw, y0, '#1E293B', 1);
  c.hLine(x0, x0 + pw, y0 + ph, '#1E293B', 1);
  c.vLine(x0, y0, y0 + ph, '#1E293B', 1);
  c.vLine(x0 + pw, y0, y0 + ph, '#1E293B', 1);

  const bars = normalizeDeltaRiverKlines(klines).slice(-56);
  const vp = deltaRiverBonus?.volumeProfile || null;

  const pricesForScale = [Number(entryPrice), Number(tpPrice), Number(slPrice)].filter((v) => Number.isFinite(v) && v > 0);
  if (bars.length > 0) {
    pricesForScale.push(Math.max(...bars.map((b) => b.high)), Math.min(...bars.map((b) => b.low)));
  }
  if (vp?.pocPrice > 0) pricesForScale.push(vp.pocPrice);
  if (vp?.vahPrice > 0) pricesForScale.push(vp.vahPrice);
  if (vp?.valPrice > 0) pricesForScale.push(vp.valPrice);

  const rawMax = pricesForScale.length ? Math.max(...pricesForScale) : 100;
  const rawMin = pricesForScale.length ? Math.min(...pricesForScale) : 90;
  const pad = Math.max((rawMax - rawMin) * 0.08, rawMax * 0.001);
  const pMax = rawMax + pad;
  const pMin = Math.max(0, rawMin - pad);
  const pSpan = Math.max(pMax - pMin, 1e-9);
  const yOf = (p) => y0 + ((pMax - p) / pSpan) * ph;

  // Grid lines & right-axis prices
  for (let i = 0; i <= 4; i++) {
    const gy = y0 + (i / 4) * ph;
    const gp = pMax - (i / 4) * pSpan;
    c.hLine(x0 + 1, x0 + pw - 1, gy, '#1E293B', 0.7);
    c.drawText(x0 + pw + 8, gy - 3, fmtPx(gp), '#64748B', 1);
  }

  // Volume Profile horizontal bars on right side of plot
  if (vp && Array.isArray(vp.rows) && vp.rows.length > 0) {
    const maxVpVol = Math.max(...vp.rows.map((r) => r.totalVol || 0), 1e-9);
    const barH = Math.max(4, Math.floor(ph / vp.rows.length) - 1);
    for (const row of vp.rows) {
      const ry = yOf(row.priceMid) - barH / 2;
      const rw = Math.round(((row.totalVol || 0) / maxVpVol) * 110);
      const col = row.isPoc ? '#F59E0B' : row.inValueArea ? '#38BDF8' : '#334155';
      c.fillRect(x0 + pw - rw - 2, ry, rw, barH, col, row.isPoc ? 0.52 : 0.24);
    }
  }

  // Volume bars + Candlesticks
  if (bars.length > 0) {
    const maxVol = Math.max(...bars.map((b) => b.volume), 1e-9);
    const stepX = pw / bars.length;
    const bodyW = Math.max(3, Math.floor(stepX * 0.62));
    bars.forEach((b, i) => {
      const cx = Math.floor(x0 + (i + 0.5) * stepX);
      const bull = b.close >= b.open;
      const col = bull ? '#10B981' : '#F43F5E';
      const vh = Math.max(2, Math.round((b.volume / maxVol) * (ph * 0.16)));
      c.fillRect(cx - Math.floor(bodyW / 2), y0 + ph - vh, bodyW, vh, col, 0.28);

      // Wick & Body
      c.vLine(cx, yOf(b.high), yOf(b.low), col, 1);
      const top = Math.min(yOf(b.open), yOf(b.close));
      const bh = Math.max(2, Math.abs(yOf(b.close) - yOf(b.open)));
      c.fillRect(cx - Math.floor(bodyW / 2), top, bodyW, bh, col, 1);
    });
  }

  // Draw Volume Profile key levels (VAH, POC, VAL)
  const drawRightLabel = (price, color, tag) => {
    if (!Number.isFinite(price) || price <= 0) return;
    const y = yOf(price);
    if (y < y0 || y > y0 + ph) return;
    c.hLine(x0, x0 + pw, y, color, 0.85, 5);
    c.fillRect(x0 + pw + 6, y - 6, 174, 13, '#0F1622', 0.92);
    c.drawText(x0 + pw + 10, y - 3, `${tag} ${fmtPx(price)}`, color, 1);
  };

  if (vp?.vahPrice > 0) drawRightLabel(vp.vahPrice, '#38BDF8', 'VAH');
  if (vp?.pocPrice > 0) drawRightLabel(vp.pocPrice, '#F59E0B', 'POC');
  if (vp?.valPrice > 0) drawRightLabel(vp.valPrice, '#38BDF8', 'VAL');

  // Draw Signal Levels (Entry, +10% TP, -5% SL)
  drawRightLabel(Number(tpPrice), '#10B981', 'TP+10');
  drawRightLabel(Number(entryPrice), '#E2E8F0', 'ENTRY');
  drawRightLabel(Number(slPrice), '#F43F5E', 'SL-5');

  // Footer Summary Telemetry
  const cvdVal = Number(deltaRiverBonus?.cvd || 0).toFixed(1);
  const delVal = Number(deltaRiverBonus?.clusterDelta || 0).toFixed(1);
  const domVal = Number(deltaRiverBonus?.domImbalancePct || 0).toFixed(1);
  const feedMode = deltaRiverBonus?.feedMode || 'TAKER';
  const tags = Array.isArray(deltaRiverBonus?.matchedTags) && deltaRiverBonus.matchedTags.length > 0
    ? deltaRiverBonus.matchedTags.join(' | ')
    : 'NO BONUS TAGS';

  c.drawText(20, 368, `ORDER FLOW (${feedMode}): CVD ${cvdVal} | DELTA ${delVal} | DOM ${domVal}%`, '#E2E8F0', 1);
  c.drawText(20, 388, `TAGS: ${tags}`, '#38BDF8', 1);
  c.drawText(20, 408, `RISK CORE: ${leverage}X MAX | +10% NET TP | -5% NET SL | ${shadowMode ? 'SHADOW MODE' : 'LIVE SIGNAL MODE'}`, '#94A3B8', 1);
  c.drawText(600, 408, 'EXCHANGE AUTO: OFF', '#F59E0B', 1);

  return c.toPngBuffer();
}

export function renderDeltaRiverSignalPngDataUrl(params) {
  const buf = renderDeltaRiverSignalPng(params);
  return `data:image/png;base64,${buf.toString('base64')}`;
}
