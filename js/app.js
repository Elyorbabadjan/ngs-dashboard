/**
 * Главная точка входа клиентского приложения NGS Dashboard.
 * Использует единый запрос getBootstrapData и паттерн Stale-While-Revalidate (SWR):
 * мгновенная отрисовка из sessionStorage (0 мс) + фоновое обновление только при изменениях.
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
  saveCachedEvents
} from './modules/dashboard.js';
import {
  initAdminModule,
  renderAdminPanels,
  getCachedUsers,
  saveCachedUsers
} from './modules/admin.js';
import { getRoleLabel, renderIcons, showToast } from './modules/utils.js';

const PWA_DISMISS_KEY = 'ngs_pwa_banner_dismissed';

const appState = {
  user: null,
  activeRole: 'teacher',
  activeTab: 'overview',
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
 * 1) Если есть токен и профиль в sessionStorage — мгновенно рисуем интерфейс из кэша.
 * 2) В фоне проверяем токен и запрашиваем свежие данные через getBootstrapData.
 */
async function bootstrapAuth() {
  const token = getSessionToken();
  const storedUser = getStoredUser();

  if (!token || !storedUser) {
    showLoginScreen();
    renderIcons();
    return;
  }

  // Мгновенный рендер из кэша (0 мс)
  await enterApplication(storedUser, true);
  renderIcons();
}

/**
 * Привязывает обработчики формы входа, шапки и навигации по вкладкам.
 */
function bindGlobalEvents() {
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="reload-app"]')) {
      window.location.reload();
    }
  });

  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    loginForm.addEventListener('submit', handleLoginSubmit);
  }

  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => refreshWorkspaceData(true));
  }

  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await logout('Вы вышли из системы.');
    });
  }

  const roleSwitch = document.getElementById('roleSwitcher');
  if (roleSwitch) {
    roleSwitch.addEventListener('change', (e) => {
      appState.activeRole = e.target.value;
      appState.activeTab = 'overview';
      renderNavigationAndTabs();
      renderWorkspaceViews();
    });
  }

  const navTabs = document.getElementById('navTabs');
  if (navTabs) {
    navTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      appState.activeTab = btn.getAttribute('data-tab');
      renderNavigationAndTabs();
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
 * Переход в рабочее пространство.
 * При наличии кэша в sessionStorage мгновенно отрисовывает данные и обновляет их в фоне.
 * @param {Object} user
 * @param {boolean} isBootstrap
 */
async function enterApplication(user, isBootstrap) {
  appState.user = user;
  const roles = Array.isArray(user.roles) && user.roles.length > 0 ? user.roles : ['teacher'];
  appState.activeRole = roles[0];
  appState.activeTab = 'overview';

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
 * Заполняет шапку: ФИО, бейдж роли (и переключатель при совмещении ролей).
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
 * Управляет доступными вкладками в зависимости от активной роли.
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

  if (!isAdmin && appState.activeTab !== 'overview') {
    appState.activeTab = 'overview';
  }

  document.querySelectorAll('#navTabs .nav-tab').forEach((tabBtn) => {
    tabBtn.classList.toggle('active', tabBtn.getAttribute('data-tab') === appState.activeTab);
  });

  const sections = {
    overview: document.getElementById('tabOverview'),
    adminPlans: document.getElementById('tabAdminPlans'),
    adminUsers: document.getElementById('tabAdminUsers')
  };

  Object.keys(sections).forEach((key) => {
    if (sections[key]) {
      sections[key].classList.toggle('hidden', key !== appState.activeTab);
    }
  });
}

/**
 * Отрисовывает активные модули из текущего appState.
 */
function renderWorkspaceViews() {
  const usersMap = {};
  appState.users.forEach((u) => {
    usersMap[u.user_id] = u;
  });

  renderDashboard(appState.events, appState.activeRole, usersMap);
  if (appState.activeRole === 'admin') {
    renderAdminPanels(appState.events, appState.users);
  }
}

/**
 * Загружает данные одним запросом getBootstrapData, обновляет кэш sessionStorage
 * и перерисовывает интерфейс только при наличии реальных изменений.
 * @param {boolean} [notify=false]
 * @param {boolean} [silent=false]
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
