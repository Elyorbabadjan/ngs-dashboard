/**
 * Единый шлюз сетевых запросов к серверному API Google Apps Script.
 * Все запросы идут методом POST с Content-Type: text/plain;charset=utf-8
 * для обхода лишних CORS preflight-запросов.
 */

export const API_URL = 'https://script.google.com/macros/s/AKfycbw24tLDdOxd_r5PCx50bq4PwhyWLzIgN-2NBF7r70c_geJVP1_WZ6SiLZexXpSV_mB5/exec';

const STORAGE_TOKEN_KEY = 'ngs_session_token';

/**
 * Читает SWR-кэш данных из localStorage (для мгновенной отрисовки за 0 мс).
 * Токен сессии в localStorage не хранится.
 * @param {string} key
 * @returns {*|null}
 */
export function getLocalCache(key) {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Сохраняет SWR-кэш данных в localStorage.
 * @param {string} key
 * @param {*} data
 */
export function setLocalCache(key, data) {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Игнорируем переполнение квоты localStorage
  }
}

/**
 * Удаляет запись SWR-кэша из localStorage.
 * @param {string} key
 */
export function removeLocalCache(key) {
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Игнорируем ошибку доступа
  }
}

/**
 * Полностью очищает весь локальный SWR-кэш (ngs_cache_*) в localStorage.
 */
export function clearAllLocalCaches() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('ngs_cache_')) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Игнорируем ошибку доступа
  }
}

const PRELOADER_DELAY_MS = 380;
let activeRequestsCount = 0;
let loaderDelayTimer = null;
let loaderFadeTimer = null;
let unauthorizedHandler = null;

/**
 * Регистрирует обработчик принудительного выхода при 401/403.
 * @param {Function} handler
 */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

/**
 * Управляет отображением центрального лого-прелоадера NGS.
 * @param {boolean} isLoading
 */
function toggleGlobalLoader(isLoading) {
  if (isLoading) {
    activeRequestsCount += 1;
  } else {
    activeRequestsCount = Math.max(0, activeRequestsCount - 1);
  }
  const loaderEl = document.getElementById('ngsBootPreloader');
  if (!loaderEl) return;

  const isDashboardReady = document.documentElement.dataset.appReady === '1';

  if (activeRequestsCount > 0) {
    if (isDashboardReady) return;
    if (loaderFadeTimer) {
      clearTimeout(loaderFadeTimer);
      loaderFadeTimer = null;
    }
    if (!loaderEl.classList.contains('hidden')) {
      loaderEl.classList.remove('is-fading-out');
      return;
    }
    if (!loaderDelayTimer) {
      loaderDelayTimer = setTimeout(() => {
        loaderDelayTimer = null;
        if (activeRequestsCount > 0 && document.documentElement.dataset.appReady !== '1') {
          loaderEl.classList.remove('is-fading-out', 'hidden');
        }
      }, PRELOADER_DELAY_MS);
    }
  } else {
    if (loaderDelayTimer) {
      clearTimeout(loaderDelayTimer);
      loaderDelayTimer = null;
    }
    if (!loaderEl.classList.contains('hidden')) {
      loaderEl.classList.add('is-fading-out');
      loaderFadeTimer = setTimeout(() => {
        if (activeRequestsCount === 0) {
          loaderEl.classList.add('hidden');
          loaderEl.classList.remove('is-fading-out');
        }
        loaderFadeTimer = null;
      }, 400);
    }
  }
}

/**
 * Выполняет POST-запрос к Google Apps Script API.
 * Автоматически прикрепляет session_token из sessionStorage.
 *
 * @param {string} action Имя действия на сервере
 * @param {Object} [payload={}] Данные запроса
 * @param {{skipAuthRedirect?: boolean, silentLoader?: boolean}} [options={}]
 * @returns {Promise<Object>}
 */
