import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { signOut, onAuthStateChanged } from 'firebase/auth';
import { auth } from '../../firebase';

import Sidebar from './Sidebar';
import Header from './Header';
import Dashboard from '../../views/Dashboard';
import Login from '../../views/Login';
import Landing from '../../views/Landing';
import Signup from '../../views/Signup';
import ConfirmModal from '../ui/ConfirmModal';
import LoadingState from '../ui/LoadingState';
import PageLoadBoundary from './PageLoadBoundary';
import NoOrgState, { SuspendedOrgState } from '../org/NoOrgState';
import type { NavRole } from './Sidebar';
import { useOrg } from '../../hooks/useOrg';
import { refreshOrgContext } from '../../services/orgService';
import { clearOrgContext, readPendingInvite } from '../../services/orgContext';
import { captureTankFromUrl } from '../../services/tankFocus';
import { refreshPushToken } from '../../services/pushService';
import { recordAuthEvent } from '../../services/notificationsService';
import { currentUserFactors, mfaEnabled } from '../../services/mfaService';
import { mfaRequirement } from '../../utils/mfa';
import MfaSettings from '../settings/MfaSettings';

import {
  EmailVerificationRequiredError,
  endUnverifiedSession,
  isAuthFlowActive,
  loginUser,
  resolveSessionProfile,
} from '../../services/authService';
import type { UserData, UserRole } from '../../types/user';
import { normalizeRole } from '../../utils/roleHelpers';

// Only the first screen (Dashboard) and the signed-out screens load up front.
// Every other page is split into its own chunk and fetched when opened, which
// keeps the initial download small on phones.
const ChangeTempPassword = lazy(() => import('../../views/ChangeTempPassword'));
const Monitoring = lazy(() => import('../../views/Monitoring'));
const Assessment = lazy(() => import('../../views/Assessment'));
const Recommendations = lazy(() => import('../../views/Recommendations'));
const Maintenance = lazy(() => import('../../views/Maintenance'));
const Automation = lazy(() => import('../../views/Automation'));
const Alerts = lazy(() => import('../../views/Alerts'));
const DataLogs = lazy(() => import('../../views/DataLogs'));
const Aquariums = lazy(() => import('../../views/Aquariums'));
const Users = lazy(() => import('../../views/Users'));
const Settings = lazy(() => import('../../views/Settings'));
const Support = lazy(() => import('../../views/Support'));
const AddDevice = lazy(() => import('../../views/AddDevice'));
const SetupWizard = lazy(() => import('../../views/SetupWizard'));
const Team = lazy(() => import('../../views/Team'));
const Organizations = lazy(() => import('../../views/Organizations'));
const DeviceInventory = lazy(() => import('../../views/DeviceInventory'));
const AcceptInvite = lazy(() => import('../../views/AcceptInvite'));
const RulesEditor = lazy(() => import('../../views/RulesEditor'));
const Reports = lazy(() => import('../../views/Reports'));
const AuditLog = lazy(() => import('../../views/AuditLog'));
const Notifications = lazy(() => import('../../views/Notifications'));
const AdminAuditLog = lazy(() => import('../../views/AuditLog').then((module) => ({ default: module.AdminAuditLog })));

const pages: Record<string, React.ComponentType<{ onNavigate: (page: string) => void }>> = {
  dashboard: Dashboard,
  monitoring: Monitoring,
  assessment: Assessment,
  recommendations: Recommendations,
  maintenance: Maintenance,
  automation: Automation,
  alerts: Alerts,
  datalogs: DataLogs,
  aquariums: Aquariums,
  users: Users,
  settings: Settings,
  support: Support,
  'add-device': AddDevice,
  setup: SetupWizard,
  team: Team,
  organizations: Organizations,
  'device-inventory': DeviceInventory,
  invite: AcceptInvite,
  audit: AuditLog,
  'admin-audit': AdminAuditLog,
  rules: RulesEditor,
  reports: Reports,
  notifications: Notifications,
};

type AppPage = 'landing' | 'login' | 'signup' | 'app';

// /?view=login opens the sign-in form directly (used by /auth/action's
// "Back to sign in" link). The parameter is removed so a refresh behaves normally.
function consumeLoginEntryParam(): boolean {
  const url = new URL(window.location.href);
  if (url.searchParams.get('view') !== 'login') return false;
  url.searchParams.delete('view');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  return true;
}
type ThemeMode = 'dark' | 'light';

