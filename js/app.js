/**
 * Главная точка входа клиентского приложения NGS Dashboard (App Shell).
 * Управляет экраном входа, 4 ролями, тихой фоновой синхронизацией (45с + visibilitychange),
 * единым getBootstrapData и SWR-кэшированием в localStorage.
 */

import { getInitialData, setUnauthorizedHandler } from './api.js';
import {
  loginWithPin,
  getSessionToken,
  getStoredUser,
  saveSession,
  logout,
  startInactivityWatcher,
  clearSession,
  initPinVisibilityToggle
} from './modules/auth.js';
import {
  initDashboardModule,
  renderDashboard,
  getCachedEvents,
  saveCachedEvents,
  getCachedHolidays,
  saveCachedHolidays,
  applyExternalFilters,
  getActiveDepartmentFilter
} from './modules/dashboard.js';
import {
  initAdminModule,
  renderAdminPanels,
  setDirectorySubTab,
  getCachedUsers,
  saveCachedUsers,
  getCachedClasses,
  saveCachedClasses
} from './modules/admin.js';
import {
  escapeHtml,
  getRoleLabel,
  getRoleBadgeMeta,
  splitFullName,
  isEventDone,
  isEventOverdue,
  ensureDefaultClasses,
  initCustomDropdowns,
  syncCustomDropdown,
  setCustomDatepickerHolidaysProvider,
  initCustomDatepickers,
  initSearchClearButtons,
  renderIcons,
  showToast
} from './modules/utils.js';

const PWA_DISMISS_KEY = 'ngs_pwa_banner_dismissed';
const ROUTE_STORAGE_KEY = 'ngs_active_route';
const THEME_STORAGE_KEY = 'ngs_theme';
const AUTO_SYNC_INTERVAL_MS = 45000;
const VISIBILITY_MIN_GAP_MS = 5000;

const appState = {
  user: null,
  activeRole: 'teacher',
  activeNav: 'overview',
  directorySubTab: 'users',
  events: [],
  users: [],
  classes: [],
  holidays: [],
  hasRenderedData: false,
  lastSyncAt: 0,
  syncInFlight: false
};

let deferredInstallPrompt = null;
let autoSyncTimer = null;

function parseRouteHash(rawHash) {
  const clean = String(rawHash || '').replace(/^#/, '').trim().toLowerCase();
  switch (clean) {
    case 'calendar':
    case 'overview':
      return { nav: 'overview', subTab: null, hash: 'calendar' };
    case 'plans':
    case 'table':
      return { nav: 'table', subTab: null, hash: 'plans' };
    case 'reports':
      return { nav: 'reports', subTab: null, hash: 'reports' };
    case 'admin-staff':
    case 'admin-users':
    case 'adminusers':
      return { nav: 'adminUsers', subTab: 'users', hash: 'admin-staff' };
    case 'admin-classes':
      return { nav: 'adminUsers', subTab: 'classes', hash: 'admin-classes' };
    default:
      return null;
  }
}

function getCurrentRouteHash() {
  if (appState.activeNav === 'table') return 'plans';
  if (appState.activeNav === 'reports') return 'reports';
  if (appState.activeNav === 'adminUsers') {
    return appState.directorySubTab === 'classes' ? 'admin-classes' : 'admin-staff';
  }
  return 'calendar';
}

function syncRouteToBrowser(useReplace = false) {
  if (!appState.user) return;
  const hash = getCurrentRouteHash();
  try {
    sessionStorage.setItem(ROUTE_STORAGE_KEY, hash);
  } catch {
    // ignore
  }
  const targetHash = `#${hash}`;
  if (window.location.hash !== targetHash) {
    if (useReplace && window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', targetHash);
    } else {
      window.location.hash = targetHash;
    }
  }
}

function clearSavedRoute() {
  try {
    sessionStorage.removeItem(ROUTE_STORAGE_KEY);
  } catch {
    // ignore
  }
  if (window.location.hash) {
    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } else {
      window.location.hash = '';
    }
  }
}

