/**
 * Shared Telegram Branding, Deep-Link, Inline Keyboard & Follow-Up Formatter
 * Used by: bot.js, worker/scannerService.ts, worker/stateStore.ts, scripts/bot-worker.js
 */

export const BOT_BRAND_NAME = 'Amtola Crypto Signal Bot (ACSB)';
export const BOT_SOURCE_TAG = 'Source: 24/7 Server Bot';

export const LIVE_APP_URL =
  'https://ais-pre-t4wutlf4fiil222nbdsljg-356353888271.asia-southeast1.run.app';

export function escapeTgHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isProductionPublicUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_APP_URL') return false;
  if (!/^https:\/\//i.test(trimmed)) return false;
  if (/localhost|127\.0\.0\.1|0\.0\.0\.0|ais-dev-/i.test(trimmed)) return false;
  return true;
}

export function getAppBaseUrl(override) {
  const candidates = [
    override,
    process.env.APP_BASE_URL,
    process.env.VITE_APP_URL,
    process.env.APP_URL
  ];
  for (const c of candidates) {
    if (isProductionPublicUrl(c)) {
      return c.trim().replace(/\/+$/, '');
    }
  }
  return LIVE_APP_URL;
}

/**
 * Generates a compact, readable Signal ID code like "SIG-102" while preserving
 * the raw unique signal ID for exact deep-link matching.
 */
