import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, matchRoutes, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { FolderDown, Globe, House, LayoutGrid, LogOut, Menu, MonitorSmartphone, PanelLeftClose, PanelLeftOpen, Rocket, Settings, Terminal, X } from 'lucide-react';
import { useAuth, USER_ROLE_LABEL_KEYS } from './auth';
import { useI18n, type MessageKey } from './i18n';
import { BrandMark } from './components/BrandMark';
import { LanguageToggle } from './components/LanguageToggle';
import { PageHeader } from './components/PageHeader';
import { TaskCenter } from './components/TaskCenter';
import { ThemeToggle } from './components/ThemeToggle';
import { ToastViewport } from './components/ToastViewport';
import { useDocumentTitle } from './hooks/useDocumentTitle';
import { ToolbarTitleContext } from './hooks/useToolbarTitle';
import { useRouteFocus } from './hooks/useRouteFocus';
import { LoginPage } from './pages/LoginPage';
import { lazyPage } from './lazyPage';

// The dialog, together with the QR code library, is loaded only when opened and stays out of the initial bundle.
const RemoteAccessDialog = lazy(() =>
  import('./components/RemoteAccessDialog').then(({ RemoteAccessDialog }) => ({ default: RemoteAccessDialog })),
);
// Loaded only when shown, so it stays out of the initial bundle too.
const ChangePasswordDialog = lazy(() =>
  import('./components/ChangePasswordDialog').then(({ ChangePasswordDialog }) => ({ default: ChangePasswordDialog })),
);

/** Where signing in lands, and where old bookmarks and unknown paths lead. */
const HOME_PATH = '/';

type PageRoute = {
  path: string;
  page: ReturnType<typeof lazyPage>;
  /** Members get no entry to it, and a notice in its place when they open the address. The server still decides what the page may load. */
  adminOnly?: boolean;
};

/** The signed-in pages; the routes and the preloading come from this list, and the navigation reads adminOnly from it. */
const PAGE_ROUTES: PageRoute[] = [
  { path: HOME_PATH, page: lazyPage(() => import('./pages/HomePage').then((m) => m.HomePage)) },
  { path: '/instances', page: lazyPage(() => import('./pages/DashboardPage').then((m) => m.DashboardPage)) },
  { path: '/instances/:id/*', page: lazyPage(() => import('./pages/InstancePage').then((m) => m.InstancePage)) },
  { path: '/deploy', page: lazyPage(() => import('./pages/DeployPage').then((m) => m.DeployPage)), adminOnly: true },
  { path: '/import', page: lazyPage(() => import('./pages/ImportPage').then((m) => m.ImportPage)), adminOnly: true },
  { path: '/multiplayer', page: lazyPage(() => import('./pages/MultiplayerPage').then((m) => m.MultiplayerPage)) },
  { path: '/settings', page: lazyPage(() => import('./pages/SettingsPage').then((m) => m.SettingsPage)) },
];
const HOME_PAGE = PAGE_ROUTES.find((route) => route.path === HOME_PATH)!.page;
const ADMIN_ONLY_PATHS = new Set(PAGE_ROUTES.filter((route) => route.adminOnly).map((route) => route.path));

/** How long the splash waits in all for the first page's code; after that a stalled download shows the shell and its placeholder. */
const FIRST_PAGE_HOLD_MS = 2000;

/** How long a background download holds up the next one; one that stalls carries on alongside the rest. */
const PRELOAD_STEP_MS = 5000;

/**
 * The page being opened loads alongside the sign-in check, and a signed-in user's splash stays up until its code is
 * there, so the first screen does not show a placeholder. Once a signed-in user's first screen is up the other pages
 * load in the background, one at a time, so opening them later does not wait either. Returns whether the splash should
 * still wait for the first page's code.
 */
