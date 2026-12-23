import { getMessaging, getToken, onMessage, isSupported } from 'firebase/messaging';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import firebaseApp, {
  auth,
  db,
  FCM_VAPID_KEY,
  ensureFirestoreReachable,
  isFirestoreConnectivityError,
  markFirestoreUnavailable
} from '../lib/firebase';

import { getDhakaDateKey } from '../utils/tradeOutcome';

export type NotificationCategory = 'signal' | 'entry' | 'tp' | 'sl' | 'whale' | 'price' | 'summary' | 'test';

export interface AppNotificationRecord {
  id: string;
  title: string;
  body: string;
  category: NotificationCategory;
  timestamp: number;
  read: boolean;
}

export interface PriceAlertRule {
  id: string;
  symbol: string; // e.g., BTCUSDT
  pair: string;   // e.g., BTC/USDT
  condition: 'above' | 'below';
  targetPrice: number;
  triggered: boolean;
  createdAt: number;
}

export interface NotificationPreferences {
  newSignal: boolean;
  entryHit: boolean;
  tpHit: boolean;
  slHit: boolean;
  whaleAlerts: boolean;
  priceSummary: boolean;
}

interface ExtendedNotificationOptions extends NotificationOptions {
  vibrate?: number[];
  renotify?: boolean;
}

const STORAGE_PREFS_KEY = 'acsb_notif_prefs_v2';
const STORAGE_VAPID_KEY = 'acsb_fcm_vapid_key_v2';
const STORAGE_FCM_TOKEN_KEY = 'acsb_fcm_token_v2';
const STORAGE_FCM_SYNCED_SIG_KEY = 'acsb_fcm_synced_sig_v1';
const STORAGE_NOTIF_HISTORY_KEY = 'acsb_notif_history_v2';
const STORAGE_PRICE_ALERTS_KEY = 'acsb_price_alerts_v2';
const STORAGE_DAILY_SUMMARY_KEY = 'acsb_daily_summary_date_v2';

let fcmForegroundListenerBound = false;

export async function saveFcmTokenToFirestore(
  token: string,
  options?: { force?: boolean; enabled?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    return { ok: false, error: 'Empty FCM token.' };
  }

  const uid = auth.currentUser?.uid || 'guest';
  const enabled = options?.enabled ?? true;
  const syncSig = `${cleanToken}:${uid}:${enabled ? '1' : '0'}`;

  if (!options?.force) {
    try {
      if (localStorage.getItem(STORAGE_FCM_SYNCED_SIG_KEY) === syncSig) {
        return { ok: true };
      }
    } catch {
      // Ignore storage read failure
    }
  }

  if (!(await ensureFirestoreReachable())) {
    return {
      ok: false,
      error: 'Cloud Firestore is currently unreachable; token kept locally.'
    };
  }

  try {
    const docId = cleanToken.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 180);
    await setDoc(
      doc(db, 'fcm_tokens', docId),
      {
        token: cleanToken,
        enabled,
        platform: 'web',
        projectId: 'acsb-crypto-bot',
        userId: auth.currentUser?.uid || null,
        userEmail: auth.currentUser?.email || null,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 200) : '',
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    try {
      localStorage.setItem(STORAGE_FCM_SYNCED_SIG_KEY, syncSig);
    } catch {
      // Ignore storage write failure
    }
    return { ok: true };
  } catch (err: unknown) {
    if (isFirestoreConnectivityError(err)) {
      markFirestoreUnavailable();
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to save FCM token to Firestore.'
    };
  }
}

export function getNotificationPreferences(): NotificationPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        newSignal: parsed.newSignal ?? true,
        entryHit: parsed.entryHit ?? true,
        tpHit: parsed.tpHit ?? true,
        slHit: parsed.slHit ?? true,
        whaleAlerts: parsed.whaleAlerts ?? true,
        priceSummary: parsed.priceSummary ?? true
      };
    }
  } catch {
    // Ignore storage read error
  }
  return {
    newSignal: true,
    entryHit: true,
    tpHit: true,
    slHit: true,
    whaleAlerts: true,
    priceSummary: true
  };
}

export function setNotificationPreferences(prefs: NotificationPreferences): void {
  try {
    localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(prefs));
    window.dispatchEvent(new CustomEvent('acsb-push-pref-changed', { detail: prefs }));
  } catch {
    // Ignore storage write error
  }
}

export function isPushNotificationsEnabled(): boolean {
  const prefs = getNotificationPreferences();
  return prefs.newSignal || prefs.entryHit || prefs.tpHit || prefs.slHit || prefs.whaleAlerts || prefs.priceSummary;
}

export function setPushNotificationsEnabled(enabled: boolean): void {
  setAllPushNotificationsEnabled(enabled);
}

export function setAllPushNotificationsEnabled(enabled: boolean): void {
  const next: NotificationPreferences = {
    newSignal: enabled,
    entryHit: enabled,
    tpHit: enabled,
    slHit: enabled,
    whaleAlerts: enabled,
    priceSummary: enabled
  };
  setNotificationPreferences(next);
}

