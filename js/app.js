/**
 * Главная точка входа клиентского приложения NGS Dashboard.
 * Управляет экраном входа, состоянием сессии, переключением вкладок,
 * подсказкой установки PWA и координацией модулей dashboard / admin.
 */

import { apiRequest, setUnauthorizedHandler } from './modules/api.js';
import {
  loginWithPin,
  verifyCurrentSession,
  logout,
  startInactivityWatcher,
  clearSession
} from './modules/auth.js';
import { initDashboardModule, renderDashboard } from './modules/dashboard.js';
import { initAdminModule, renderAdminPanels } from './modules/admin.js';
import { getRoleLabel, renderIcons, showToast } from './modules/utils.js';

const PWA_DISMISS_KEY = 'ngs_pwa_banner_dismissed';

const appState = {
  user: null,
  activeRole: 'teacher',
  activeTab: 'overview',
  events: [],
  users: []
};

let deferredInstallPrompt = null;

document.addEventListener('DOMContentLoaded', () => {
  initPwaPrompt();
  bindGlobalEvents();
  initDashboardModule(refreshWorkspaceData);
  initAdminModule(refreshWorkspaceData);

  setUnauthorizedHandler((msg) => {
    clearSession();
    showLoginScreen(msg);
  });

  bootstrapAuth();
});

/**
 * Проверяет текущую сессию при загрузке страницы.
 */
async function bootstrapAuth() {
  const user = await verifyCurrentSession();
  if (user) {
    await enterApplication(user);
  } else {
    showLoginScreen();
  }
  renderIcons();
}

/**
 * Привязывает обработчики формы входа, шапки и навигации по вкладкам.
 */
function bindGlobalEvents() {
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
      refreshWorkspaceData();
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
    await enterApplication(user);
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
 * Переход в рабочее пространство после успешной проверки токена.
 * @param {Object} user
 */
async function enterApplication(user) {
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
  await refreshWorkspaceData();
}

/**
 * Возвращает пользователя на экран входа.
 * @param {string} [message]
 */
function showLoginScreen(message) {
  appState.user = null;
  appState.events = [];
  appState.users = [];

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
 * Загружает актуальные данные с сервера (getEvents и при роли admin — getUsers).
 * @param {boolean} [notify=false]
 */
async function refreshWorkspaceData(notify = false) {
  if (!appState.user) return;

  try {
    const isAdmin = appState.activeRole === 'admin';
    const requests = [apiRequest('getEvents')];
    if (isAdmin) {
      requests.push(apiRequest('getUsers'));
    }

    const [eventsRes, usersRes] = await Promise.all(requests);
    appState.events = eventsRes.data.events || [];
    appState.users = usersRes ? (usersRes.data.users || []) : [];

    const usersMap = {};
    appState.users.forEach((u) => {
      usersMap[u.user_id] = u;
    });

    renderDashboard(appState.events, appState.activeRole, usersMap);
    if (isAdmin) {
      renderAdminPanels(appState.events, appState.users);
    }

    if (notify) {
      showToast('Данные обновлены.', 'success');
    }
  } catch (err) {
    showToast(err.message || 'Не удалось загрузить данные.', 'error');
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