export async function apiRequest(action, payload = {}, options = {}) {
  const { skipAuthRedirect = false, silentLoader = false } = options;

  const bodyObj = Object.assign({}, payload, { action });
  const token = sessionStorage.getItem(STORAGE_TOKEN_KEY);
  if (token && !bodyObj.session_token) {
    bodyObj.session_token = token;
  }

  if (!silentLoader) {
    toggleGlobalLoader(true);
  }

  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(bodyObj)
    });

    if (!response.ok) {
      throw new Error(`Ошибка сети (HTTP ${response.status}).`);
    }

    const result = await response.json();

    // Принудительный разлогин при невалидной сессии или отказе в доступе (401/403)
    if (!result.ok && (result.code === 401 || result.code === 403) && !skipAuthRedirect) {
      if (typeof unauthorizedHandler === 'function') {
        unauthorizedHandler(result.error || 'Сессия завершена. Войдите снова.');
      }
    }

    if (!result.ok) {
      const err = new Error(result.error || 'Ошибка выполнения запроса.');
      err.code = result.code || 500;
      throw err;
    }

    return result;
  } catch (err) {
    if (err.name === 'SyntaxError') {
      throw new Error('Сервер вернул некорректный ответ.');
    }
    throw err;
  } finally {
    if (!silentLoader) {
      toggleGlobalLoader(false);
    }
  }
}

// === Единый слой API для подготовки к миграции на Vercel / PostgreSQL ===

export const api = {
  login: (login, pin) => apiRequest('login', { login, pin }, { skipAuthRedirect: true, silentLoader: true }),
  logout: () => apiRequest('logout', {}, { skipAuthRedirect: true, silentLoader: true }),
  getInitialData: (options = {}) => apiRequest('getBootstrapData', {}, options),

  createEvent: (payload) => apiRequest('addEvent', payload),
  updateEvent: (payload) => apiRequest('updateEvent', payload),
  deleteEvent: (eventId) => apiRequest('deleteEvent', { event_id: eventId }),
  bulkCreateEvents: (eventsArray) => apiRequest('bulkCreateEvents', { eventsArray }),
  bulkAddEvents: (events) => apiRequest('bulkAddEvents', { events }),
  completePrepStep: (eventId, prepDate, done = true) =>
    apiRequest('completePrepStep', { event_id: eventId, prep_date: prepDate, done }),

  saveUser: (payload) => (payload && payload.user_id ? apiRequest('updateUser', payload) : apiRequest('addUser', payload)),
  bulkCreateUsers: (usersArray) => apiRequest('bulkCreateUsers', { usersArray }),
  deleteUser: (userId) => apiRequest('deleteUser', { user_id: userId }),
  resetUserPin: (userId, newPin) => apiRequest('resetUserPin', { user_id: userId, newPin }),
  bulkUpgradeSixDigitPins: () => apiRequest('bulkUpgradeSixDigitPins', {}),

  addClass: (name, stage) => apiRequest('addClass', { name, stage }),
  updateClass: (classId, name, stage) => apiRequest('updateClass', { class_id: classId, name, stage }),
  deleteClass: (classId) => apiRequest('deleteClass', { class_id: classId }),
  bulkCreateClasses: (classesArray) => apiRequest('bulkCreateClasses', { classesArray }),

  setDepartmentHead: (department, userId) => apiRequest('setDepartmentHead', { department, user_id: userId }),
  setHomeroomClass: (userId, className) => apiRequest('setHomeroomClass', { user_id: userId, class_name: className }),

  setHoliday: (date, title) => apiRequest('setHoliday', { date, title }),
  removeHoliday: (date) => apiRequest('removeHoliday', { date }),

  uploadReport: (payload, options = {}) => apiRequest('uploadPhotoReport', payload, options),
  deleteReport: (eventId, reportId) => apiRequest('deletePhotoReport', { event_id: eventId, report_id: reportId }),

  resetServerCache: () => apiRequest('resetServerCache', {})
};

export const {
  login,
  getInitialData,
  createEvent,
  updateEvent,
  deleteEvent,
  saveUser,
  uploadReport,
  deleteReport
} = api;