function restoreSavedRoute() {
  const fromHash = parseRouteHash(window.location.hash);
  let fromStorage = null;
  try {
    fromStorage = parseRouteHash(sessionStorage.getItem(ROUTE_STORAGE_KEY));
  } catch {
    fromStorage = null;
  }

  const parsed = fromHash || fromStorage || { nav: 'overview', subTab: 'users', hash: 'calendar' };
  const isAdmin = appState.activeRole === 'admin';

  if (parsed.nav === 'adminUsers' && !isAdmin) {
    appState.activeNav = 'overview';
  } else {
    appState.activeNav = parsed.nav;
  }

  if (parsed.subTab) {
    appState.directorySubTab = parsed.subTab;
    setDirectorySubTab(parsed.subTab);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initThemeSwitcher();
  initPwaPrompt();
  initPinVisibilityToggle();
  bindGlobalEvents();
  initDashboardModule(() => refreshWorkspaceData(false, true));
  initAdminModule(
    () => refreshWorkspaceData(false, true),
    (subTab) => {
      appState.directorySubTab = subTab === 'classes' ? 'classes' : 'users';
      if (appState.activeNav === 'adminUsers') {
        syncRouteToBrowser(false);
      }
    }
  );

  setUnauthorizedHandler((msg) => {
    stopAutoSync();
    clearSession();
    showLoginScreen(msg);
  });

  bootstrapAuth();
  setCustomDatepickerHolidaysProvider(() => appState.holidays);
  initCustomDropdowns(document);
  initCustomDatepickers(document);
  initSearchClearButtons(document);
});

async function bootstrapAuth() {
  const token = getSessionToken();
  const storedUser = getStoredUser();

  if (!token || !storedUser) {
    showLoginScreen();
    renderIcons();
    return;
  }

  await enterApplication(storedUser, true);
  renderIcons();
}

function smoothCloseModal(modal) {
  if (!modal || modal.classList.contains('hidden') || modal.classList.contains('is-closing-smooth')) return;
  modal.classList.add('is-closing-smooth');
  setTimeout(() => {
    modal.classList.add('hidden');
    modal.classList.remove('is-closing-smooth');
  }, 320);
}

function initModalScrollAutoClose() {
  const handleExternalScroll = (e) => {
    const openModals = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden):not(.is-closing-smooth)'));
    if (openModals.length === 0) return;

    const targetEl = e.target instanceof Element ? e.target : null;
    if (targetEl && targetEl.closest('.modal-dialog, .custom-select-menu, .custom-combobox-menu, .custom-dp-popover, #pinPopover')) {
      return;
    }

    openModals.forEach((modal) => {
      smoothCloseModal(modal);
    });
  };

  window.addEventListener('wheel', handleExternalScroll, { passive: true, capture: true });
  window.addEventListener('touchmove', handleExternalScroll, { passive: true, capture: true });
  document.addEventListener('scroll', handleExternalScroll, { passive: true, capture: true });
}