// Reads and strips ?page= (a notification push link). Unknown or forbidden pages fall back to the dashboard later.
function capturePageFromUrl(): string {
  const url = new URL(window.location.href);
  const page = url.searchParams.get('page') ?? '';
  if (!page) return '';
  url.searchParams.delete('page');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  return /^[a-z-]{1,40}$/.test(page) ? page : '';
}

const THEME_STORAGE_KEY = 'smartAquaTheme';

const getInitialTheme = (): ThemeMode => {
  if (typeof window === 'undefined') {
    return 'dark';
  }

  const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
  return savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : 'dark';
};

// Sprint 3: pages follow the access role (docs/access-model.md). The rules
// enforce the same boundaries; this only decides what is shown.
const rolePermissions: Record<NavRole, string[]> = {
  Admin: ['dashboard', 'organizations', 'device-inventory', 'users', 'rules', 'admin-audit', 'notifications', 'settings', 'support'],
  owner: ['dashboard', 'monitoring', 'assessment', 'recommendations', 'maintenance', 'automation', 'alerts', 'datalogs', 'reports', 'aquariums', 'add-device', 'setup', 'team', 'audit', 'notifications', 'settings', 'support', 'invite'],
  // 'audit' renders the Activity Logs access-denied screen for caretakers (Task 1C); it is not in their sidebar.
  caretaker: ['dashboard', 'monitoring', 'assessment', 'recommendations', 'maintenance', 'alerts', 'datalogs', 'reports', 'add-device', 'setup', 'audit', 'notifications', 'settings', 'support', 'invite'],
  none: ['dashboard', 'add-device', 'setup', 'notifications', 'settings', 'support', 'invite'],
};
// Pages that need an active (not suspended) organization's data.
const orgDataPages = new Set(['monitoring', 'assessment', 'recommendations', 'maintenance', 'automation', 'alerts', 'datalogs', 'reports', 'aquariums', 'team', 'setup', 'audit']);

function navRoleFor(platformRole: UserRole | undefined, orgRole: 'owner' | 'caretaker' | null): NavRole {
  if (platformRole === 'Admin') return 'Admin';
  return orgRole ?? 'none';
}

