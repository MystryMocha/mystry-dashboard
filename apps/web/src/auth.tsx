import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AuthSetupStatus, AuthUser } from '@mystry/shared';
import { api, ApiError, getToken, setToken, UNAUTHORIZED_EVENT } from './api';
import { errorMessage } from './errors';
import { useI18n } from './i18n';

type AuthState = {
  user: AuthUser | null;
  loading: boolean;
  needsSetup: boolean;
  /** A user is signed in and the panel is set up, so the signed-in pages may show. */
  signedIn: boolean;
  isAdmin: boolean;
  statusError: string | null;
  login: (username: string, password: string) => Promise<void>;
  setup: (username: string, password: string, setupToken: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
  /** Stores a reissued token together with its user, after the user changes their own password. */
  setSignedIn: (token: string, user: AuthUser) => void;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const { t } = useI18n();
  // Only the raw error returned by the server/network is stored; it is assembled into a full message in the current language when exposed.
  const [statusErrorDetail, setStatusError] = useState<string | null>(null);
  const statusError = statusErrorDetail === null
    ? null
    : t('login.status.connectError', { message: statusErrorDetail });

  const refresh = useCallback(async () => {
    setLoading(true);
    setStatusError(null);
    try {
      const status = await api<AuthSetupStatus>('/api/auth/status');
      setNeedsSetup(status.needsSetup);
      if (status.needsSetup) {
        setUser(null);
        return;
      }
      if (!getToken()) {
        setUser(null);
        return;
      }
      try {
        const me = await api<{ user: AuthUser }>('/api/auth/me');
        setUser(me.user);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        setToken(null);
        setUser(null);
      }
    } catch (error) {
      setUser(null);
      setStatusError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // When any request gets a 401 (token expired, etc.) the signed-in state is cleared, and RequireAuth redirects back to the login page automatically.
  useEffect(() => {
    const onUnauthorized = () => {
      setToken(null);
      setUser(null);
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const res = await api<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      json: { username, password },
    });
    setToken(res.token);
    setUser(res.user);
    setNeedsSetup(false);
    setStatusError(null);
  }, []);

  const setup = useCallback(async (username: string, password: string, setupToken: string) => {
    const res = await api<{ token: string; user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      json: { username, password },
      headers: { 'X-Setup-Token': setupToken },
    });
    setToken(res.token);
    setUser(res.user);
    setNeedsSetup(false);
    setStatusError(null);
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
  }, []);

  const setSignedIn = useCallback((token: string, signedInUser: AuthUser) => {
    setToken(token);
    setUser(signedInUser);
  }, []);

  const value = useMemo(
    () => ({
      user,
      loading,
      needsSetup,
      signedIn: user !== null && !needsSetup,
      isAdmin: user?.role === 'admin',
      statusError,
      login,
      setup,
      logout,
      refresh,
      setSignedIn,
    }),
    [user, loading, needsSetup, statusError, login, setup, logout, refresh, setSignedIn],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}
