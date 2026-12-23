import { AcsbSignal } from '../data/scannerData';

export const BOT_BRAND_NAME = 'Amtola Crypto Signal Bot (ACSB)';
export const BOT_SOURCE_TAG = 'Source: 24/7 Server Bot';

export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  chatTitle?: string;
  chatUsername?: string;
  botUsername?: string;
  latencyMs: number;
  error?: string;
}

export interface TelegramInlineButton {
  text: string;
  url: string;
}

export interface TelegramSendOptions {
  replyMarkup?: { inline_keyboard: TelegramInlineButton[][] };
  replyToMessageId?: number | null;
  allowSendingWithoutReply?: boolean;
}

export function normalizeTelegramChatId(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';

  // Numeric channel/group IDs like -1001234567890 or -987654321
  if (/^-?\d+$/.test(trimmed)) {
    return trimmed;
  }

  // URL forms like https://t.me/MyChannel or t.me/MyChannel
  if (trimmed.includes('t.me/')) {
    const afterDomain = trimmed.split('t.me/')[1] || '';
    const slug = afterDomain.split(/[/?#]/)[0].trim();
    if (!slug) return '';
    return slug.startsWith('@') ? slug : `@${slug}`;
  }

  // @username or bare username
  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const LIVE_APP_URL =
  'https://ais-pre-t4wutlf4fiil222nbdsljg-356353888271.asia-southeast1.run.app';

export function getAppBaseUrl(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  const candidates = [env?.VITE_APP_BASE_URL, env?.VITE_APP_URL];
  for (const raw of candidates) {
    const trimmed = (raw || '').trim();
    if (
      trimmed &&
      /^https:\/\//i.test(trimmed) &&
      !/localhost|127\.0\.0\.1|0\.0\.0\.0|ais-dev-/i.test(trimmed)
    ) {
      return trimmed.replace(/\/+$/, '');
    }
  }
  return LIVE_APP_URL;
}

export function formatSignalDisplayCode(id: string, signalCode?: string): string {
  if (signalCode && signalCode.trim()) {
    return signalCode.trim().replace(/^#/, '');
  }
  const raw = String(id || '').trim();
  if (/^SIG-\d+$/i.test(raw)) return raw.toUpperCase();
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 3) {
    return `SIG-${digits.slice(-4)}`;
  }
  return raw || 'SIG-001';
}

export function buildAppSignalDeepLink(signalId: string, tab: 'signals' | 'portfolio' = 'signals'): string {
  return `${getAppBaseUrl()}/?tab=${encodeURIComponent(tab)}&signalId=${encodeURIComponent(signalId)}`;
}

/**
 * Generates direct jump URL to the original Telegram message:
 * - Public channel: https://t.me/<username>/<messageId>
 * - Private channel (-100XXXXXXXXXX): https://t.me/c/<cleanId>/<messageId>
 */
export function buildTelegramPostUrl(chatId: string | undefined | null, messageId: number | undefined | null): string | null {
  const msgId = Number(messageId);
  if (!Number.isFinite(msgId) || msgId <= 0) return null;
  const raw = String(chatId || '').trim();
  if (!raw) return null;

  if (/^-100\d+$/.test(raw)) {
    return `https://t.me/c/${raw.slice(4)}/${Math.floor(msgId)}`;
  }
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

export function buildNewSignalInlineKeyboard(signalUrl: string): { inline_keyboard: TelegramInlineButton[][] } {
  return {
    inline_keyboard: [[{ text: '📊 Open Signal in App', url: signalUrl }]]
  };
}

export function buildFollowUpInlineKeyboard(
  signalUrl: string,
  telegramMsgUrl?: string | null
): { inline_keyboard: TelegramInlineButton[][] } {
  const rows: TelegramInlineButton[][] = [];
  if (telegramMsgUrl) {
    rows.push([{ text: '🔼 View Original Signal in Telegram', url: telegramMsgUrl }]);
  }
  rows.push([{ text: '📊 Open Signal in App', url: signalUrl }]);
  return { inline_keyboard: rows };
}

async function postToTelegramEndpoint(
  token: string,
  method: 'sendMessage' | 'getMe',
  payload?: Record<string, unknown>
): Promise<{ ok: boolean; result?: any; description?: string }> {
  const cleanToken = token.trim();
  const directUrl = `https://api.telegram.org/bot${encodeURIComponent(cleanToken)}/${method}`;

  try {
    const res = await fetch(directUrl, {
      method: payload ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json' } : undefined,
      body: payload ? JSON.stringify(payload) : undefined
    });
    const data = await res.json();
    return data;
  } catch {
    // Fallback via backend relay if direct browser network/CORS is restricted
    const proxyRes = await fetch('/api/telegram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: cleanToken,
        method,
        payload
      })
    });
    const proxyData = await proxyRes.json();
    return proxyData;
  }
}

export async function verifyAndTestTelegramConnection(
  botToken: string,
  rawChatId: string
): Promise<TelegramSendResult> {
  const start = performance.now();
  const token = botToken.trim();
  const chatId = normalizeTelegramChatId(rawChatId);

  if (!token) {
    return { ok: false, latencyMs: 0, error: 'Telegram Bot Token is required.' };
  }
  if (!chatId) {
    return { ok: false, latencyMs: 0, error: 'Target Channel Username or Chat ID is required.' };
  }

  try {
    const meData = await postToTelegramEndpoint(token, 'getMe');
    if (!meData.ok) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - start),
        error: meData.description || 'Invalid Bot Token (getMe failed).'
      };
    }

    const botUsername = meData.result?.username ? `@${meData.result.username}` : undefined;

    const sendData = await postToTelegramEndpoint(token, 'sendMessage', {
      chat_id: chatId,
      text: `🤖 <b>${BOT_BRAND_NAME}</b>\n📡 ${BOT_SOURCE_TAG}\n━━━━━━━━━━━━━━━━\nConnected to ${BOT_BRAND_NAME} ✅`,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      disable_notification: true
    });

    const latencyMs = Math.round(performance.now() - start);
    if (!sendData.ok) {
      return {
        ok: false,
        botUsername,
        latencyMs,
        error: sendData.description || 'Failed to send test message to channel.'
      };
    }

    return {
      ok: true,
      messageId: sendData.result?.message_id,
      chatTitle: sendData.result?.chat?.title,
      chatUsername: sendData.result?.chat?.username ? `@${sendData.result.chat.username}` : chatId,
      botUsername,
      latencyMs
    };
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      error: err?.message || 'Network error contacting Telegram Bot API.'
    };
  }
}