export function formatSignalDisplayCode(sig) {
  if (sig && typeof sig.signalCode === 'string' && sig.signalCode.trim()) {
    return sig.signalCode.trim().replace(/^#/, '');
  }
  const rawId = String(sig?.id || '').trim();
  if (/^SIG-\d+$/i.test(rawId)) return rawId.toUpperCase();
  const digits = rawId.replace(/\D/g, '');
  if (digits.length >= 3) {
    return `SIG-${digits.slice(-4)}`;
  }
  return rawId || 'SIG-001';
}

export function buildAppSignalDeepLink(signalId, tab = 'signals', baseUrlOverride) {
  const base = getAppBaseUrl(baseUrlOverride);
  const safeTab = encodeURIComponent(tab || 'signals');
  const safeId = encodeURIComponent(String(signalId || ''));
  return `${base}/?tab=${safeTab}&signalId=${safeId}`;
}

/**
 * Builds direct jump URL to the original Telegram channel post:
 * - Public channel (@username or username): https://t.me/<username>/<messageId>
 * - Private channel (-100XXXXXXXXXX): https://t.me/c/<cleanId>/<messageId>
 */
export function buildTelegramPostUrl(chatId, messageId) {
  const msgId = Number(messageId);
  if (!Number.isFinite(msgId) || msgId <= 0) return null;
  const raw = String(chatId || '').trim();
  if (!raw) return null;

  if (/^-100\d+$/.test(raw)) {
    const cleanChatId = raw.slice(4);
    return `https://t.me/c/${cleanChatId}/${Math.floor(msgId)}`;
  }

  // Handle t.me/ links passed as chatId
  if (raw.includes('t.me/')) {
    const slug = raw.split('t.me/')[1].split(/[/?#]/)[0].replace(/^@/, '').trim();
    if (slug && !/^\d+$/.test(slug)) {
      return `https://t.me/${slug}/${Math.floor(msgId)}`;
    }
  }

  if (raw.startsWith('@')) {
    const username = raw.slice(1).trim();
    return username ? `https://t.me/${username}/${Math.floor(msgId)}` : null;
  }

  if (/^[A-Za-z][A-Za-z0-9_]{3,}$/.test(raw)) {
    return `https://t.me/${raw}/${Math.floor(msgId)}`;
  }

  return null;
}

export function buildNewSignalInlineKeyboard(signalUrl) {
  return {
    inline_keyboard: [[{ text: '📊 Open Signal in App', url: signalUrl }]]
  };
}

export function buildFollowUpInlineKeyboard(signalUrl, telegramMsgUrl) {
  const rows = [];
  if (telegramMsgUrl) {
    rows.push([{ text: '🔼 View Original Signal in Telegram', url: telegramMsgUrl }]);
  }
  rows.push([{ text: '📊 Open Signal in App', url: signalUrl }]);
  return { inline_keyboard: rows };
}

function fmtPrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return String(val ?? 'N/A');
  if (n >= 1000) return n.toFixed(2);
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.01) return n.toFixed(5);
  return n.toFixed(7);
}

/**
 * Standardized header placed at the top of every ACSB Telegram message.
 */
export function buildStandardHeader({ signalDisplayCode, headerLinkUrl }) {
  const safeCode = escapeTgHtml(signalDisplayCode);
  const sigLink = headerLinkUrl
    ? `<a href="${escapeTgHtml(headerLinkUrl)}">#${safeCode}</a>`
    : `#${safeCode}`;
  return [
    `🤖 <b>${BOT_BRAND_NAME}</b>`,
    `📡 ${BOT_SOURCE_TAG} | Signal: ${sigLink}`,
    `━━━━━━━━━━━━━━━━`
  ].join('\n');
}

/**
 * Standardized New Signal Telegram HTML message + reply_markup.
 * @param {object} params
 * @param {string} params.signalId
 * @param {string} [params.signalCode]
 * @param {string} params.pair
 * @param {string} [params.timeframe]
 * @param {'LONG'|'SHORT'|string} params.direction
 * @param {number} [params.leverageNum]
 * @param {string} [params.entryRange]
 * @param {number} [params.entryPrice]
 * @param {string} [params.stopLossFormatted]
 * @param {number} [params.stopLossPrice]
 * @param {string} [params.stopLossDetail]
 * @param {Array<{level?: number, price?: number, priceFormatted?: string, expectedRoiPct?: number}>} [params.targets]
 * @param {number} [params.score]
 * @param {string} [params.riskReward]
 * @param {string} [params.analysisSentiment]
 * @param {string} [params.reasonBreakdown]
 * @param {string} [params.marginLabel]
 * @param {string} [params.positionSizeLabel]
 * @param {string[]} [params.extraLines]
 * @param {string} [params.baseUrlOverride]
 */
export function buildNewSignalTelegramMessage({
  signalId,
  signalCode,
  pair,
  timeframe = '15m',
  direction,
  leverageNum = 10,
  entryRange,
  entryPrice,
  stopLossFormatted,
  stopLossPrice,
  stopLossDetail = '',
  targets = [],
  score,
  riskReward,
  analysisSentiment,
  reasonBreakdown,
  marginLabel,
  positionSizeLabel,
  extraLines = [],
  baseUrlOverride
}) {
  const displayCode = formatSignalDisplayCode({ id: signalId, signalCode });
  const signalUrl = buildAppSignalDeepLink(signalId, 'signals', baseUrlOverride);
  const dirIcon = direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
  const entryDisplay = entryRange || `$${fmtPrice(entryPrice)}`;
  const slDisplay = stopLossFormatted || `$${fmtPrice(stopLossPrice)}`;

  const header = buildStandardHeader({
    signalDisplayCode: displayCode,
    headerLinkUrl: signalUrl
  });

  const targetLines = targets.map((tp, idx) => {
    const lvl = tp.level ?? idx + 1;
    const pStr = tp.priceFormatted
      ? (tp.priceFormatted.startsWith('$') ? tp.priceFormatted : `$${tp.priceFormatted}`)
      : `$${fmtPrice(tp.price)}`;
    const roiPart =
      Number.isFinite(Number(tp.expectedRoiPct))
        ? ` (+${Number(tp.expectedRoiPct).toFixed(1)}% ROI)`
        : '';
    return `🎯 <b>TP${lvl}:</b> <code>${escapeTgHtml(pStr)}</code>${escapeTgHtml(roiPart)}`;
  });

  const lines = [
    header,
    `🚀 <b>NEW SIGNAL — ${escapeTgHtml(pair)}</b> (${escapeTgHtml(timeframe)} • ${dirIcon} ${leverageNum}x)`,
    `📍 <b>Entry:</b> <code>${escapeTgHtml(entryDisplay)}</code>`,
    `🛡 <b>Stop Loss:</b> <code>${escapeTgHtml(slDisplay)}</code>${stopLossDetail ? ` ${escapeTgHtml(stopLossDetail)}` : ''}`
  ];

  if (targetLines.length > 0) {
    lines.push('', ...targetLines);
  }

  const metaParts = [];
  if (Number.isFinite(Number(score))) metaParts.push(`<b>Score:</b> ${score}%${analysisSentiment ? ` ${escapeTgHtml(analysisSentiment)}` : ''}`);
  if (riskReward) metaParts.push(`<b>R:R:</b> ${escapeTgHtml(riskReward)}`);
  if (metaParts.length > 0) lines.push('', metaParts.join(' • '));

  if (marginLabel || positionSizeLabel) {
    const sizeLine = [
      marginLabel ? `<b>Margin:</b> ${escapeTgHtml(marginLabel)}` : null,
      positionSizeLabel ? `<b>Size:</b> ${escapeTgHtml(positionSizeLabel)}` : null
    ]
      .filter(Boolean)
      .join(' | ');
    if (sizeLine) lines.push(sizeLine);
  }

  if (Array.isArray(extraLines) && extraLines.length > 0) {
    lines.push('', ...extraLines);
  }

  if (reasonBreakdown) {
    lines.push(`🧠 <i>${escapeTgHtml(reasonBreakdown)}</i>`);
  }

  return {
    html: lines.join('\n'),
    signalUrl,
    displayCode,
    reply_markup: buildNewSignalInlineKeyboard(signalUrl)
  };
}

/**
 * Standardized follow-up alert for TP1, TP2, TP3+, Breakeven SL Activated, and SL Hit.
 * @param {object} params
 * @param {string} params.signalId
 * @param {string} [params.signalCode]
 * @param {'TP1'|'TP2'|'TP3'|'TP'|'BE'|'SL'|string} params.eventType
 * @param {number} [params.targetLevel]
 * @param {string} params.pair
 * @param {string} [params.timeframe]
 * @param {'LONG'|'SHORT'|string} params.direction
 * @param {number} [params.leverageNum]
 * @param {number} [params.entryPrice]
 * @param {string} [params.entryPriceFormatted]
 * @param {number} [params.eventPrice]
 * @param {string} [params.eventPriceFormatted]
 * @param {number} [params.stopLossPrice]
 * @param {string} [params.stopLossFormatted]
 * @param {boolean} [params.breakevenActive]
 * @param {number} [params.roiPct]
 * @param {string} [params.periodText]
 * @param {string|number|null} [params.chatId]
 * @param {number|null} [params.telegramMessageId]
 * @param {string} [params.tab]
 * @param {string} [params.baseUrlOverride]
 */
export function buildFollowUpTelegramMessage({
  signalId,
  signalCode,
  eventType, // 'TP1' | 'TP2' | 'TP3' | 'TP' | 'BE' | 'SL'
  targetLevel,
  pair,
  timeframe = '15m',
  direction,
  leverageNum = 10,
  entryPrice,
  entryPriceFormatted,
  eventPrice,
  eventPriceFormatted,
  stopLossPrice,
  stopLossFormatted,
  breakevenActive = false,
  roiPct = 0,
  periodText = '',
  chatId,
  telegramMessageId,
  tab = 'signals',
  baseUrlOverride
}) {
  const displayCode = formatSignalDisplayCode({ id: signalId, signalCode });
  const signalUrl = buildAppSignalDeepLink(signalId, tab, baseUrlOverride);
  const telegramMsgUrl = buildTelegramPostUrl(chatId, telegramMessageId);

  const header = buildStandardHeader({
    signalDisplayCode: displayCode,
    headerLinkUrl: telegramMsgUrl || signalUrl
  });

  const epStr = entryPriceFormatted
    ? (entryPriceFormatted.startsWith('$') ? entryPriceFormatted : `$${entryPriceFormatted}`)
    : `$${fmtPrice(entryPrice)}`;
  const hitStr = eventPriceFormatted
    ? (eventPriceFormatted.startsWith('$') ? eventPriceFormatted : `$${eventPriceFormatted}`)
    : `$${fmtPrice(eventPrice)}`;
  const slStr = stopLossFormatted
    ? (stopLossFormatted.startsWith('$') ? stopLossFormatted : `$${stopLossFormatted}`)
    : `$${fmtPrice(stopLossPrice)}`;

  const absRoi = Math.abs(Number(roiPct) || 0).toFixed(1);
  const signedRoi = Number(roiPct) >= 0 ? `+${absRoi}%` : `-${absRoi}%`;
  const levLabel = `${direction} ${leverageNum}x`;

  let titleLine = '';
  let priceLine = '';
  let slLine = '';

  if (eventType === 'BE') {
    titleLine = `🛡 <b>BREAKEVEN SL ACTIVATED — ${escapeTgHtml(pair)}</b> (${escapeTgHtml(timeframe)} • ${escapeTgHtml(levLabel)})`;
    priceLine = `📍 <b>Original Entry:</b> <code>${escapeTgHtml(epStr)}</code>`;
    slLine = `🛡 <b>Stop Loss:</b> <code>${escapeTgHtml(epStr)}</code> (Moved to BE ✓)`;
  } else if (eventType === 'SL') {
    titleLine = `🛑 <b>SL HIT — ${escapeTgHtml(pair)}</b> (${escapeTgHtml(timeframe)} • ${escapeTgHtml(levLabel)})`;
    priceLine = `📍 <b>Original Entry:</b> <code>${escapeTgHtml(epStr)}</code>\n❌ <b>Stop Loss Hit:</b> <code>${escapeTgHtml(hitStr)}</code> (${signedRoi} ROI)`;
    slLine = breakevenActive ? `🛡 <b>Status:</b> Closed at Breakeven SL` : `🛡 <b>Status:</b> STOPPED OUT`;
  } else {
    const lvl = targetLevel || (eventType === 'TP2' ? 2 : eventType === 'TP3' ? 3 : 1);
    const tpIcon = lvl >= 2 ? '🎯' : '✅';
    titleLine = `${tpIcon} <b>TP${lvl} HIT! — ${escapeTgHtml(pair)}</b> (${escapeTgHtml(timeframe)} • ${escapeTgHtml(levLabel)})`;
    priceLine = `📍 <b>Original Entry:</b> <code>${escapeTgHtml(epStr)}</code>\n💰 <b>Target Price:</b> <code>${escapeTgHtml(hitStr)}</code> (+${absRoi}% ROI)`;
    slLine = breakevenActive
      ? `🛡 <b>Stop Loss:</b> <code>${escapeTgHtml(epStr)}</code> (Moved to BE ✓)`
      : `🛡 <b>Stop Loss:</b> <code>${escapeTgHtml(slStr)}</code>`;
  }

  const lines = [header, titleLine];
  if (eventType === 'BE') {
    lines.push(priceLine, slLine, `📌 <b>Protection:</b> Trade is now risk-free at entry price.`);
  } else {
    lines.push(priceLine, slLine);
  }
  if (periodText) {
    lines.push(`⏱ <b>Duration:</b> ${escapeTgHtml(periodText)}`);
  }

  return {
    html: lines.join('\n'),
    signalUrl,
    telegramMsgUrl,
    displayCode,
    reply_to_message_id: Number.isFinite(Number(telegramMessageId)) && Number(telegramMessageId) > 0
      ? Math.floor(Number(telegramMessageId))
      : undefined,
    allow_sending_without_reply: true,
    reply_markup: buildFollowUpInlineKeyboard(signalUrl, telegramMsgUrl)
  };
}