export function getSavedVapidKey(): string {
  try {
    const saved = localStorage.getItem(STORAGE_VAPID_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // Ignore
  }
  return FCM_VAPID_KEY;
}

export function setSavedVapidKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (!trimmed) {
      localStorage.removeItem(STORAGE_VAPID_KEY);
    } else {
      localStorage.setItem(STORAGE_VAPID_KEY, trimmed);
    }
  } catch {
    // Ignore
  }
}

export function isValidVapidKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  return trimmed.length >= 24;
}

export function getSavedFcmToken(): string | null {
  try {
    return localStorage.getItem(STORAGE_FCM_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function getNotificationHistory(): AppNotificationRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_NOTIF_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore
  }
  return [];
}

export function appendNotificationHistory(record: Omit<AppNotificationRecord, 'id' | 'timestamp' | 'read'>): void {
  try {
    const existing = getNotificationHistory();
    const next: AppNotificationRecord = {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      read: false,
      ...record
    };
    const updated = [next, ...existing].slice(0, 50);
    localStorage.setItem(STORAGE_NOTIF_HISTORY_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('acsb-notification-added', { detail: next }));
  } catch {
    // Ignore
  }
}

export function markAllNotificationsRead(): void {
  try {
    const updated = getNotificationHistory().map((item) => ({ ...item, read: true }));
    localStorage.setItem(STORAGE_NOTIF_HISTORY_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('acsb-notification-added'));
  } catch {
    // Ignore
  }
}

export function getPriceAlerts(): PriceAlertRule[] {
  try {
    const raw = localStorage.getItem(STORAGE_PRICE_ALERTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore
  }
  return [];
}

export function savePriceAlerts(alerts: PriceAlertRule[]): void {
  try {
    localStorage.setItem(STORAGE_PRICE_ALERTS_KEY, JSON.stringify(alerts));
    window.dispatchEvent(new CustomEvent('acsb-price-alerts-changed'));
  } catch {
    // Ignore
  }
}

export function hasDailySummaryTriggeredToday(): boolean {
  try {
    const today = getDhakaDateKey();
    return localStorage.getItem(STORAGE_DAILY_SUMMARY_KEY) === today;
  } catch {
    return false;
  }
}

export function markDailySummaryTriggeredToday(): void {
  try {
    const today = getDhakaDateKey();
    localStorage.setItem(STORAGE_DAILY_SUMMARY_KEY, today);
  } catch {
    // Ignore
  }
}

function playAlertTone(category: NotificationCategory): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = category === 'sl' ? 'triangle' : 'sine';
    if (category === 'sl') {
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(260, now + 0.22);
    } else if (category === 'tp' || category === 'signal' || category === 'entry') {
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(990, now + 0.18);
    } else {
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
    }

    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  } catch {
    // Audio playback blocked before user gesture; ignore silently
  }
}

export interface MobileNotifyInput {
  title: string;
  body: string;
  category: NotificationCategory;
  tag?: string;
  url?: string;
  force?: boolean;
}

export interface MobileNotifyResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  via?: 'service-worker' | 'window-notification';
  error?: string;
}

export async function showMobileSystemNotification(
  input: MobileNotifyInput
): Promise<MobileNotifyResult> {
  const prefs = getNotificationPreferences();
  const cat = input.category;

  const isEnabledForCategory =
    input.force ||
    (cat === 'signal' && prefs.newSignal) ||
    (cat === 'entry' && prefs.entryHit) ||
    (cat === 'tp' && prefs.tpHit) ||
    (cat === 'sl' && prefs.slHit) ||
    ((cat === 'whale' || cat === 'price') && prefs.whaleAlerts) ||
    ((cat === 'summary' || cat === 'test') && prefs.priceSummary);

  // Always record in-app notification feed
  appendNotificationHistory({
    title: input.title,
    body: input.body,
    category: input.category
  });

  if (!isEnabledForCategory) {
    return { ok: false, permission: 'granted', error: 'Category disabled in notification preferences.' };
  }

  const permission = getNotificationPermissionState();
  if (permission === 'unsupported') {
    return { ok: false, permission, error: 'Notifications are not supported in this browser.' };
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      error:
        permission === 'denied'
          ? 'Notifications are blocked in browser/device site settings.'
          : 'Notification permission has not been granted yet.'
    };
  }

  playAlertTone(input.category);

  const notifOptions: ExtendedNotificationOptions = {
    body: input.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    vibrate: [200, 100, 200],
    silent: false,
    tag: input.tag || `acsb-${input.category}-${Date.now()}`,
    renotify: true,
    data: {
      url: input.url || '/',
      category: input.category
    }
  };

  try {
    if ('serviceWorker' in navigator) {
      const registration =
        (await navigator.serviceWorker.getRegistration('/')) ||
        (await navigator.serviceWorker.getRegistration('/sw.js')) ||
        (await Promise.race<ServiceWorkerRegistration | null>([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(() => resolve(null), 1500))
        ]));

      if (registration && typeof registration.showNotification === 'function') {
        await registration.showNotification(input.title, notifOptions);
        return { ok: true, permission, via: 'service-worker' };
      }
    }

    new Notification(input.title, notifOptions);
    return { ok: true, permission, via: 'window-notification' };
  } catch (err: unknown) {
    return {
      ok: false,
      permission,
      error: err instanceof Error ? err.message : 'Unable to show system notification.'
    };
  }
}