export async function sendTelegramHtmlMessage(
  botToken: string,
  rawChatId: string,
  htmlText: string,
  options?: TelegramSendOptions
): Promise<TelegramSendResult> {
  const start = performance.now();
  const token = botToken.trim();
  const chatId = normalizeTelegramChatId(rawChatId);

  if (!token || !chatId) {
    return {
      ok: false,
      latencyMs: 0,
      error: 'Telegram Bot Token and Target Channel must be configured.'
    };
  }

  try {
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      disable_notification: true
    };
    if (options?.replyMarkup) {
      payload.reply_markup = options.replyMarkup;
    }
    if (Number.isFinite(Number(options?.replyToMessageId)) && Number(options?.replyToMessageId) > 0) {
      payload.reply_to_message_id = Math.floor(Number(options?.replyToMessageId));
      payload.allow_sending_without_reply = options?.allowSendingWithoutReply !== false;
    }

    const data = await postToTelegramEndpoint(token, 'sendMessage', payload);
    const latencyMs = Math.round(performance.now() - start);

    if (!data.ok) {
      return {
        ok: false,
        latencyMs,
        error: data.description || 'Telegram API rejected message.'
      };
    }

    return {
      ok: true,
      messageId: data.result?.message_id,
      chatTitle: data.result?.chat?.title,
      chatUsername: data.result?.chat?.username ? `@${data.result.chat.username}` : chatId,
      latencyMs
    };
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      error: err?.message || 'Network error sending message to Telegram.'
    };
  }
}

export function formatTelegramSignalHtml(
  sig: AcsbSignal,
  options: { includeRiskMetrics?: boolean; timeframe?: string; signalCode?: string } = { includeRiskMetrics: true }
): string {
  const dirIcon = sig.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
  const displayCode = formatSignalDisplayCode(sig.id, options.signalCode);
  const signalUrl = buildAppSignalDeepLink(sig.id, 'signals');
  const timeframe = options.timeframe || '1H';
  const tpLines = [
    ...sig.scalpingTargets.map(
      (tp) => `🎯 <b>TP${tp.targetNum}:</b> <code>${escapeHtml(tp.price)}</code> (${escapeHtml(tp.roi)})`
    ),
    ...sig.dayTradingTargets.slice(0, 2).map(
      (tp) => `🎯 <b>TP${tp.targetNum}:</b> <code>${escapeHtml(tp.price)}</code> (${escapeHtml(tp.roi)})`
    )
  ].join('\n');

  const riskBlock = options.includeRiskMetrics !== false
    ? `\n\n💼 <b>Margin:</b> ${escapeHtml(sig.margin)}\n📊 <b>Position Size:</b> ${escapeHtml(sig.positionSize)}\n🎯 <b>R:R (TP3):</b> ${escapeHtml(sig.riskReward)} • <b>Score:</b> ${sig.score}% ${escapeHtml(sig.analysisSentiment)}`
    : '';

  return (
    `🤖 <b>${BOT_BRAND_NAME}</b>\n` +
    `📡 ${BOT_SOURCE_TAG} | Signal: <a href="${escapeHtml(signalUrl)}">#${escapeHtml(displayCode)}</a>\n` +
    `━━━━━━━━━━━━━━━━\n` +
    `🚀 <b>NEW SIGNAL — ${escapeHtml(sig.coin)}</b> (${escapeHtml(timeframe)} • ${dirIcon} ${escapeHtml(sig.leverage)})\n` +
    `📍 <b>Entry:</b> <code>${escapeHtml(sig.entryRange)}</code>\n` +
    `🛡 <b>Stop Loss:</b> <code>${escapeHtml(sig.stopLoss)}</code> ${escapeHtml(sig.stopLossDetail)}\n\n` +
    `${tpLines}` +
    `${riskBlock}`
  );
}

