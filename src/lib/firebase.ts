import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  type Firestore
} from 'firebase/firestore';

export const firebaseConfig = {
  apiKey: "AIzaSyDhHSdiXu1fP5_oI-nwNq71iItE3TAVD1s",
  authDomain: "acsb-crypto-bot.firebaseapp.com",
  projectId: "acsb-crypto-bot",
  storageBucket: "acsb-crypto-bot.firebasestorage.app",
  messagingSenderId: "475088158364",
  appId: "1:475088158364:web:7feadc1242a22edd3cf759",
  measurementId: "G-ZWQH9S791F"
};

export const FCM_VAPID_KEY = "BFM3VlVXDY77GLR8wOVZO-9Xv3Tbosll0mxxeNHyxSvPSTaQwnC1IbmlR2r2bshHzqI3sgr9g7HFmbnghtiuiXY";

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Prefer HTTP long-polling and in-memory cache so sandboxed iframes / proxies
// do not stall for 10s on blocked WebChannel streams or IndexedDB locks.
function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(app, {
      experimentalForceLongPolling: true,
      localCache: memoryLocalCache()
    });
  } catch {
    return getFirestore(app);
  }
}

export const db = createFirestoreInstance();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Fast reachability gate so the app never dispatches doomed SDK streams
// (which emit a 10s "Could not reach Cloud Firestore backend" error) when
// Firestore is offline, blocked by proxy/firewall, or service-disabled.
const FIRESTORE_PROBE_TTL_OK_MS = 60_000;
const FIRESTORE_PROBE_TTL_FAIL_MS = 5 * 60_000;
const FIRESTORE_PROBE_TIMEOUT_MS = 2_500;

let firestoreReachableCache: { ok: boolean; checkedAt: number } | null = null;
let firestoreProbeInFlight: Promise<boolean> | null = null;

export function markFirestoreUnavailable(): void {
  firestoreReachableCache = { ok: false, checkedAt: Date.now() };
}

export function isFirestoreConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const code = String(e.code || '').toLowerCase();
  const msg = String(e.message || '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'permission-denied' ||
    msg.includes('offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('failed to get document because the client is offline') ||
    msg.includes('permission denied on the service')
  );
}

export async function ensureFirestoreReachable(options?: { force?: boolean }): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const now = Date.now();
  if (!options?.force && firestoreReachableCache) {
    const ttl = firestoreReachableCache.ok
      ? FIRESTORE_PROBE_TTL_OK_MS
      : FIRESTORE_PROBE_TTL_FAIL_MS;
    if (now - firestoreReachableCache.checkedAt < ttl) {
      return firestoreReachableCache.ok;
    }
  }
  if (firestoreProbeInFlight) {
    return firestoreProbeInFlight;
  }

  firestoreProbeInFlight = (async () => {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), FIRESTORE_PROBE_TIMEOUT_MS);
    try {
      const probeUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        firebaseConfig.projectId
      )}/databases/(default)/documents/acsb_indicator_engine/global_terminal`;
      const res = await fetch(probeUrl, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal
      });
      // 200 (doc exists) or 404 (doc missing) means Firestore backend is reachable & enabled.
      // 403/5xx means service access denied or unavailable; fall back silently to Supabase/local cache.
      if (res.ok || res.status === 404) {
        firestoreReachableCache = { ok: true, checkedAt: Date.now() };
        return true;
      }
      firestoreReachableCache = { ok: false, checkedAt: Date.now() };
      return false;
    } catch {
      firestoreReachableCache = { ok: false, checkedAt: Date.now() };
      return false;
    } finally {
      globalThis.clearTimeout(timer);
      firestoreProbeInFlight = null;
    }
  })();

  return firestoreProbeInFlight;
}

export function formatFirebaseAuthError(err: unknown): string {
  if (!err || typeof err !== 'object') {
    return 'Authentication failed. Please try again.';
  }
  const error = err as { code?: string; message?: string };
  switch (error.code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact support for help.';
    case 'auth/user-not-found':
      return 'No account found with this email address.';
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Please log in instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Please use at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection and try again.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before completing.';
    case 'auth/cancelled-popup-request':
      return 'Google sign-in was cancelled.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Please allow popups and retry.';
    case 'auth/unauthorized-domain':
      return `This domain (${window.location.hostname}) is not yet authorized in Firebase Auth settings. Add it under Firebase Console > Authentication > Settings > Authorized domains.`;
    case 'auth/operation-not-allowed':
      return 'This sign-in provider is not enabled in Firebase Authentication Console.';
    default:
      return error.message || 'Authentication failed. Please try again.';
  }
}

export default app;