function bindGlobalEvents() {
  initModalScrollAutoClose();
  document.addEventListener('click', async (e) => {
    if (e.target.closest('[data-action="reload-app"]')) {
      window.location.reload();
      return;
    }

    if (e.target.closest('[data-action="refresh-data"]')) {
      await refreshWorkspaceData(true, false);
      return;
    }

    if (e.target.closest('[data-action="logout-user"]')) {
      const logoutModal = document.getElementById('logoutConfirmModal');
      if (logoutModal) {
        logoutModal.classList.remove('hidden');
        renderIcons();
      }
      return;
    }

    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) {
      appState.activeNav = navBtn.getAttribute('data-nav');
      renderNavigationAndTabs();
      syncRouteToBrowser(false);
      renderWorkspaceViews();
      return;
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && appState.user) {
      const elapsed = Date.now() - appState.lastSyncAt;
      if (elapsed >= VISIBILITY_MIN_GAP_MS) {
        refreshWorkspaceData(false, true);
      }
    }
  });

  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    loginForm.addEventListener('submit', handleLoginSubmit);
  }

  const logoutModal = document.getElementById('logoutConfirmModal');
  if (logoutModal) {
    logoutModal.addEventListener('click', (e) => {
      if (e.target === logoutModal || e.target.closest('[data-close-modal="logoutConfirmModal"]')) {
        logoutModal.classList.add('hidden');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !logoutModal.classList.contains('hidden')) {
        logoutModal.classList.add('hidden');
      }
    });
  }

  const confirmLogoutBtn = document.getElementById('confirmLogoutBtn');
  if (confirmLogoutBtn) {
    confirmLogoutBtn.addEventListener('click', async () => {
      document.getElementById('logoutConfirmModal')?.classList.add('hidden');
      stopAutoSync();
      clearSavedRoute();
      await logout('Вы вышли из системы.');
    });
  }

  const sidebarSearch = document.getElementById('sidebarSearchInput');
  if (sidebarSearch) {
    sidebarSearch.addEventListener('input', (e) => {
      applyExternalFilters({ search: e.target.value });
    });
  }

  const roleSwitch = document.getElementById('roleSwitcher');
  if (roleSwitch) {
    roleSwitch.addEventListener('change', (e) => {
      appState.activeRole = e.target.value;
      appState.activeNav = 'overview';
      renderNavigationAndTabs();
      syncRouteToBrowser(true);
      renderWorkspaceViews();
    });
  }

  window.addEventListener('hashchange', () => {
    if (!appState.user) return;
    const parsed = parseRouteHash(window.location.hash);
    if (!parsed) return;
    const isAdmin = appState.activeRole === 'admin';
    const nextNav = parsed.nav === 'adminUsers' && !isAdmin ? 'overview' : parsed.nav;
    const nextSubTab = parsed.subTab || appState.directorySubTab;

    if (nextNav !== appState.activeNav || nextSubTab !== appState.directorySubTab) {
      appState.activeNav = nextNav;
      if (parsed.subTab) {
        appState.directorySubTab = nextSubTab;
        setDirectorySubTab(nextSubTab);
      }
      renderNavigationAndTabs();
      renderWorkspaceViews();
    }
    syncRouteToBrowser(true);
  });
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const loginInput = document.getElementById('loginInput');
  const pinInput = document.getElementById('pinInput');
  const submitBtn = document.getElementById('loginSubmitBtn');
  const errorBox = document.getElementById('loginError');

  const login = loginInput.value.trim();
  const pin = pinInput.value.trim();

  const isAdminLogin = login.toLowerCase() === 'admin';
  if (isAdminLogin) {
    if (pin.length < 4 || pin.length > 32) {
      if (errorBox) {
        const msgEl = errorBox.querySelector('span');
        if (msgEl) msgEl.textContent = 'Пароль администратора должен содержать от 4 до 32 символов.';
        errorBox.classList.remove('hidden');
      }
      return;
    }
  } else if (!/^\d{6}$/.test(pin)) {
    if (errorBox) {
      const msgEl = errorBox.querySelector('span');
      if (msgEl) msgEl.textContent = 'Для сотрудников PIN-код должен состоять ровно из 6 цифр';
      errorBox.classList.remove('hidden');
    }
    return;
  }

  if (errorBox) errorBox.classList.add('hidden');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span><span>Вход...</span>';
  }

  try {
    const user = await loginWithPin(login, pin);
    pinInput.value = '';
    const dataFetchPromise = enterApplication(user, false, true);
    showWelcomeScene(user, dataFetchPromise);
    await dataFetchPromise;
  } catch (err) {
    if (errorBox) {
      const msgEl = errorBox.querySelector('span');
      if (msgEl) msgEl.textContent = err.message || 'Ошибка авторизации.';
      errorBox.classList.remove('hidden');
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i data-lucide="log-in"></i><span>Войти</span>';
      renderIcons();
    }
  }
}