function usePreloadPages(signInChecked: boolean, signedIn: boolean): boolean {
  const { pathname } = useLocation();
  // Signing in always lands on the home page, so that is the page a signed-out visitor will see first.
  const open =
    signInChecked && !signedIn ? HOME_PAGE : (matchRoutes(PAGE_ROUTES, pathname)?.[0]?.route.page ?? HOME_PAGE);
  const [first, setFirst] = useState(open);
  // The page whose code has arrived or failed, which ends the wait if it is still the first page.
  const [waited, setWaited] = useState<typeof HOME_PAGE | null>(null);
  const [timeUp, setTimeUp] = useState(false);
  const firstPending = !timeUp && waited !== first;
  const firstScreenUp = signedIn && !firstPending;
  // Until the first screen is up, the page to wait for is the one open now, so going back while the splash waits loads
  // that page instead.
  if (!firstScreenUp && first !== open) setFirst(open);

  useEffect(() => {
    const timer = window.setTimeout(() => setTimeUp(true), FIRST_PAGE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    let live = true;
    const release = () => {
      if (live) setWaited(first);
    };
    // A failed download also ends the wait; the page then tries the download again when it renders.
    first.preload().catch(() => {}).finally(release);
    return () => {
      live = false;
    };
  }, [first]);

  useEffect(() => {
    if (!firstScreenUp) return;
    let cancelled = false;
    const preloadAll = async () => {
      // The first page's own code first, even when the splash stopped waiting for it, and then the others one at a time,
      // so the downloads leave room for what the open page needs.
      // Some browsers keep a failed module download until the panel reloads, so one failure stops the rest, even one
      // that comes after the next download has started: during an outage, the pages left alone still open once the
      // connection is back.
      let failed = false;
      for (const page of new Set([first, ...PAGE_ROUTES.map((route) => route.page)])) {
        if (cancelled || failed) return;
        await Promise.race([
          page.preload().catch(() => {
            failed = true;
          }),
          new Promise((resolve) => window.setTimeout(resolve, PRELOAD_STEP_MS)),
        ]);
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(() => void preloadAll(), { timeout: 500 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(id);
      };
    }
    const timer = window.setTimeout(() => void preloadAll(), 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [firstScreenUp, first]);

  return firstPending;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

/** Once the content area scrolls past this distance, the toolbar shows the page title and the frosted-glass background. */
const SCROLLED_THRESHOLD = 12;

const SIDEBAR_COLLAPSED_KEY = 'mystry_sidebar_collapsed';

// Read synchronously in useState so a saved collapsed rail renders collapsed immediately without a shrink flash on reload.
function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function pageTitleKeyFor(pathname: string): MessageKey {
  pathname = trimTrailingSlash(pathname);
  if (pathname === '/') return 'nav.home';
  if (pathname === '/instances') return 'nav.instances';
  if (pathname.startsWith('/instances/')) return 'shell.pageTitle.workspace';
  if (pathname.startsWith('/deploy')) return 'nav.deploy';
  if (pathname.startsWith('/import')) return 'nav.import';
  if (pathname.startsWith('/multiplayer')) return 'nav.multiplayer';
  if (pathname.startsWith('/settings')) return 'nav.settings';
  return 'shell.pageTitle.fallback';
}

function trimTrailingSlash(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

/** Page name in the browser tab title; the instance page includes the instance name and is set by InstancePage itself, so undefined is returned here. */
function documentTitleKeyFor(pathname: string, needsSetup: boolean): MessageKey | null | undefined {
  pathname = trimTrailingSlash(pathname);
  if (pathname === '/login') return needsSetup ? 'login.setup.title' : 'login.signin.title';
  if (pathname === '/') return 'nav.home';
  if (pathname === '/instances') return 'nav.instances';
  if (/^\/instances\/[^/]+/.test(pathname)) return undefined;
  if (pathname === '/deploy') return 'nav.deploy';
  if (pathname === '/import') return 'nav.import';
  if (pathname === '/multiplayer') return 'nav.multiplayer';
  if (pathname === '/settings') return 'nav.settings';
  return null;
}

/** Key used to decide "whether the page changed": switching tabs within the same instance is not a page change. */
function pageKeyFor(pathname: string): string {
  return /^\/instances\/[^/]+/.exec(pathname)?.[0] ?? trimTrailingSlash(pathname);
}

function DocumentTitle({ page }: { page: string | null }) {
  useDocumentTitle(page);
  return null;
}

/** Route-level accessibility: sets the browser tab title per route, and moves focus to the new page's main heading after a page change. */
function RouteAnnouncer() {
  const { t } = useI18n();
  const { needsSetup } = useAuth();
  const { pathname } = useLocation();
  useRouteFocus(pageKeyFor(pathname));
  const titleKey = documentTitleKeyFor(pathname, needsSetup);
  if (titleKey === undefined) return null;
  return <DocumentTitle page={titleKey ? t(titleKey) : null} />;
}

const navClass = ({ isActive }: { isActive: boolean }) => `nav-item${isActive ? ' active' : ''}`;
const tabClass = ({ isActive }: { isActive: boolean }) => `tab-bar-item${isActive ? ' active' : ''}`;

function PageLoading() {
  const { t } = useI18n();
  return (
    <div className="page-loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      {t('shell.loading.page')}
    </div>
  );
}

function Splash() {
  const { t } = useI18n();
  return (
    <div className="splash" role="status" aria-live="polite">
      <BrandMark size="lg" />
      <span className="spinner" aria-hidden="true" />
      <span className="visually-hidden">{t('common.loading')}</span>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { user, isAdmin, logout } = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [remoteAccessOpen, setRemoteAccessOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  /** Toolbar title supplied by the page (such as the instance name); the fixed text for the route is used when there is none. */
  const [toolbarTitle, setToolbarTitle] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const firstNavRef = useRef<HTMLAnchorElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const topbarToolsRef = useRef<HTMLDivElement>(null);
  const tabBarRef = useRef<HTMLElement>(null);
  const onInstancePage = /^\/instances\/[^/]+/.test(location.pathname);
  const hasEntry = (path: string) => isAdmin || !ADMIN_ONLY_PATHS.has(path);

  const closeSidebar = useCallback((restoreFocus = true) => {
    mainRef.current?.removeAttribute('inert');
    topbarToolsRef.current?.removeAttribute('inert');
    tabBarRef.current?.removeAttribute('inert');
    setSidebarOpen(false);
    if (restoreFocus) toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    // On a page change focus is handed to useRouteFocus to move to the new page heading, so it is no longer pulled back to the menu button here.
    closeSidebar(false);
    // Return to the top when switching pages, so the new page does not stay at the previous page's scroll position.
    if (mainRef.current) mainRef.current.scrollTop = 0;
    setScrolled(false);
  }, [location.pathname, closeSidebar]);

  useEffect(() => {
    if (!sidebarOpen) return;
    firstNavRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        closeSidebar();
        return;
      }
      if (event.key !== 'Tab' || !sidebarRef.current) return;
      const focusables = [...sidebarRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => !el.hasAttribute('disabled') && el.tabIndex !== -1,
      );
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen, closeSidebar]);

  useEffect(() => {
    // Only the main content, the right side of the top bar and the bottom tab bar are made inert, so the menu/close button is not blocked by the whole bar.
    mainRef.current?.toggleAttribute('inert', sidebarOpen);
    topbarToolsRef.current?.toggleAttribute('inert', sidebarOpen);
    tabBarRef.current?.toggleAttribute('inert', sidebarOpen);
  }, [sidebarOpen]);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1025px)');
    const onResize = () => { if (desktop.matches) closeSidebar(); };
    desktop.addEventListener('change', onResize);
    return () => desktop.removeEventListener('change', onResize);
  }, [closeSidebar]);

  function onContentScroll(event: React.UIEvent<HTMLElement>) {
    const next = event.currentTarget.scrollTop > SCROLLED_THRESHOLD;
    setScrolled((current) => (current === next ? current : next));
  }

  function toggleSidebarCollapsed() {
    setSidebarCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage failures in restricted or private browsing contexts.
      }
      return next;
    });
  }

  const initial = user?.username ? user.username.slice(0, 1).toUpperCase() : 'A';

  return (
    <div className={`app-shell${sidebarOpen ? ' sidebar-open' : ''}${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}>
      <aside
        id="app-sidebar"
        ref={sidebarRef}
        className={`sidebar${sidebarOpen ? ' sidebar-open' : ''}`}
        aria-label={t('shell.nav.label')}
      >
        <div className="sidebar-brand">
          <BrandMark />
          <div className="brand-info">
            <div className="brand-title">Mystry Dashboard</div>
            <div className="brand-subtitle">v{__APP_VERSION__}</div>
          </div>
        </div>

        <nav className="nav-section" onClick={() => closeSidebar()}>
          <NavLink ref={firstNavRef} to="/" end className={navClass} data-label={t('nav.home')}>
            <House size={17} aria-hidden="true" />
            <span>{t('nav.home')}</span>
          </NavLink>
          <NavLink to="/instances" end className={navClass} data-label={t('nav.instances')}>
            <LayoutGrid size={17} aria-hidden="true" />
            <span>{t('nav.instances')}</span>
          </NavLink>
          {onInstancePage && (
            <NavLink to={location.pathname} className="nav-item active" data-label={t('nav.workspace')}>
              <Terminal size={17} aria-hidden="true" />
              <span>{t('nav.workspace')}</span>
            </NavLink>
          )}

          {hasEntry('/deploy') && (
            <NavLink to="/deploy" className={navClass} data-label={t('nav.deploy')}>
              <Rocket size={17} aria-hidden="true" />
              <span>{t('nav.deploy')}</span>
            </NavLink>
          )}
          {hasEntry('/import') && (
            <NavLink to="/import" className={navClass} data-label={t('nav.import')}>
              <FolderDown size={17} aria-hidden="true" />
              <span>{t('nav.import')}</span>
            </NavLink>
          )}
          <NavLink to="/multiplayer" className={navClass} data-label={t('nav.multiplayer')}>
            <Globe size={17} aria-hidden="true" />
            <span>{t('nav.multiplayer')}</span>
          </NavLink>
        </nav>

        <div className="sidebar-footer">
          <div className="user-profile">
            <div className="user-avatar" aria-hidden="true">{initial}</div>
            <div className="user-meta">
              <span className="user-name">{user?.username ?? 'admin'}</span>
              <span className="user-role">{t(USER_ROLE_LABEL_KEYS[user?.role ?? 'member'])}</span>
            </div>
          </div>
          {/* Panel settings (language, appearance, session duration, download source, change password) are all on this page; the button stays selected while on the settings page. */}
          <NavLink
            to="/settings"
            className={({ isActive }) => `btn btn-icon btn-plain sidebar-settings${isActive ? ' active' : ''}`}
            title={t('nav.settings')}
            aria-label={t('nav.settings')}
          >
            <Settings size={16} aria-hidden="true" />
          </NavLink>
          <button className="btn btn-icon btn-plain" type="button" title={t('shell.user.signOut')} aria-label={t('shell.user.signOut')} onClick={logout}>
            <LogOut size={16} aria-hidden="true" />
          </button>
        </div>
      </aside>
      {isAdmin && remoteAccessOpen && (
        <Suspense fallback={null}>
          <RemoteAccessDialog onClose={() => setRemoteAccessOpen(false)} />
        </Suspense>
      )}

      <ToolbarTitleContext.Provider value={setToolbarTitle}>
      <div className="viewport">
        <header className={`topbar${scrolled ? ' is-scrolled' : ''}`}>
          <div className="topbar-left">
            <button
              ref={toggleRef}
              type="button"
              className="sidebar-toggle toolbar-button"
              aria-label={sidebarOpen ? t('shell.nav.close') : t('shell.nav.open')}
              aria-expanded={sidebarOpen}
              aria-controls="app-sidebar"
              onClick={() => {
                if (sidebarOpen) closeSidebar();
                else setSidebarOpen(true);
              }}
            >
              {sidebarOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="sidebar-collapse toolbar-button"
              aria-label={sidebarCollapsed ? t('shell.nav.expand') : t('shell.nav.collapse')}
              title={sidebarCollapsed ? t('shell.nav.expand') : t('shell.nav.collapse')}
              aria-controls="app-sidebar"
              onClick={toggleSidebarCollapsed}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={17} aria-hidden="true" /> : <PanelLeftClose size={17} aria-hidden="true" />}
            </button>
            <h2 className="toolbar-title">{toolbarTitle ?? t(pageTitleKeyFor(location.pathname))}</h2>
          </div>
          <div className="topbar-right" ref={topbarToolsRef}>
            <div className="toolbar-group">
              {/* Below 768px the top bar does not show this button (the title would be squeezed out); the entry is on the home page. */}
              {isAdmin && (
                <button
                  type="button"
                  className="toolbar-button toolbar-button-labeled toolbar-remote-access"
                  aria-label={t('remoteAccess.entry')}
                  title={t('remoteAccess.entry')}
                  onClick={() => setRemoteAccessOpen(true)}
                >
                  <MonitorSmartphone size={16} aria-hidden="true" />
                  <span className="toolbar-label">{t('remoteAccess.entry.short')}</span>
                </button>
              )}
              <TaskCenter />
              <LanguageToggle placement="topbar" />
              <ThemeToggle placement="topbar" />
            </div>
          </div>
        </header>

        {sidebarOpen && (
          <div className="sidebar-backdrop" onClick={() => closeSidebar()} aria-hidden="true" tabIndex={-1} />
        )}

        <main className="content-container" ref={mainRef} onScroll={onContentScroll}>
          <div className="content-inner">{children}</div>
        </main>

        <nav className="tab-bar" ref={tabBarRef} aria-label={t('shell.tabBar.label')}>
          <NavLink to="/" end className={tabClass}>
            <House size={21} aria-hidden="true" />
            <span>{t('shell.tabBar.home')}</span>
          </NavLink>
          <NavLink to="/instances" className={() => tabClass({ isActive: trimTrailingSlash(location.pathname) === '/instances' || onInstancePage })}>
            <LayoutGrid size={21} aria-hidden="true" />
            <span>{t('shell.tabBar.instances')}</span>
          </NavLink>
          {hasEntry('/deploy') && (
            <NavLink to="/deploy" className={tabClass}>
              <Rocket size={21} aria-hidden="true" />
              <span>{t('shell.tabBar.deploy')}</span>
            </NavLink>
          )}
          {hasEntry('/import') && (
            <NavLink to="/import" className={tabClass}>
              <FolderDown size={21} aria-hidden="true" />
              <span>{t('shell.tabBar.import')}</span>
            </NavLink>
          )}
          <NavLink to="/multiplayer" className={tabClass}>
            <Globe size={21} aria-hidden="true" />
            <span>{t('shell.tabBar.multiplayer')}</span>
          </NavLink>
        </nav>
      </div>
      </ToolbarTitleContext.Provider>
      <ToastViewport />
    </div>
  );
}

function RequireAuth({ holdSplash, children }: { holdSplash: boolean; children: React.ReactNode }) {
  const { loading, signedIn, user, logout } = useAuth();
  if (loading) return <Splash />;
  if (!signedIn) return <Navigate to="/login" replace />;
  // Every other API answers 403 until the password is changed, so only the password form is shown.
  if (user?.mustChangePassword) {
    return (
      <Suspense fallback={<Splash />}>
        <ChangePasswordDialog required onClose={logout} />
      </Suspense>
    );
  }
  // Returned from the same place as the splash above, so the splash stays on screen instead of starting over.
  if (holdSplash) return <Splash />;
  // Keyed by account: when another tab signs in as someone else, the open page and the task center start over.
  return (
    <Shell key={user?.id}>
      <Suspense fallback={<PageLoading />}>{children}</Suspense>
    </Shell>
  );
}

/** Stands in for an administrator page opened by a member, so the page itself never mounts and asks for nothing. */
function AdminOnly({ children }: { children: React.ReactNode }) {
  const { isAdmin } = useAuth();
  const { t } = useI18n();
  const { pathname } = useLocation();
  if (isAdmin) return children;
  return (
    <div className="page">
      <PageHeader title={t(pageTitleKeyFor(pathname))} />
      <div className="empty-state card">
        <h3>{t('access.adminOnly.title')}</h3>
        <p>{t('access.adminOnly.body')}</p>
        <div className="empty-actions">
          <Link to={HOME_PATH} className="btn">{t('access.adminOnly.back')}</Link>
        </div>
      </div>
    </div>
  );
}

export function App() {
  const { loading, signedIn } = useAuth();
  const firstPagePending = usePreloadPages(!loading, signedIn);
  // App renders again on every navigation, since usePreloadPages reads the location. Handing Routes the same elements
  // lets React skip the open page, so it does not render again from the top.
  const pageRoutes = useMemo(
    () =>
      PAGE_ROUTES.map(({ path, page: { Page }, adminOnly }) => (
        <Route
          key={path}
          path={path}
          element={
            <RequireAuth holdSplash={firstPagePending}>
              {adminOnly ? <AdminOnly><Page /></AdminOnly> : <Page />}
            </RequireAuth>
          }
        />
      )),
    [firstPagePending],
  );

  return (
    <>
      <RouteAnnouncer />
      <Routes>
        <Route
          path="/login"
          element={
            loading ? (
              <Splash />
            ) : signedIn ? (
              <Navigate to={HOME_PATH} replace />
            ) : (
              <LoginPage />
            )
          }
        />
        {pageRoutes}
        {/* The local environment page became part of the home page; old bookmarks land there. */}
        <Route path="/nodes" element={<Navigate to={HOME_PATH} replace />} />
        <Route path="*" element={<Navigate to={HOME_PATH} replace />} />
      </Routes>
    </>
  );
}