export default function Layout() {
  const [currentPage, setCurrentPage] = useState(() => {
    if (typeof window === 'undefined') {
      return 'dashboard';
    }

    // A push click opens /?page=<page>[&tank=<id>] or /?tank=<id> (that tank's dashboard).
    const linkedPage = capturePageFromUrl();
    if (captureTankFromUrl() && !linkedPage) {
      localStorage.setItem('currentPage', 'dashboard');
      return 'dashboard';
    }
    if (linkedPage) {
      localStorage.setItem('currentPage', linkedPage);
      return linkedPage;
    }
    return localStorage.getItem('currentPage') || 'dashboard';
  });
  const [appPage, setAppPage] = useState<AppPage>('landing');
  const [user, setUser] = useState<UserData | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [loginNotice, setLoginNotice] = useState('');
  const [verificationRequired, setVerificationRequired] = useState(false);
  const [orgReadyFor, setOrgReadyFor] = useState<string | null>(null);
  // Bumped after an enrollment so the platform-admin MFA gate re-checks.
  const [, setMfaVersion] = useState(0);
  const org = useOrg();
  const navRole = navRoleFor(user?.role, org.role);

  // Memberships load before any page renders, so every query is org-scoped.
  useEffect(() => {
    const uid = user?.id;
    if (user?.mustChangePassword) return;
    if (!user || !uid) {
      // Initial auth hydration is not logout: preserve the saved organization.
      if (!loadingAuth) clearOrgContext();
      return;
    }
    if (user.role === 'Admin') {
      // Platform admins have no org membership (orgReady below).
      clearOrgContext();
      return;
    }
    let cancelled = false;
    // Alerts already turned on in this browser: keep the token fresh (no prompt).
    void refreshPushToken().catch((error) => console.warn('Push token refresh failed.', error));
    refreshOrgContext(uid)
      .catch((error) => {
        console.error('Failed to load organizations:', error);
        clearOrgContext();
      })
      .finally(() => {
        if (!cancelled) {
          setOrgReadyFor(uid);
          if (readPendingInvite()) setCurrentPage('invite');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [user, loadingAuth]);

  useEffect(() => {
    // Do not overwrite the saved page with the initial unauthenticated render.
    if (user && !loadingAuth) localStorage.setItem('currentPage', currentPage);
  }, [currentPage, user, loadingAuth]);

  useEffect(() => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    let latestRun = 0;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      latestRun += 1;
      const run = latestRun;
      const isOutdated = () => run !== latestRun || isAuthFlowActive();

      try {
        // Signup, login, and resend finish on their own page; acting on their
        // temporary sign-ins here would unmount that page and hide its messages.
        if (isOutdated()) {
          return;
        }

        if (!firebaseUser) {
          setUser(null);
          setAppPage(consumeLoginEntryParam() ? 'login' : 'landing');
          setCurrentPage('dashboard');
          setLoadingAuth(false);
          return;
        }

        const userProfile = await resolveSessionProfile(firebaseUser);

        if (isOutdated()) {
          return;
        }

        const normalizedRole = normalizeRole(userProfile.role);

        setUser({
          id: userProfile.id,
          name: userProfile.name,
          email: userProfile.email,
          role: normalizedRole,
          createdAt: userProfile.createdAt,
          status: userProfile.status,
          mustChangePassword: userProfile.mustChangePassword,
        });

        setAppPage('app');

        setCurrentPage(localStorage.getItem('currentPage') || 'dashboard');
      } catch (error) {
        if (error instanceof EmailVerificationRequiredError) {
          console.warn('Email verification is required before accessing SmartAqua Pro.');
        } else {
          console.error('Failed to load user session:', error);
        }

        if (isOutdated()) {
          return;
        }

        if (error instanceof EmailVerificationRequiredError) {
          await endUnverifiedSession();
          setVerificationRequired(true);
        }

        setUser(null);
        setAppPage('login');
      } finally {
        setLoadingAuth(false);
      }
    });

    return () => unsubscribe();
  }, []);

  const handleLogout = async () => {
    try {
      // Task 1C: logged while the session can still call the function.
      await recordAuthEvent({ type: 'logout' });
      await signOut(auth);
      clearOrgContext();
      setOrgReadyFor(null);
      localStorage.removeItem('currentPage');
      setUser(null);
      setAppPage('landing');
      setCurrentPage('dashboard');
      setSidebarOpen(false);
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  const handleConfirmLogout = () => {
    setLogoutConfirmOpen(false);
    void handleLogout();
  };

  const handleThemeToggle = () => {
    setTheme((currentTheme) => (currentTheme === 'dark' ? 'light' : 'dark'));
  };

  const orgReady = Boolean(user?.id) && (user?.role === 'Admin' || orgReadyFor === user?.id);
  const allowedPages = useMemo(() => {
    if (!user || !orgReady) return [];
    return rolePermissions[navRole];
  }, [user, orgReady, navRole]);

  const handleNavigate = (page: string) => {
    if (!allowedPages.includes(page)) {
      setCurrentPage('dashboard');
      localStorage.setItem('currentPage', 'dashboard');
      setSidebarOpen(false);
      return;
    }

    setCurrentPage(page);
    localStorage.setItem('currentPage', page);
    setSidebarOpen(false);
  };

  useEffect(() => {
    if (user && orgReady && !allowedPages.includes(currentPage)) {
      const redirectTimer = window.setTimeout(() => {
        setCurrentPage('dashboard');
        localStorage.setItem('currentPage', 'dashboard');
      }, 0);

      return () => window.clearTimeout(redirectTimer);
    }
  }, [user, orgReady, currentPage, allowedPages]);

  // Task 1B: nothing else (no sidebar or header) until the temporary password is replaced.
  if (!loadingAuth && user?.mustChangePassword) {
    return (
      <div className="smart-aqua-app" data-theme={theme}>
        <Suspense fallback={<LoadingState label="Loading page..." />}>
          <ChangeTempPassword
            onSignOut={() => void handleLogout()}
            onChanged={async (password) => {
              try {
                const profile = await loginUser(user.email, password);
                void recordAuthEvent({ type: 'login' });
                setCurrentPage('dashboard');
                setUser({ ...profile, role: normalizeRole(profile.role) });
                setAppPage('app');
              } catch {
                // Changed, but signing in again needs a step (for example a code): use the form.
                await signOut(auth);
                setLoginNotice('Password changed. Sign in with your new password.');
                setUser(null);
                setAppPage('login');
              }
            }}
          />
        </Suspense>
      </div>
    );
  }

  if (loadingAuth || (user && appPage === 'app' && !orgReady)) {
    return (
      <div
        className="smart-aqua-app flex min-h-screen items-center justify-center bg-slate-950 text-lg text-slate-200"
        data-theme={theme}
      >
        Loading...
      </div>
    );
  }

  if (appPage === 'landing') {
    return <Landing onGetStarted={() => setAppPage('login')} />;
  }

  if (appPage === 'signup') {
    return (
      <Signup
        onSignup={(message) => {
          setLoginNotice(message);
          setAppPage('login');
        }}
        onGoToLogin={() => setAppPage('login')}
      />
    );
  }

  if (appPage === 'login' || !user) {
    return (
      <Login
        infoMessage={loginNotice}
        verificationRequired={verificationRequired}
        onLogin={(userData) => {
          if (!userData.mustChangePassword) void recordAuthEvent({ type: 'login' });
          setLoginNotice('');
          setVerificationRequired(false);
          setUser({
            ...userData,
            role: normalizeRole(userData.role),
          });
          setAppPage('app');
        }}
        onGoToSignup={() => {
          setLoginNotice('');
          setVerificationRequired(false);
          setAppPage('signup');
        }}
        onGoBack={() => {
          setLoginNotice('');
          setVerificationRequired(false);
          setAppPage('landing');
        }}
      />
    );
  }

  const PageComponent =
    allowedPages.includes(currentPage) && pages[currentPage]
      ? pages[currentPage]
      : Dashboard;
  const suspended = org.active?.org.status === 'suspended' && navRole !== 'Admin';
  const pageId = allowedPages.includes(currentPage) ? currentPage : 'dashboard';
  // Sprint 5: platform admins must enroll a TOTP factor before using the app
  // once MFA is switched on (the callables enforce it too: REQUIRE_PLATFORM_ADMIN_MFA).
  const adminMfaMissing = navRole === 'Admin'
    && mfaRequirement({ enabled: mfaEnabled, platformRole: user?.role, factors: currentUserFactors() }) === 'required_missing';
  const pageContent = adminMfaMissing ? (
    <div className="space-y-4">
      <div role="alert" className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
        Platform administrators must turn on two-step verification before using SmartAqua Pro.
      </div>
      <MfaSettings required onEnrolled={() => setMfaVersion((value) => value + 1)} />
    </div>
  ) :
    suspended && (orgDataPages.has(pageId) || pageId === 'dashboard') ? (
      <SuspendedOrgState orgName={org.active?.org.name ?? 'This organization'} />
    ) : navRole === 'none' && pageId === 'dashboard' ? (
      <NoOrgState onNavigate={handleNavigate} />
    ) : (
      <PageLoadBoundary key={pageId}>
        <Suspense fallback={<LoadingState label="Loading page..." />}>
          <PageComponent
            key={pageId === 'invite' ? `${user.id}:invite` : `${user.id}:${org.active?.orgId ?? ''}:${navRole}`}
            onNavigate={handleNavigate}
          />
        </Suspense>
      </PageLoadBoundary>
    );

  return (
    <div className="smart-aqua-app min-h-screen bg-slate-950 text-slate-100" data-theme={theme}>
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <Sidebar
        currentPage={currentPage}
        onNavigate={handleNavigate}
        navRole={navRole}
        onLogout={() => setLogoutConfirmOpen(true)}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((collapsed) => !collapsed)}
      />

      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <div className={`transition-[margin] duration-300 ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-64'}`}>
        <Header
          currentPage={currentPage}
          user={user}
          onLogout={() => setLogoutConfirmOpen(true)}
          onMenuClick={() => setSidebarOpen(true)}
          theme={theme}
          onThemeToggle={handleThemeToggle}
          onNavigate={handleNavigate}
        />
        <main id="main-content" tabIndex={-1} className="p-4 focus:outline-none md:p-6">
          {pageContent}
        </main>
      </div>

      {logoutConfirmOpen && (
        <ConfirmModal
          title="Log out of SmartAqua Pro?"
          confirmLabel="Log out"
          danger
          onConfirm={handleConfirmLogout}
          onCancel={() => setLogoutConfirmOpen(false)}
        />
      )}
    </div>
  );
}