async function enterApplication(user, isBootstrap, suppressPreloader = false) {
  appState.user = user;
  const roles = Array.isArray(user.roles) && user.roles.length > 0 ? user.roles : ['teacher'];
  appState.activeRole = roles[0];
  restoreSavedRoute();

  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');

  startInactivityWatcher((reason) => {
    stopAutoSync();
    showLoginScreen(reason);
  });

  startAutoSync();
  renderHeader();
  renderNavigationAndTabs();
  syncRouteToBrowser(true);

  const cachedEvents = getCachedEvents(user.user_id);
  const cachedUsers = getCachedUsers(user.user_id);
  const cachedClasses = getCachedClasses(user.user_id);
  const cachedHolidays = getCachedHolidays(user.user_id);
  const hasCache = Array.isArray(cachedEvents);

  if (hasCache) {
    appState.events = cachedEvents;
    appState.users = Array.isArray(cachedUsers) ? cachedUsers : [];
    appState.classes = ensureDefaultClasses(cachedClasses);
    appState.holidays = Array.isArray(cachedHolidays) ? cachedHolidays : [];
    appState.hasRenderedData = true;
    document.documentElement.dataset.appReady = '1';
    renderWorkspaceViews();
  } else {
    appState.events = [];
    appState.users = [];
    appState.classes = ensureDefaultClasses([]);
    appState.holidays = [];
    appState.hasRenderedData = false;
    delete document.documentElement.dataset.appReady;
  }

  const useBootPreloader = !hasCache && isBootstrap && !suppressPreloader;
  if (useBootPreloader) {
    showBootPreloader();
  }

  try {
    await refreshWorkspaceData(false, hasCache || isBootstrap || suppressPreloader);
  } finally {
    if (useBootPreloader) {
      hideBootPreloader();
    }
  }
}

const BOOT_PRELOADER_THRESHOLD_MS = 380;
let bootPreloaderDelayTimer = null;
let bootPreloaderFadeTimer = null;
let welcomeHideTimer = null;

function showBootPreloader() {
  const el = document.getElementById('ngsBootPreloader');
  if (!el) return;
  if (bootPreloaderFadeTimer) {
    clearTimeout(bootPreloaderFadeTimer);
    bootPreloaderFadeTimer = null;
  }
  if (!el.classList.contains('hidden')) {
    el.classList.remove('is-fading-out');
    return;
  }
  if (bootPreloaderDelayTimer) return;
  bootPreloaderDelayTimer = setTimeout(() => {
    bootPreloaderDelayTimer = null;
    if (!appState.hasRenderedData) {
      el.classList.remove('is-fading-out', 'hidden');
    }
  }, BOOT_PRELOADER_THRESHOLD_MS);
}

function hideBootPreloader() {
  if (bootPreloaderDelayTimer) {
    clearTimeout(bootPreloaderDelayTimer);
    bootPreloaderDelayTimer = null;
  }
  const el = document.getElementById('ngsBootPreloader');
  if (!el || el.classList.contains('hidden')) return;
  el.classList.add('is-fading-out');
  bootPreloaderFadeTimer = setTimeout(() => {
    el.classList.add('hidden');
    el.classList.remove('is-fading-out');
    bootPreloaderFadeTimer = null;
  }, 360);
}

function setDashboardShimmer(enabled) {
  const targets = document.querySelectorAll('.kpi-card, .cal-month-grid, .cal-mobile-list, .data-table tbody');
  targets.forEach((node) => {
    node.classList.toggle('is-syncing-shimmer', Boolean(enabled));
  });
}

function formatWelcomeGreeting(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  let targetName = '';
  let checkWord = '';

  if (parts.length >= 3) {
    targetName = `${parts[1]} ${parts[2]}`;
    checkWord = parts[2].toLowerCase();
  } else if (parts.length === 2) {
    targetName = parts[1];
    checkWord = parts[1].toLowerCase();
  } else {
    targetName = parts[0] || 'КОЛЛЕГА';
    checkWord = targetName.toLowerCase();
  }

  const isFemale = /(овна|евна|ична|кызы|кизи)$/.test(checkWord);
  const honorific = isFemale ? 'УВАЖАЕМАЯ' : 'УВАЖАЕМЫЙ';
  return `${honorific} ${targetName.toUpperCase()}`;
}