export function formatTelegramTpSlAlertHtml(params: {
  signalId?: string;
  signalCode?: string;
  pair: string;
  timeframe?: string;
  direction: 'LONG' | 'SHORT';
  leverageNum: number;
  type: 'TP' | 'BE' | 'SL';
  targetLevel?: number;
  targetPriceFormatted: string;
  entryPriceFormatted: string;
  stopLossFormatted?: string;
  breakevenActive?: boolean;
  roiPct: number;
  periodText: string;
  chatId?: string;
  telegramMessageId?: number | null;
}): string {
  const cleanPair = escapeHtml(params.pair);
  const period = escapeHtml(params.periodText);
  const tf = escapeHtml(params.timeframe || '15m');
  const displayCode = formatSignalDisplayCode(params.signalId || params.pair, params.signalCode);
  const signalUrl = buildAppSignalDeepLink(params.signalId || params.pair, params.type === 'SL' ? 'portfolio' : 'signals');
  const telegramMsgUrl = buildTelegramPostUrl(params.chatId, params.telegramMessageId);
  const headerLink = telegramMsgUrl || signalUrl;

  const header =
    `🤖 <b>${BOT_BRAND_NAME}</b>\n` +
    `📡 ${BOT_SOURCE_TAG} | Signal: <a href="${escapeHtml(headerLink)}">#${escapeHtml(displayCode)}</a>\n` +
    `━━━━━━━━━━━━━━━━`;

  const entryDisplay = params.entryPriceFormatted.startsWith('$')
    ? params.entryPriceFormatted
    : `$${params.entryPriceFormatted}`;
  const targetDisplay = params.targetPriceFormatted.startsWith('$')
    ? params.targetPriceFormatted
    : `$${params.targetPriceFormatted}`;
  const slDisplay = params.stopLossFormatted
    ? (params.stopLossFormatted.startsWith('$') ? params.stopLossFormatted : `$${params.stopLossFormatted}`)
    : targetDisplay;

  if (params.type === 'BE') {
    return (
      `${header}\n` +
      `🛡 <b>BREAKEVEN SL ACTIVATED — ${cleanPair}</b> (${tf} • ${params.direction} ${params.leverageNum}x)\n` +
      `📍 <b>Original Entry:</b> <code>${escapeHtml(entryDisplay)}</code>\n` +
      `🛡 <b>Stop Loss:</b> <code>${escapeHtml(entryDisplay)}</code> (Moved to BE ✓)\n` +
      `⏱ <b>Duration:</b> ${period}`
    );
  }

  if (params.type === 'TP') {
    const lvl = params.targetLevel || 1;
    const icon = lvl >= 2 ? '🎯' : '✅';
    const roiStr = Math.abs(params.roiPct).toFixed(1);
    const slLine = params.breakevenActive
      ? `🛡 <b>Stop Loss:</b> <code>${escapeHtml(entryDisplay)}</code> (Moved to BE ✓)`
      : `🛡 <b>Stop Loss:</b> <code>${escapeHtml(slDisplay)}</code>`;
    return (
      `${header}\n` +
      `${icon} <b>TP${lvl} HIT! — ${cleanPair}</b> (${tf} • ${params.direction} ${params.leverageNum}x)\n` +
      `📍 <b>Original Entry:</b> <code>${escapeHtml(entryDisplay)}</code>\n` +
      `💰 <b>Target Price:</b> <code>${escapeHtml(targetDisplay)}</code> (+${roiStr}% ROI)\n` +
      `${slLine}\n` +
      `⏱ <b>Duration:</b> ${period}`
    );
  }

  return (
    `${header}\n` +
    `🛑 <b>SL HIT — ${cleanPair}</b> (${tf} • ${params.direction} ${params.leverageNum}x)\n` +
    `📍 <b>Original Entry:</b> <code>${escapeHtml(entryDisplay)}</code>\n` +
    `❌ <b>Stop Loss Hit:</b> <code>${escapeHtml(targetDisplay)}</code> (${params.roiPct.toFixed(1)}% ROI)\n` +
    `⏱ <b>Duration:</b> ${period}`
  );
}
