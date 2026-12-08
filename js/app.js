/**
 * Главная точка входа клиентского приложения NGS Dashboard (App Shell).
 * Управляет экраном входа, левым сайдбаром, мобильной нижней панелью,
 * единым запросом getBootstrapData и паттерном Stale-While-Revalidate (SWR).
 */

import { apiRequest, setUnauthorizedHandler } from './modules/api.js';
import {
  loginWithPin,
  getSessionToken,
  getStoredUser,
  saveSession,
  logout,
  startInactivityWatcher,
  clearSession
} from './modules/auth.js';
import {
  initDashboardModule,
  renderDashboard,
  getCachedEvents,
  saveCachedEvents,
  applyExternalFilters,
  getActiveDepartmentFilter
} from './modules/dashboard.js';
import {
  initAdminModule,
  renderAdminPanels,
  getCachedUsers,
  saveCachedUsers
} from './modules/admin.js';
import {
  escapeHtml,
  getRoleLabel,
  isEventDone,
  isEventOverdue,
  renderIcons,
  showToast
} from './modules/utils.js';

const PWA_DISMISS_KEY = 'ngs_pwa_banner_dismissed';

const appState = {
  user: null,
  activeRole: 'teacher',
  activeNav: 'overview', // 'overview' | 'table' | 'reports' | 'adminUsers'
  events: [],
  users: [],
  hasRenderedData: false
};

let deferredInstallPrompt = null;

document.addEventListener('DOMContentLoaded', () => {
  initPwaPrompt();
  bindGlobalEvents();
  initDashboardModule(() => refreshWorkspaceData(false));
  initAdminModule(() => refreshWorkspaceData(false));

  setUnauthorizedHandler((msg) => {
    clearSession();
    showLoginScreen(msg);
  });

  bootstrapAuth();
});

/**
 * Стартовая загрузка (Stale-While-Revalidate):
 * мгновенная отрисовка из sessionStorage + фоновое обновление через getBootstrapData.
 */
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

/**
 * Привязывает глобальные обработчики событий (без inline onclick).
 */
function bindGlobalEvents() {
  document.addEventListener('click', async (e) => {
    if (e.target.closest('[data-action="reload-app"]')) {
      window.location.reload();
      return;
    }

    if (e.target.closest('[data-action="refresh-data"]')) {
      await refreshWorkspaceData(true);
      return;
    }

    if (e.target.closest('[data-action="logout-user"]')) {
      await logout('Вы вышли из системы.');
      return;
    }

    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) {
      appState.activeNav = navBtn.getAttribute('data-nav');
      renderNavigationAndTabs();
      renderWorkspaceViews();
      return;
    }

    const deptBtn = e.target.closest('[data-dept-filter]');
    if (deptBtn) {
      const dept = deptBtn.getAttribute('data-dept-filter');
      applyExternalFilters({ department: dept });
      renderSidebarDepartments();
    }
  });

  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    loginForm.addEventListener('submit', handleLoginSubmit);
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
      renderWorkspaceViews();
    });
  }
}

/**
 * Обработка входа по логину и PIN-коду.
 * @param {SubmitEvent} e
 */