function showWelcomeScene(user, dataFetchPromise = Promise.resolve()) {
  const overlay = document.getElementById('welcomeSceneOverlay');
  const line1 = document.getElementById('welcomeLine1');
  if (!overlay || !line1) return;

  if (welcomeHideTimer) {
    clearTimeout(welcomeHideTimer);
    welcomeHideTimer = null;
  }

  line1.textContent = formatWelcomeGreeting(user && user.full_name);

  // Перезапускаем CSS-анимации строк при каждом входе
  overlay.querySelectorAll('.welcome-line').forEach((el) => {
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
  });

  overlay.classList.remove('is-fading-out', 'hidden');

  let dismissed = false;
  const dismissWelcome = () => {
    if (dismissed) return;
    dismissed = true;
    if (welcomeHideTimer) {
      clearTimeout(welcomeHideTimer);
      welcomeHideTimer = null;
    }
    overlay.classList.add('is-fading-out');
    setTimeout(() => {
      overlay.classList.add('hidden');
      overlay.classList.remove('is-fading-out');
    }, 400);
  };

  const minWelcomeDelay = new Promise((resolve) => {
    welcomeHideTimer = setTimeout(resolve, 2200);
  });

  let dataReady = false;
  Promise.resolve(dataFetchPromise).catch(() => {}).finally(() => {
    dataReady = true;
  });

  overlay.onclick = () => {
    if (dataReady) {
      dismissWelcome();
    }
  };

  Promise.all([minWelcomeDelay, Promise.resolve(dataFetchPromise).catch(() => {})]).then(() => {
    dismissWelcome();
  });
}

function startAutoSync() {
  stopAutoSync();
  autoSyncTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && appState.user) {
      refreshWorkspaceData(false, true);
    }
  }, AUTO_SYNC_INTERVAL_MS);
}

function stopAutoSync() {
  if (autoSyncTimer) {
    clearInterval(autoSyncTimer);
    autoSyncTimer = null;
  }
}

function showLoginScreen(message) {
  appState.user = null;
  appState.events = [];
  appState.users = [];
  appState.classes = [];
  appState.hasRenderedData = false;
  delete document.documentElement.dataset.appReady;
  clearSavedRoute();

  document.getElementById('appShell').classList.add('hidden');
  const loginScreen = document.getElementById('loginScreen');
  if (loginScreen) {
    loginScreen.classList.remove('hidden');
    loginScreen.querySelectorAll('.login-stagger-1, .login-stagger-2, .login-stagger-3').forEach((el) => {
      el.style.animation = 'none';
      void el.offsetWidth;
      el.style.animation = '';
    });
  }

  const errorBox = document.getElementById('loginError');
  if (errorBox) {
    if (message) {
      const msgEl = errorBox.querySelector('span');
      if (msgEl) msgEl.textContent = message;
      errorBox.classList.remove('hidden');
    } else {
      errorBox.classList.add('hidden');
    }
  }
  renderIcons();
}

function renderHeader() {
  const user = appState.user;
  if (!user) return;

  const { lastName, firstMiddle } = splitFullName(user.full_name);
  const lastEl = document.getElementById('sidebarUserLastName');
  const firstEl = document.getElementById('sidebarUserFirstMiddle');
  if (lastEl) lastEl.textContent = lastName;
  if (firstEl) firstEl.textContent = firstMiddle;

  const badgeEl = document.getElementById('sidebarRoleBadge');
  const switcherEl = document.getElementById('roleSwitcher');
  const roles = Array.isArray(user.roles) ? user.roles : [];

  updateRoleBadgeEl(badgeEl, appState.activeRole);

  if (roles.length > 1 && switcherEl) {
    switcherEl.innerHTML = roles
      .map((r) => `<option value="${r}" ${r === appState.activeRole ? 'selected' : ''}>${escapeHtml(getRoleLabel(r))}</option>`)
      .join('');
    switcherEl.classList.remove('hidden');
    syncCustomDropdown(switcherEl);
  } else if (switcherEl) {
    switcherEl.classList.add('hidden');
    syncCustomDropdown(switcherEl);
  }

  const mobileProfile = document.getElementById('mobileUserProfile');
  if (mobileProfile) {
    const meta = getRoleBadgeMeta(appState.activeRole);
    mobileProfile.innerHTML = `
      <div class="profile-lastname">${escapeHtml(lastName)}</div>
      ${firstMiddle ? `<div class="profile-firstmiddle">${escapeHtml(firstMiddle)}</div>` : ''}
      <span class="role-badge ${meta.cls}">
        <i data-lucide="${meta.icon}"></i>
        <span>${escapeHtml(meta.label)}</span>
      </span>
    `;
  }
}

