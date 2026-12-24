import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithPopup,
  signOut,
  updateProfile,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence
} from 'firebase/auth';
import { auth, googleProvider, formatFirebaseAuthError } from '../lib/firebase';
import { requestNotificationPermissionAndRegisterFcm } from '../services/notifications';

interface AuthContextValue {
  user: User | null;
  authLoading: boolean;
  isGuest: boolean;
  loginWithEmail: (email: string, password: string, remember?: boolean) => Promise<void>;
  registerWithEmail: (username: string, email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  sendResetEmail: (email: string) => Promise<void>;
  enterGuestMode: () => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [isGuest, setIsGuest] = useState<boolean>(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        setIsGuest(false);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          void requestNotificationPermissionAndRegisterFcm();
        }
      } else {
        setIsGuest(true);
      }
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  const loginWithEmail = useCallback(async (email: string, password: string, remember = true) => {
    try {
      await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      setUser(cred.user);
      setIsGuest(false);
      void requestNotificationPermissionAndRegisterFcm();
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  const registerWithEmail = useCallback(async (username: string, email: string, password: string) => {
    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      const cleanName = username.trim();
      if (cleanName) {
        await updateProfile(cred.user, { displayName: cleanName });
        await cred.user.reload();
      }
      setUser(auth.currentUser || cred.user);
      setIsGuest(false);
      void requestNotificationPermissionAndRegisterFcm();
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  const loginWithGoogle = useCallback(async () => {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setUser(cred.user);
      setIsGuest(false);
      void requestNotificationPermissionAndRegisterFcm();
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  const sendResetEmail = useCallback(async (email: string) => {
    try {
      await sendPasswordResetEmail(auth, email.trim());
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  const enterGuestMode = useCallback(() => {
    setIsGuest(true);
  }, []);

  const logout = useCallback(async () => {
    try {
      if (auth.currentUser) {
        await signOut(auth);
      }
      setUser(null);
      setIsGuest(true);
    } catch (err) {
      throw new Error(formatFirebaseAuthError(err));
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authLoading,
        isGuest,
        loginWithEmail,
        registerWithEmail,
        loginWithGoogle,
        sendResetEmail,
        enterGuestMode,
        logout
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
