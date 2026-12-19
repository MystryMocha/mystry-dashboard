import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AuthSetupStatus, AuthUser, UserRole } from '@mystry/shared';
import { api, ApiError, FORBIDDEN_EVENT, getToken, isTokenStorageEvent, setToken, UNAUTHORIZED_EVENT } from './api';
import { errorMessage } from './errors';
import { useI18n, type MessageKey } from './i18n';

export const USER_ROLE_LABEL_KEYS: Record<UserRole, MessageKey> = {
  admin: 'shell.user.role',
  member: 'shell.user.role.member',
};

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
  /** Reads the signed-in user again without the splash, so the open page stays mounted. */
  syncUser: () => Promise<void>;
  /** Swaps in a reissued token and its user. */
  setSignedIn: (token: string, user: AuthUser) => void;
};

/** Exported for tests that render a page for a given role without signing in; the panel reads it through useAuth. */
export const AuthContext = createContext<AuthState | null>(null);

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

  // Several requests refused at once share one read per token.
  const syncing = useRef<{ token: string; done: Promise<void> } | null>(null);
  const syncUser = useCallback((): Promise<void> => {
    const token = getToken();
    if (!token) {
      setUser(null);
      return Promise.resolve();
    }
    if (syncing.current?.token === token) return syncing.current.done;
    const done = (async () => {
      try {
        const me = await api<{ user: AuthUser }>('/api/auth/me');
        // A sign-out or another account's sign-in while the request was out makes this answer stale.
        if (getToken() !== token) return;
        setUser(me.user);
        // Another tab may have finished the first-run setup while this one still showed it.
        setNeedsSetup(false);
        // The server answered, so a connection error from an earlier status check no longer applies after a sign-out.
        setStatusError(null);
      } catch {
        // A 401 goes through UNAUTHORIZED_EVENT; any other failure, such as being offline, keeps the user signed in.
      } finally {
        if (syncing.current?.token === token) syncing.current = null;
      }
    })();
    syncing.current = { token, done };
    return done;
  }, []);

  // The role or the password state changed on the server, or another tab signed in or out, or this tab was in the background meanwhile.
  useEffect(() => {
    const onForbidden = () => void syncUser();
    const onStorage = (event: StorageEvent) => {
      if (isTokenStorageEvent(event)) void syncUser();
    };
    const onVisibilityChange = () => {
      if (!document.hidden) void syncUser();
    };
    window.addEventListener(FORBIDDEN_EVENT, onForbidden);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener(FORBIDDEN_EVENT, onForbidden);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [syncUser]);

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
      syncUser,
      setSignedIn,
    }),
    [user, loading, needsSetup, statusError, login, setup, logout, refresh, syncUser, setSignedIn],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}