function updateRoleBadgeEl(el, role) {
  if (!el) return;
  const meta = getRoleBadgeMeta(role);
  el.className = `role-badge ${meta.cls}`;
  el.innerHTML = `<i data-lucide="${meta.icon}"></i><span>${escapeHtml(meta.label)}</span>`;
}

function renderNavigationAndTabs() {
  const isAdmin = appState.activeRole === 'admin';
  updateRoleBadgeEl(document.getElementById('sidebarRoleBadge'), appState.activeRole);

  document.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
    el.classList.toggle('hidden', !isAdmin);
  });

  if (!isAdmin && appState.activeNav === 'adminUsers') {
    appState.activeNav = 'overview';
  }

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-nav') === appState.activeNav);
  });

  const sections = {
    overview: document.getElementById('tabOverview'),
    table: document.getElementById('tabTable'),
    reports: document.getElementById('tabReports'),
    adminUsers: document.getElementById('tabAdminUsers')
  };

  Object.keys(sections).forEach((key) => {
    if (sections[key]) {
      sections[key].classList.toggle('hidden', key !== appState.activeNav);
    }
  });
}

function renderWorkspaceViews() {
  const usersMap = {};
  appState.users.forEach((u) => {
    usersMap[u.user_id] = u;
  });

  updateReportsCounter();

  renderDashboard(
    appState.events,
    appState.activeRole,
    usersMap,
    appState.user,
    appState.activeNav,
    appState.classes,
    appState.holidays
  );
  if (appState.activeRole === 'admin') {
    renderAdminPanels(appState.events, appState.users, appState.classes, appState.activeRole);
  }
  initCustomDropdowns(document);
  initCustomDatepickers(document);
  initSearchClearButtons(document);
  renderIcons();
}

function initThemeSwitcher() {
  let savedTheme = 'light';
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    savedTheme = 'light';
  }

  const applyTheme = (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = document.getElementById('themeToggleBtn');
    if (btn) {
      btn.setAttribute('aria-checked', theme === 'dark' ? 'true' : 'false');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  };

  applyTheme(savedTheme);

  const toggleBtn = document.getElementById('themeToggleBtn');
  if (!toggleBtn) return;

  toggleBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const nextTheme = current === 'dark' ? 'light' : 'dark';

    const rect = toggleBtn.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    const maxRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    if (typeof document.startViewTransition !== 'function') {
      applyTheme(nextTheme);
      return;
    }

    const isCollapsing = current === 'dark' && nextTheme === 'light';
    if (isCollapsing) {
      document.documentElement.classList.add('theme-collapsing');
    }

    const transition = document.startViewTransition(() => {
      applyTheme(nextTheme);
    });

    transition.ready.then(() => {
      if (isCollapsing) {
        const clipStart = `circle(${maxRadius}px at ${x}px ${y}px)`;
        const clipEnd = `circle(0px at ${x}px ${y}px)`;
        document.documentElement.animate(
          { clipPath: [clipStart, clipEnd] },
          {
            duration: 450,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            pseudoElement: '::view-transition-old(root)',
            fill: 'forwards'
          }
        );
      } else {
        const clipStart = `circle(0px at ${x}px ${y}px)`;
        const clipEnd = `circle(${maxRadius}px at ${x}px ${y}px)`;
        document.documentElement.animate(
          { clipPath: [clipStart, clipEnd] },
          {
            duration: 450,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        );
      }
    }).catch(() => {});

    if (transition.finished) {
      transition.finished.finally(() => {
        document.documentElement.classList.remove('theme-collapsing');
      });
    }
  });
}

function updateReportsCounter() {
  const now = new Date();
  const todayIso = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-');

  const unclosedCount = appState.events.filter((ev) => {
    const evDate = String(ev.end_date || ev.date || ev.start_date || '').trim();
    if (!evDate || evDate >= todayIso) return false;
    if (isEventDone(ev.status)) return false;
    const hasReports = Array.isArray(ev.photo_reports) && ev.photo_reports.length > 0;
    return !hasReports;
  }).length;

  ['navReportsBadge', 'bottomReportsBadge'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (unclosedCount > 0) {
      el.textContent = String(unclosedCount);
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  });
}