export interface PushSetupResult {
  permission: NotificationPermission | 'unsupported';
  fcmToken: string | null;
  fcmStatus: 'active' | 'missing-vapid' | 'unsupported' | 'denied' | 'error';
  firestoreSaved?: boolean;
  message: string;
}

export async function requestNotificationPermissionAndRegisterFcm(
  customVapidKey?: string,
  options?: { forceSyncFirestore?: boolean }
): Promise<PushSetupResult> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      permission: 'unsupported',
      fcmToken: null,
      fcmStatus: 'unsupported',
      message: 'Web Notifications are not supported on this device/browser.'
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = Notification.permission;
    }
  }

  if (permission !== 'granted') {
    return {
      permission,
      fcmToken: null,
      fcmStatus: 'denied',
      message:
        permission === 'denied'
          ? 'Notification permission was denied. Enable notifications in your browser or phone settings.'
          : 'Notification permission prompt was dismissed.'
    };
  }

  setAllPushNotificationsEnabled(true);

  if (!('serviceWorker' in navigator)) {
    return {
      permission,
      fcmToken: null,
      fcmStatus: 'unsupported',
      message: 'Browser notifications enabled (Service Worker unavailable for background push).'
    };
  }

  try {
    await navigator.serviceWorker.register('/sw.js');
  } catch {
    // Non-fatal
  }

  const vapidKeyToUse = (customVapidKey ?? getSavedVapidKey()).trim();
  if (!isValidVapidKey(vapidKeyToUse)) {
    return {
      permission,
      fcmToken: null,
      fcmStatus: 'missing-vapid',
      message: 'System notifications active!'
    };
  }

  try {
    const supported = await isSupported();
    if (!supported) {
      return {
        permission,
        fcmToken: null,
        fcmStatus: 'unsupported',
        message: 'System notifications active (FCM messaging not supported in this browser context).'
      };
    }

    const fcmSwReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
      scope: '/firebase-cloud-messaging-push-scope'
    });
    await navigator.serviceWorker.ready;

    const messaging = getMessaging(firebaseApp);

    if (!fcmForegroundListenerBound) {
      fcmForegroundListenerBound = true;
      onMessage(messaging, (payload) => {
        const title = payload.notification?.title || payload.data?.title || '🚀 ACSB Push Alert';
        const body = payload.notification?.body || payload.data?.body || 'New market update received.';
        showMobileSystemNotification({
          title,
          body,
          category: 'signal',
          tag: payload.data?.tag || `acsb-fcm-${Date.now()}`
        });
      });
    }

    const token = await getToken(messaging, {
      vapidKey: vapidKeyToUse,
      serviceWorkerRegistration: fcmSwReg
    });

    if (token) {
      try {
        localStorage.setItem(STORAGE_FCM_TOKEN_KEY, token);
      } catch {
        // Ignore
      }
      const saveRes = await saveFcmTokenToFirestore(token, {
        force: options?.forceSyncFirestore,
        enabled: true
      });
      return {
        permission,
        fcmToken: token,
        fcmStatus: 'active',
        firestoreSaved: saveRes.ok,
        message: saveRes.ok
          ? 'Background push alerts enabled and saved to Firestore (fcm_tokens)!'
          : `FCM token generated, but Firestore save failed (${saveRes.error || 'check Firestore rules'}).`
      };
    }

    return {
      permission,
      fcmToken: null,
      fcmStatus: 'error',
      message: 'Notifications granted, but no FCM registration token was returned.'
    };
  } catch (err: unknown) {
    return {
      permission,
      fcmToken: null,
      fcmStatus: 'error',
      message:
        err instanceof Error
          ? `System notifications active (FCM setup: ${err.message})`
          : 'System notifications active.'
    };
  }
}

export async function sendTestMobileNotification(): Promise<MobileNotifyResult> {
  if (getNotificationPermissionState() === 'default') {
    await requestNotificationPermissionAndRegisterFcm();
  }
  speakAlertText('ACSB Mobile system notifications and voice alerts are now active.');
  return showMobileSystemNotification({
    title: '🤖 ACSB Mobile Alerts Connected!',
    body: 'Real-time Signals, Entry hits, TP/SL alerts, and Whale spikes are now active on your device.',
    category: 'test',
    tag: `acsb-test-${Date.now()}`,
    force: true
  });
}

export function speakAlertText(text: string): void {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const isVoiceEnabled = localStorage.getItem('acsb_voice_alerts_enabled') !== 'false';
      if (!isVoiceEnabled) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.0;
      utterance.pitch = 1.0;
      window.speechSynthesis.speak(utterance);
    }
  } catch {
    // Ignore
  }
}

