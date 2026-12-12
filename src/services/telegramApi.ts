import { AcsbSignal } from '../data/scannerData';

export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  chatTitle?: string;
  chatUsername?: string;
  botUsername?: string;
  latencyMs: number;
  error?: string;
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
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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
      text: 'Connected to Asraful Crypto Signal ✅',
      parse_mode: 'HTML',
      disable_web_page_preview: true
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
  htmlText: string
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
    const data = await postToTelegramEndpoint(token, 'sendMessage', {
      chat_id: chatId,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    });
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
  options: { includeRiskMetrics?: boolean } = { includeRiskMetrics: true }
): string {
  const dirIcon = sig.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
  const tpLines = [
    ...sig.scalpingTargets.map(
      (tp) => `🎯 <b>TP${tp.targetNum}:</b> <code>${escapeHtml(tp.price)}</code> (${escapeHtml(tp.roi)})`
    ),
    ...sig.dayTradingTargets.slice(0, 2).map(
      (tp) => `🎯 <b>TP${tp.targetNum}:</b> <code>${escapeHtml(tp.price)}</code> (${escapeHtml(tp.roi)})`
    )
  ].join('\n');

  const riskBlock = options.includeRiskMetrics !== false
    ? `\n\n💼 <b>Margin :</b> ${escapeHtml(sig.margin)}\n📊 <b>Position Size :</b> ${escapeHtml(sig.positionSize)}\n🎯 <b>Risk / Reward (TP3) :</b> ${escapeHtml(sig.riskReward)} • <b>AI Score:</b> ${sig.score}% ${escapeHtml(sig.analysisSentiment)}`
    : '';

  return (
    `🤖 <b>AMTOLA CRYPTO SIGNALS BOT (ACSB)</b>\n\n` +
    `🪙 <b>Coin:</b> #${escapeHtml(sig.coin)}\n` +
    `📈 <b>Direction:</b> <b>${dirIcon}</b>\n` +
    `⚡ <b>Leverage:</b> ${escapeHtml(sig.leverage)}\n` +
    `★ <b>Entry:</b> <code>${escapeHtml(sig.entryRange)}</code> ★\n` +
    `🔥<b>Stoploss :</b> <code>${escapeHtml(sig.stopLoss)}</code> ${escapeHtml(sig.stopLossDetail)}🔥\n\n` +
    `<b>ミ★ TARGETS (TP1 – TP5) ★彡</b>\n` +
    `${tpLines}` +
    `${riskBlock}`
  );
}

export function formatTelegramTpSlAlertHtml(params: {
  pair: string;
  direction: 'LONG' | 'SHORT';
  leverageNum: number;
  type: 'TP' | 'SL';
  targetLevel?: number;
  targetPriceFormatted: string;
  entryPriceFormatted: string;
  roiPct: number;
  periodText: string;
}): string {
  const cleanPair = escapeHtml(params.pair);
  const period = escapeHtml(params.periodText);

  if (params.type === 'TP') {
    const roiStr = Math.abs(params.roiPct).toFixed(4);
    return (
      `<b>Binance Futures</b>\n` +
      `#${cleanPair} Take-Profit target ${params.targetLevel || 1} ✅\n` +
      `Profit: ${roiStr}% 📈\n` +
      `Period: ${period} ⏰\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `Direction: <b>${params.direction} ${params.leverageNum}x</b> | Entry: <code>$${escapeHtml(params.entryPriceFormatted)}</code> | Hit: <code>$${escapeHtml(params.targetPriceFormatted)}</code>`
    );
  }

  return (
    `<b>Binance Futures</b>\n` +
    `#${cleanPair} Stop-Loss Hit ❌ (STOPPED OUT)\n` +
    `Loss: ${params.roiPct.toFixed(4)}% 📉\n` +
    `Period: ${period} ⏰\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `Direction: <b>${params.direction} ${params.leverageNum}x</b> | Entry: <code>$${escapeHtml(params.entryPriceFormatted)}</code> | SL: <code>$${escapeHtml(params.targetPriceFormatted)}</code>`
  );
}