async function refreshWorkspaceData(notify = false, silent = false) {
  if (!appState.user || appState.syncInFlight) return;
  appState.syncInFlight = true;
  const useShimmer = appState.hasRenderedData && !silent;
  if (useShimmer) {
    setDashboardShimmer(true);
  }

  try {
    const res = await getInitialData({ silentLoader: silent || appState.hasRenderedData });
    appState.lastSyncAt = Date.now();
    const data = res.data || {};
    const freshUser = data.user || appState.user;
    const freshEvents = Array.isArray(data.events) ? data.events : [];
    const freshUsers = Array.isArray(data.users) ? data.users : [];
    const freshClasses = ensureDefaultClasses(Array.isArray(data.classes) ? data.classes : []);
    const freshHolidays = Array.isArray(data.holidays) ? data.holidays : [];

    const token = getSessionToken();
    if (token && freshUser) {
      saveSession(token, freshUser);
    }

    const userChanged = JSON.stringify(freshUser) !== JSON.stringify(appState.user);
    const eventsChanged = JSON.stringify(freshEvents) !== JSON.stringify(appState.events);
    const usersChanged = JSON.stringify(freshUsers) !== JSON.stringify(appState.users);
    const classesChanged = JSON.stringify(freshClasses) !== JSON.stringify(appState.classes);
    const holidaysChanged = JSON.stringify(freshHolidays) !== JSON.stringify(appState.holidays);

    appState.user = freshUser;
    appState.events = freshEvents;
    appState.users = freshUsers;
    appState.classes = freshClasses;
    appState.holidays = freshHolidays;

    saveCachedEvents(freshUser.user_id, freshEvents);
    saveCachedUsers(freshUser.user_id, freshUsers);
    saveCachedClasses(freshUser.user_id, freshClasses);
    saveCachedHolidays(freshUser.user_id, freshHolidays);

    if (userChanged) {
      const roles = Array.isArray(freshUser.roles) && freshUser.roles.length > 0 ? freshUser.roles : ['teacher'];
      if (!roles.includes(appState.activeRole)) {
        appState.activeRole = roles[0];
      }
      renderHeader();
      renderNavigationAndTabs();
    }

    if (!appState.hasRenderedData || eventsChanged || usersChanged || classesChanged || holidaysChanged || userChanged) {
      appState.hasRenderedData = true;
      document.documentElement.dataset.appReady = '1';
      renderWorkspaceViews();
    }

    if (notify) {
      showToast('Данные обновлены.', 'success');
    }
  } catch (err) {
    if (!appState.hasRenderedData) {
      showToast(err.message || 'Не удалось загрузить данные.', 'error');
    }
  } finally {
    if (useShimmer) {
      setDashboardShimmer(false);
    }
    appState.syncInFlight = false;
  }
}

function initPwaPrompt() {
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isDismissed = sessionStorage.getItem(PWA_DISMISS_KEY) === '1' || localStorage.getItem(PWA_DISMISS_KEY) === '1';

  const banner = document.getElementById('pwaBanner');
  const textEl = document.getElementById('pwaBannerText');
  const installBtn = document.getElementById('pwaInstallBtn');
  const closeBtn = document.getElementById('pwaDismissBtn');

  if (!banner || !isMobile || isStandalone || isDismissed) {
    return;
  }

  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (textEl) {
    textEl.textContent = isIos
      ? 'Нажмите «Поделиться» внизу экрана Safari и выберите «На экран «Домой»», чтобы запускать платформу как приложение.'
      : 'Откройте меню браузера и выберите «Установить приложение» или «Добавить на гл. экран» для быстрого доступа в один тап.';
  }

  banner.classList.remove('hidden');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBtn) {
      installBtn.classList.remove('hidden');
    }
  });

  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      banner.classList.add('hidden');
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      banner.classList.add('hidden');
      try {
        localStorage.setItem(PWA_DISMISS_KEY, '1');
      } catch {
        sessionStorage.setItem(PWA_DISMISS_KEY, '1');
      }
    });
  }
}