async function handleLoginSubmit(e) {
  e.preventDefault();
  const loginInput = document.getElementById('loginInput');
  const pinInput = document.getElementById('pinInput');
  const submitBtn = document.getElementById('loginSubmitBtn');
  const errorBox = document.getElementById('loginError');

  const login = loginInput.value.trim();
  const pin = pinInput.value.trim();

  if (errorBox) errorBox.classList.add('hidden');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span><span>Вход...</span>';
  }

  try {
    const user = await loginWithPin(login, pin);
    pinInput.value = '';
    await enterApplication(user, false);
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

/**
 * Переход в рабочее пространство (App Shell).
 * @param {Object} user
 * @param {boolean} isBootstrap
 */
async function enterApplication(user, isBootstrap) {
  appState.user = user;
  const roles = Array.isArray(user.roles) && user.roles.length > 0 ? user.roles : ['teacher'];
  appState.activeRole = roles[0];
  appState.activeNav = 'overview';

  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');

  startInactivityWatcher((reason) => {
    showLoginScreen(reason);
  });

  renderHeader();
  renderNavigationAndTabs();

  const cachedEvents = getCachedEvents(user.user_id);
  const cachedUsers = getCachedUsers(user.user_id);
  const hasCache = Array.isArray(cachedEvents);

  if (hasCache) {
    appState.events = cachedEvents;
    appState.users = Array.isArray(cachedUsers) ? cachedUsers : [];
    appState.hasRenderedData = true;
    renderWorkspaceViews();
  } else {
    appState.events = [];
    appState.users = [];
    appState.hasRenderedData = false;
  }

  await refreshWorkspaceData(false, hasCache || isBootstrap);
}

/**
 * Возвращает пользователя на экран входа.
 * @param {string} [message]
 */
function showLoginScreen(message) {
  appState.user = null;
  appState.events = [];
  appState.users = [];
  appState.hasRenderedData = false;

  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('loginScreen').classList.remove('hidden');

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

/**
 * Заполняет профиль пользователя и переключатель ролей в нижней части сайдбара.
 */
function renderHeader() {
  const user = appState.user;
  if (!user) return;

  const nameEl = document.getElementById('headerUserName');
  const badgeEl = document.getElementById('headerRoleBadge');
  const switcherEl = document.getElementById('roleSwitcher');

  if (nameEl) nameEl.textContent = user.full_name;

  const roles = Array.isArray(user.roles) ? user.roles : [];
  if (roles.length > 1 && switcherEl) {
    switcherEl.innerHTML = roles
      .map((r) => `<option value="${r}" ${r === appState.activeRole ? 'selected' : ''}>${getRoleLabel(r)}</option>`)
      .join('');
    switcherEl.classList.remove('hidden');
    if (badgeEl) badgeEl.classList.add('hidden');
  } else {
    if (switcherEl) switcherEl.classList.add('hidden');
    if (badgeEl) {
      badgeEl.textContent = getRoleLabel(appState.activeRole);
      badgeEl.classList.remove('hidden');
    }
  }
}

/**
 * Синхронизирует активные вкладки в сайдбаре, Bottom Bar и основной области.
 */
function renderNavigationAndTabs() {
  const isAdmin = appState.activeRole === 'admin';
  const badgeEl = document.getElementById('headerRoleBadge');
  if (badgeEl && !badgeEl.classList.contains('hidden')) {
    badgeEl.textContent = getRoleLabel(appState.activeRole);
  }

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

/**
 * Отрисовывает активные модули, счётчик фотоотчётов и список кафедр в сайдбаре.
 */
function renderWorkspaceViews() {
  const usersMap = {};
  appState.users.forEach((u) => {
    usersMap[u.user_id] = u;
  });

  updateReportsCounter();
  renderSidebarDepartments();

  renderDashboard(appState.events, appState.activeRole, usersMap, appState.user, appState.activeNav);
  if (appState.activeRole === 'admin') {
    renderAdminPanels(appState.events, appState.users);
  }
  renderIcons();
}

/**
 * Обновляет счётчик непроверенных фотоотчётов в сайдбаре и Bottom Bar.
 */
function updateReportsCounter() {
  const reviewCount = appState.events.filter(
    (ev) => String(ev.status || '').trim().toLowerCase() === 'на проверке'
  ).length;

  ['navReportsBadge', 'bottomReportsBadge'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = String(reviewCount);
    el.classList.toggle('hidden', reviewCount === 0);
  });
}

/**
 * Рендерит секцию «КАФЕДРЫ И НАПРАВЛЕНИЯ» с цветными точками статусов.
 */
function renderSidebarDepartments() {
  const container = document.getElementById('sidebarDepartments');
  if (!container) return;

  const activeDept = getActiveDepartmentFilter();
  const deptStats = {};

  appState.events.forEach((ev) => {
    const dept = String(ev.department || '').trim();
    if (!dept) return;
    if (!deptStats[dept]) {
      deptStats[dept] = { total: 0, done: 0, urgent: 0 };
    }
    deptStats[dept].total += 1;
    if (isEventDone(ev.status)) {
      deptStats[dept].done += 1;
    } else if (
      String(ev.status || '').trim().toLowerCase() === 'на проверке' ||
      isEventOverdue(ev)
    ) {
      deptStats[dept].urgent += 1;
    }
  });

  const deptNames = Object.keys(deptStats).sort();

  const allBtnHtml = `
    <button type="button" class="sidebar-item ${activeDept === '' ? 'active' : ''}" data-dept-filter="">
      <span class="dept-dot" style="background: #111827;"></span>
      <span>Все направления</span>
    </button>
  `;

  const deptBtnsHtml = deptNames.map((dept) => {
    const st = deptStats[dept];
    let dotColor = '#9CA3AF';
    if (st.urgent > 0) dotColor = '#F97316';
    else if (st.done === st.total && st.total > 0) dotColor = '#15803D';
    else if (st.done > 0) dotColor = '#2563EB';

    return `
      <button type="button" class="sidebar-item ${activeDept === dept ? 'active' : ''}" data-dept-filter="${escapeHtml(dept)}">
        <span class="dept-dot" style="background: ${dotColor};"></span>
        <span>${escapeHtml(dept)}</span>
      </button>
    `;
  }).join('');

  container.innerHTML = allBtnHtml + deptBtnsHtml;
}

/**
 * Загружает данные одним запросом getBootstrapData, обновляет кэш sessionStorage
 * и перерисовывает интерфейс только при наличии изменений.
 */
async function refreshWorkspaceData(notify = false, silent = false) {
  if (!appState.user) return;

  try {
    const res = await apiRequest('getBootstrapData', {}, { silentLoader: silent && appState.hasRenderedData });
    const data = res.data || {};
    const freshUser = data.user || appState.user;
    const freshEvents = Array.isArray(data.events) ? data.events : [];
    const freshUsers = Array.isArray(data.users) ? data.users : [];

    const token = getSessionToken();
    if (token && freshUser) {
      saveSession(token, freshUser);
    }

    const userChanged = JSON.stringify(freshUser) !== JSON.stringify(appState.user);
    const eventsChanged = JSON.stringify(freshEvents) !== JSON.stringify(appState.events);
    const usersChanged = JSON.stringify(freshUsers) !== JSON.stringify(appState.users);

    appState.user = freshUser;
    appState.events = freshEvents;
    appState.users = freshUsers;

    saveCachedEvents(freshUser.user_id, freshEvents);
    saveCachedUsers(freshUser.user_id, freshUsers);

    if (userChanged) {
      const roles = Array.isArray(freshUser.roles) && freshUser.roles.length > 0 ? freshUser.roles : ['teacher'];
      if (!roles.includes(appState.activeRole)) {
        appState.activeRole = roles[0];
      }
      renderHeader();
      renderNavigationAndTabs();
    }

    if (!appState.hasRenderedData || eventsChanged || usersChanged || userChanged) {
      appState.hasRenderedData = true;
      renderWorkspaceViews();
    }

    if (notify) {
      showToast('Данные обновлены.', 'success');
    }
  } catch (err) {
    if (!appState.hasRenderedData) {
      showToast(err.message || 'Не удалось загрузить данные.', 'error');
    }
  }
}

/**
 * Подсказка установки PWA для мобильных браузеров при первом визите.
 */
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
