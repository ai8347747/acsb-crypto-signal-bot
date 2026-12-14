import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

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
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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
