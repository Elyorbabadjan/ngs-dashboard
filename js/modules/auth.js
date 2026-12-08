/**
 * Модуль авторизации и управления сессией.
 * Хранит только session_token и базовый профиль строго в sessionStorage.
 * Реализует автоматический выход через 30 минут бездействия.
 */

import { apiRequest, removeLocalCache } from './api.js';
import { renderIcons, showToast } from './utils.js';

const TOKEN_KEY = 'ngs_session_token';
const USER_KEY = 'ngs_session_user';
const INACTIVITY_LIMIT_MS = 30 * 60 * 1000;

let inactivityTimer = null;
let inactivityBound = false;
let onLogoutCallback = null;

/**
 * Возвращает текущий токен из sessionStorage.
 * @returns {string|null}
 */
export function getSessionToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

/**
 * Возвращает сохранённый профиль текущей сессии из sessionStorage.
 * @returns {Object|null}
 */
export function getStoredUser() {
  try {
    const raw = sessionStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Сохраняет токен и базовый профиль в sessionStorage.
 * @param {string} token
 * @param {Object} user
 */
export function saveSession(token, user) {
  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

/**
 * Полностью очищает данные сессии из sessionStorage и останавливает таймер.
 */
export function clearSession() {
  const storedUser = getStoredUser();
  if (storedUser && storedUser.user_id) {
    removeLocalCache(`ngs_cache_events_${storedUser.user_id}`);
    removeLocalCache(`ngs_cache_users_${storedUser.user_id}`);
    removeLocalCache(`ngs_cache_classes_${storedUser.user_id}`);
    sessionStorage.removeItem(`ngs_cache_events_${storedUser.user_id}`);
    sessionStorage.removeItem(`ngs_cache_users_${storedUser.user_id}`);
  }
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  stopInactivityWatcher();
}

/**
 * Выполняет вход по логину и PIN-коду через серверный API.
 * @param {string} login
 * @param {string} pin
 * @returns {Promise<Object>} Профиль пользователя
 */
export async function loginWithPin(login, pin) {
  const res = await apiRequest(
    'login',
    { login, pin },
    { skipAuthRedirect: true }
  );
  const { session_token, user } = res.data;
  saveSession(session_token, user);
  return user;
}

/**
 * Проверяет актуальность токена на сервере (action: 'verifySession').
 * @returns {Promise<Object|null>}
 */
export async function verifyCurrentSession() {
  const token = getSessionToken();
  if (!token) {
    return null;
  }
  try {
    const res = await apiRequest('verifySession', {}, { skipAuthRedirect: true });
    const user = res.data.user;
    saveSession(token, user);
    return user;
  } catch {
    clearSession();
    return null;
  }
}

/**
 * Отправляет запрос на завершение сессии на сервер и очищает sessionStorage.
 * @param {string} [reason]
 */
export async function logout(reason) {
  const token = getSessionToken();
  clearSession();

  if (token) {
    try {
      await apiRequest('logout', { session_token: token }, { skipAuthRedirect: true, silentLoader: true });
    } catch {
      // Локальная сессия уже очищена; сетевая ошибка при выходе не блокирует UI
    }
  }

  if (typeof onLogoutCallback === 'function') {
    onLogoutCallback(reason);
  }
}

/**
 * Запускает отслеживание 30-минутного бездействия на общих школьных ПК.
 * @param {Function} logoutHandler
 */
export function startInactivityWatcher(logoutHandler) {
  onLogoutCallback = logoutHandler;

  const resetTimer = () => {
    if (inactivityTimer) {
      clearTimeout(inactivityTimer);
    }
    if (!getSessionToken()) return;
    inactivityTimer = setTimeout(() => {
      showToast('Сессия завершена после 30 минут бездействия.', 'warn');
      logout('Автоматический выход через 30 минут бездействия.');
    }, INACTIVITY_LIMIT_MS);
  };

  if (!inactivityBound) {
    ['mousemove', 'keydown', 'click', 'touchstart', 'scroll'].forEach((evt) => {
      window.addEventListener(evt, resetTimer, { passive: true });
    });
    inactivityBound = true;
  }

  resetTimer();
}

/**
 * Останавливает таймер бездействия.
 */
export function stopInactivityWatcher() {
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
    inactivityTimer = null;
  }
}

/**
 * Инициализирует переключатель видимости PIN-кода на экране входа.
 */
export function initPinVisibilityToggle() {
  const toggleBtn = document.getElementById('togglePinBtn');
  const pinInput = document.getElementById('pinInput');
  if (!toggleBtn || !pinInput) return;

  toggleBtn.addEventListener('click', () => {
    const isHidden = pinInput.type === 'password';
    pinInput.type = isHidden ? 'text' : 'password';
    toggleBtn.setAttribute('aria-label', isHidden ? 'Скрыть PIN-код' : 'Показать PIN-код');
    toggleBtn.setAttribute('title', isHidden ? 'Скрыть PIN-код' : 'Показать PIN-код');
    toggleBtn.innerHTML = `<i data-lucide="${isHidden ? 'eye-off' : 'eye'}"></i>`;
    renderIcons();
  });
}
