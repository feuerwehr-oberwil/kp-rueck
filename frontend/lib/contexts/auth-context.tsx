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

export interface AuthContextType {
  user: User | null;
  loading: boolean;
  /** The server did not say who is signed in (a fault, no connection). Not «signed out»: the
   *  page asks again (`recheckSession`) instead of showing a login form. */
  sessionUnknown: boolean;
  /** Ask again. The user, `null` for «nobody», `undefined` while there is still no answer. */
  recheckSession: () => Promise<User | null | undefined>;
  login: (username: string, password: string) => Promise<User>;
  microsoftLogin: (code: string, state: string) => Promise<void>;
  logout: () => Promise<void>;
  isAdmin: boolean;
  isEditor: boolean;  // true for both editor and admin roles
  isViewer: boolean;  // read-only viewer role
  isAuthenticated: boolean;
}

// Exported for one reason: the standby gate (lib/contexts/standby-context.tsx) re-provides it
// with editing switched off while the open Ereignis is only mirrored.
export const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionUnknown, setSessionUnknown] = useState(false);
  const localAsked = useRef(false);
  const refreshIntervalRef = useRef<NodeJS.Timeout | null>(null);
  // Mirror of `user` for the session-expired listener (registered once).
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const recheckSession = useCallback(async () => {
    try {
      let found = await getCurrentUser();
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
    // A cookie-authenticated request answered 401, e.g. after the laptop slept
    // past token expiry. Public form and viewer tokens expire independently.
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

  useEffect(() => {
    // Set up token refresh interval when user is logged in
    if (user) {
      // Clear any existing interval
      if (refreshIntervalRef.current) {
        clearInterval(refreshIntervalRef.current);
      }

      // Never rejects: a failed refresh signs out.
      const refreshSession = async () => {
        try {
          const refreshedUser = await refreshToken();
          if (refreshedUser) {
            setUser(refreshedUser);
          } else {
            // Refresh failed, user is logged out. Worth a line even in production:
            // the session ends without anyone asking for it.
            console.warn('[Auth] Auto-refresh failed, signing out');
            setUser(null);
          }
        } catch (error) {
          console.error('[Auth] Token refresh error:', error);
          setUser(null);
        }
      };
      // Set up token refresh interval (7.5 hours - 30 min before 8 hour expiration)
      refreshIntervalRef.current = setInterval(() => void refreshSession(), 450 * 60 * 1000);
    } else {
      // User logged out - clear refresh interval
      if (refreshIntervalRef.current) {
        clearInterval(refreshIntervalRef.current);
        refreshIntervalRef.current = null;
      }
    }

    // Cleanup on unmount
    return () => {
      if (refreshIntervalRef.current) {
        clearInterval(refreshIntervalRef.current);
        refreshIntervalRef.current = null;
      }
    };
  }, [user]); // Re-run when user changes (login/logout)

  const login = async (username: string, password: string) => {
    const loggedInUser = await apiLogin(username, password);
    setUser(loggedInUser);
    return loggedInUser;
  };

  const microsoftLogin = async (code: string, state: string) => {
    const loggedInUser = await apiMicrosoftLogin(code, state);
    setUser(loggedInUser);
  };

  const logout = async () => {
    await apiLogout();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      sessionUnknown,
      recheckSession,
      login,
      microsoftLogin,
      logout,
      isAdmin: user?.role === 'admin',
      isEditor: user?.role === 'editor' || user?.role === 'admin',  // admin has editor privileges
      isViewer: user?.role === 'viewer',
      isAuthenticated: !!user,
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
