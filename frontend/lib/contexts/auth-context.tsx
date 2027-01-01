'use client';

/**
 * Authentication context provider
 * Manages user authentication state and provides auth methods
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { translateOutsideReact } from '../i18n-messages';
import { getCurrentUser, localLogin, login as apiLogin, microsoftLogin as apiMicrosoftLogin, logout as apiLogout, refreshToken, User } from '../auth-client';
import { onAppEvent } from '@/lib/app-events';

/** 30 minutes before the access token runs out (8 hours). */
const RENEW_EVERY_MS = 450 * 60 * 1000;
/** After a renewal that got no answer: many tries fit into those 30 minutes. */
const RENEW_RETRY_MS = 60 * 1000;

export interface AuthContextType {
  user: User | null;
  loading: boolean;
  /** The server did not say who is signed in (a fault, no connection). Not «signed out»: the
   *  page asks again (`recheckSession`) instead of showing a login form. */
  sessionUnknown: boolean;
  /** «Abmelden» was pressed here: the next login starts at its home, not on this page. */
  signedOut: boolean;
  /** Ask again. The user, `null` for «nobody», `undefined` while there is still no answer. */
  recheckSession: () => Promise<User | null | undefined>;
  login: (username: string, password: string) => Promise<User>;
  microsoftLogin: (code: string, state: string) => Promise<void>;
  logout: () => Promise<void>;
  isAdmin: boolean;
  isEditor: boolean;  // true for both editor and admin roles
  isViewer: boolean;  // read-only viewer role
  /** Signed in with a right. An account that no administrator allowed yet (role `pending`) is a
   *  `user` but not authenticated: nothing of the app is read for it (`AccountPending`). */
  isAuthenticated: boolean;
}

// Exported for one reason: the standby gate (lib/contexts/standby-context.tsx) re-provides it
// with editing switched off while the open Ereignis is only mirrored.
export const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionUnknown, setSessionUnknown] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const localAsked = useRef(false);
  // Mirror of `user` for the session-expired listener (registered once).
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const recheckSession = useCallback(async () => {
    try {
      // The access token ends after 8 hours, the login after 7 days (90 on a «Stations-PC»):
      // a device that was closed in between is still signed in.
      let found = (await getCurrentUser()) ?? (await refreshToken());
      // No session? This might be the machine the stack runs on. ONE silent attempt at the
      // passwordless local login before anyone sees a form (lib/auth-client.localLogin) —
      // 404 everywhere it isn't configured, 403 everywhere that isn't that machine. Once per
      // page load on purpose: the provider sits in the root layout and does not re-mount on
      // client navigation, so «Abmelden» → /login stays signed out until the next reload.
      if (!found && !localAsked.current) {
        localAsked.current = true;
        found = await localLogin();
      }
      setUser(found);
      if (found) setSignedOut(false);
      setSessionUnknown(false);
      return found;
    } catch (error) {
      // Caught here: this provider sits in the root layout above every error boundary.
      console.warn('[Auth] No answer to the session check:', error);
      setSessionUnknown(true);
      return undefined;
    }
  }, []);

  useEffect(() => {
    void recheckSession().finally(() => setLoading(false));
  }, [recheckSession]); // Only runs once, on mount

  useEffect(() => {
    // A cookie-authenticated request answered 401 and the login could not be renewed
    // (`lib/api/http.ts` tries first): it ended or was revoked. Public form and viewer tokens expire independently.
    // Without it, every mutation fails silently and optimistic UI reverts
    // with no explanation until the user happens to reload.
    const handleSessionExpired = () => {
      if (!userRef.current) return; // already logged out / public token page
      userRef.current = null;
      setUser(null);
      toast.error(translateOutsideReact('notifications.auth.sessionExpiredTitle'), {
        description: translateOutsideReact('notifications.auth.sessionExpiredDescription'),
      });
    };
    return onAppEvent('kp:session-expired', handleSessionExpired);
  }, []);

  // Renew the login while somebody is signed in. A renewed user is a new object, so the effect
  // runs again and the next renewal is due a full interval later.
  useEffect(() => {
    if (!user) return;
    let ended = false;
    let timer: ReturnType<typeof setTimeout>;
    const renew = async () => {
      try {
        const renewed = await refreshToken();
        if (ended) return;
        // Worth a line even in production: the session ends without anyone asking for it.
        if (!renewed) console.warn('[Auth] Renewal refused, signing out');
        setUser(renewed);
      } catch (error) {
        if (ended) return;
        // The server did not say «no»: the login is still good, so ask again soon.
        console.warn('[Auth] Login not renewed, trying again:', error);
        timer = setTimeout(() => void renew(), RENEW_RETRY_MS);
      }
    };
    timer = setTimeout(() => void renew(), RENEW_EVERY_MS);
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [user]);

  const login = async (username: string, password: string) => {
    const loggedInUser = await apiLogin(username, password);
    setUser(loggedInUser);
    setSignedOut(false);
    return loggedInUser;
  };

  const microsoftLogin = async (code: string, state: string) => {
    const loggedInUser = await apiMicrosoftLogin(code, state);
    setUser(loggedInUser);
  };

  const logout = async () => {
    // First: a request that finds the session gone meanwhile must not count as one that ended.
    setSignedOut(true);
    await apiLogout();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      sessionUnknown,
      signedOut,
      recheckSession,
      login,
      microsoftLogin,
      logout,
      isAdmin: user?.role === 'admin',
      isEditor: user?.role === 'editor' || user?.role === 'admin',  // admin has editor privileges
      isViewer: user?.role === 'viewer',
      isAuthenticated: !!user && user.role !== 'pending',
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
