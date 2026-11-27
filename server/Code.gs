/**
 * Серверный модуль Google Apps Script для платформы NGS Dashboard (г. Фергана).
 * Шаг 1: конфигурация, безопасность (Rate Limiting, LockService, SHA-256 + SALT),
 * авторизация (login, verifySession, logout), аудит (Audit_Log) и инициализация.
 */

// === Константы бизнес-логики и безопасности (не содержат секретов) ===
const CONFIG = {
  MAX_FAILED_ATTEMPTS: 5,
  LOCKOUT_MINUTES: 15,
  SESSION_TTL_HOURS: 12,
  RATE_LIMIT_MAX_REQUESTS: 20,
  RATE_LIMIT_WINDOW_SECONDS: 60,
  LOCK_WAIT_MS: 15000,
  LOGIN_FAIL_DELAY_MS: 1000,
  TIMEZONE: 'Asia/Tashkent',
  MIN_ADMIN_PIN_LENGTH: 6
};

const PROP_KEYS = {
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  ROOT_DRIVE_FOLDER_ID: 'ROOT_DRIVE_FOLDER_ID',
  SALT: 'SALT'
};

const SHEETS = {
  USERS: 'Users',
  SESSIONS: 'Sessions',
  EVENTS_PLAN: 'Events_Plan',
  PHOTO_REPORTS: 'Photo_Reports',
  AUDIT_LOG: 'Audit_Log'
};

const HIDDEN_SHEETS = [SHEETS.SESSIONS, SHEETS.AUDIT_LOG];

const SHEET_HEADERS = {
  [SHEETS.USERS]: [
    'User_ID', 'Full_Name', 'Department', 'Stage', 'Login',
    'PIN_Hash', 'Roles', 'Status', 'Failed_Attempts', 'Locked_Until'
  ],
  [SHEETS.SESSIONS]: [
    'Token', 'User_ID', 'Created_At', 'Expires_At'
  ],
  [SHEETS.EVENTS_PLAN]: [
    'Event_ID', 'Date', 'Original_Date', 'Stage', 'Department',
    'Responsible_ID', 'Short_Title', 'Full_Description', 'Category',
    'Status', 'Admin_Comment', 'Updated_At'
  ],
  [SHEETS.PHOTO_REPORTS]: [
    'Report_ID', 'Event_ID', 'User_ID', 'Uploaded_At', 'Drive_Folder_ID',
    'File_IDs_JSON', 'Teacher_Note', 'Moderation_Status', 'Moderation_Comment'
  ],
  [SHEETS.AUDIT_LOG]: [
    'Timestamp', 'User_ID', 'Role', 'Action', 'Details'
  ]
};

// === Точки входа веб-приложения ===

/**
 * Базовая проверка доступности веб-приложения.
 * @param {GoogleAppsScript.Events.DoGet} e
 * @returns {GoogleAppsScript.Content.TextOutput}
 */
function doGet(e) {
  return jsonResponse({
    ok: true,
    code: 200,
    service: 'NGS Dashboard API',
    timestamp: formatTimestamp(new Date())
  });
}

/**
 * Единая точка входа для всех POST-запросов API.
 * Выполняет разбор JSON, Rate Limiting и маршрутизацию по полю action.
 * @param {GoogleAppsScript.Events.DoPost} e
 * @returns {GoogleAppsScript.Content.TextOutput}
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, code: 400, error: 'Пустое тело запроса.' });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse({ ok: false, code: 400, error: 'Некорректный формат JSON.' });
    }

    if (!payload || typeof payload !== 'object') {
      return jsonResponse({ ok: false, code: 400, error: 'Ожидается JSON-объект.' });
    }

    const action = String(payload.action || '').trim();
    if (!action) {
      return jsonResponse({ ok: false, code: 400, error: 'Не указано действие (action).' });
    }

    // Проверка Rate Limiting до любого обращения к таблице
    const rateKey = extractRateLimitKey(payload, action);
    if (!checkRateLimit(rateKey)) {
      return jsonResponse({
        ok: false,
        code: 429,
        error: 'Превышен лимит запросов (максимум 20 в минуту). Повторите позже.'
      });
    }

    switch (action) {
      case 'login':
        return jsonResponse(handleLogin(payload));
      case 'verifySession':
        return jsonResponse(handleVerifySession(payload));
      case 'logout':
        return jsonResponse(handleLogout(payload));
      default:
        return jsonResponse({ ok: false, code: 400, error: 'Неизвестное действие.' });
    }
  } catch (err) {
    Logger.log('Критическая ошибка doPost: ' + err.message);
    return jsonResponse({ ok: false, code: 500, error: 'Внутренняя ошибка сервера.' });
  }
}

// === Обработчики авторизации и сессий ===

/**
 * Авторизация пользователя по логину и PIN-коду.
 * Включает защиту от перебора (5 попыток -> блокировка 15 мин + пауза 1 сек).
 * @param {Object} payload
 * @returns {Object}
 */
function handleLogin(payload) {
  const login = String(payload.login || '').trim();
  const pin = String(payload.pin || '').trim();

  if (!login || !pin) {
    Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
    return { ok: false, code: 400, error: 'Введите логин и PIN-код.' };
  }

  const salt = getRequiredProperty(PROP_KEYS.SALT);
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = getSheetOrThrow(ss, SHEETS.USERS);
    const userRecord = findRecordByField(usersSheet, 'Login', login, true);

    if (!userRecord) {
      writeAuditLog(ss, 'UNKNOWN', 'NONE', 'LOGIN_FAIL', 'Неизвестный логин: ' + login);
      Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
      return { ok: false, code: 401, error: 'Неверный логин или PIN-код.' };
    }

    const user = userRecord.data;
    const userId = String(user.User_ID);
    const rolesStr = String(user.Roles || '');

    if (String(user.Status) !== 'Active') {
      writeAuditLog(ss, userId, rolesStr, 'LOGIN_FAIL', 'Попытка входа в архивный аккаунт');
      Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
      return { ok: false, code: 403, error: 'Аккаунт деактивирован. Обратитесь к администратору.' };
    }

    // Проверка активной 15-минутной блокировки
    const lockedUntilMs = parseTimeMs(user.Locked_Until);
    if (lockedUntilMs > Date.now()) {
      writeAuditLog(ss, userId, rolesStr, 'LOGIN_FAIL', 'Попытка входа при активной блокировке');
      Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
      return {
        ok: false,
        code: 423,
        error: 'Аккаунт временно заблокирован на 15 минут. Попробуйте позже.'
      };
    }

    const inputHash = hashPin(pin, salt);
    const storedHash = String(user.PIN_Hash || '');

    if (!constantTimeEquals(inputHash, storedHash)) {
      const nextAttempts = (Number(user.Failed_Attempts) || 0) + 1;
      let lockedUntilIso = '';
      let auditDetails = 'Неверный PIN (попытка ' + nextAttempts + ' из ' + CONFIG.MAX_FAILED_ATTEMPTS + ')';
      let responseError = 'Неверный логин или PIN-код.';
      let responseCode = 401;

      if (nextAttempts >= CONFIG.MAX_FAILED_ATTEMPTS) {
        lockedUntilIso = new Date(Date.now() + CONFIG.LOCKOUT_MINUTES * 60 * 1000).toISOString();
        auditDetails = 'Аккаунт заблокирован на ' + CONFIG.LOCKOUT_MINUTES + ' мин. после ' + nextAttempts + ' ошибок';
        responseError = 'Превышено число попыток. Аккаунт заблокирован на 15 минут.';
        responseCode = 423;
      }

      updateRecordById(usersSheet, 'User_ID', userId, {
        Failed_Attempts: nextAttempts,
        Locked_Until: lockedUntilIso
      });
      writeAuditLog(ss, userId, rolesStr, 'LOGIN_FAIL', auditDetails);
      Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
      return { ok: false, code: responseCode, error: responseError };
    }

    // Успешный вход: сброс счётчика ошибок и создание сессии на 12 часов
    updateRecordById(usersSheet, 'User_ID', userId, {
      Failed_Attempts: 0,
      Locked_Until: ''
    });

    const token = Utilities.getUuid();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONFIG.SESSION_TTL_HOURS * 3600 * 1000);
    const sessionsSheet = getSheetOrThrow(ss, SHEETS.SESSIONS);

    appendRowSafe(sessionsSheet, [
      token,
      userId,
      now.toISOString(),
      expiresAt.toISOString()
    ]);

    writeAuditLog(ss, userId, rolesStr, 'LOGIN_OK', 'Успешный вход в систему');

    return {
      ok: true,
      code: 200,
      data: {
        session_token: token,
        expires_at: expiresAt.toISOString(),
        user: formatPublicUser(user)
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Проверка валидности session_token и получение актуальных прав из Users (Anti-IDOR).
 * @param {Object} payload
 * @returns {Object}
 */
function handleVerifySession(payload) {
  const token = extractToken(payload);
  if (!token) {
    return { ok: false, code: 401, error: 'Токен сессии отсутствует.' };
  }

  const authResult = authenticateSession(token);
  if (!authResult.ok) {
    return authResult;
  }

  return {
    ok: true,
    code: 200,
    data: {
      expires_at: authResult.session.Expires_At,
      user: formatPublicUser(authResult.user)
    }
  };
}

/**
 * Немедленный выход из системы и удаление токена из листа Sessions.
 * @param {Object} payload
 * @returns {Object}
 */
function handleLogout(payload) {
  const token = extractToken(payload);
  if (!token) {
    return { ok: false, code: 400, error: 'Токен сессии отсутствует.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const sessionsSheet = getSheetOrThrow(ss, SHEETS.SESSIONS);
    const sessionRecord = findRecordByField(sessionsSheet, 'Token', token, false);

    if (sessionRecord) {
      const userId = String(sessionRecord.data.User_ID || 'UNKNOWN');
      deleteRecordById(sessionsSheet, 'Token', token);

      const usersSheet = getSheetOrThrow(ss, SHEETS.USERS);
      const userRecord = findRecordByField(usersSheet, 'User_ID', userId, false);
      const rolesStr = userRecord ? String(userRecord.data.Roles || 'NONE') : 'NONE';

      writeAuditLog(ss, userId, rolesStr, 'LOGOUT', 'Выход из системы пользователем');
    }

    return { ok: true, code: 200, data: { message: 'Сессия завершена.' } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Проверяет session_token в листе Sessions и актуальный статус пользователя в Users.
 * При истечении срока действия удаляет устаревшую сессию под блокировкой.
 * @param {string} token
 * @returns {{ok: boolean, code?: number, error?: string, user?: Object, session?: Object}}
 */
function authenticateSession(token) {
  const ss = getCoreSpreadsheet();
  const sessionsSheet = getSheetOrThrow(ss, SHEETS.SESSIONS);
  const sessionRecord = findRecordByField(sessionsSheet, 'Token', token, false);

  if (!sessionRecord) {
    return { ok: false, code: 401, error: 'Сессия не найдена или уже завершена.' };
  }

  const session = sessionRecord.data;
  const expiresAtMs = parseTimeMs(session.Expires_At);
  if (!expiresAtMs || expiresAtMs <= Date.now()) {
    const lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
    try {
      deleteRecordById(sessionsSheet, 'Token', token);
    } finally {
      lock.releaseLock();
    }
    return { ok: false, code: 401, error: 'Срок действия сессии истёк. Войдите снова.' };
  }

  const usersSheet = getSheetOrThrow(ss, SHEETS.USERS);
  const userRecord = findRecordByField(usersSheet, 'User_ID', String(session.User_ID), false);
  if (!userRecord || String(userRecord.data.Status) !== 'Active') {
    return { ok: false, code: 403, error: 'Пользователь не найден или деактивирован.' };
  }

  return {
    ok: true,
    user: userRecord.data,
    session: session
  };
}

// === Сервисные функции первичной настройки ===

/**
 * Первичная настройка PropertiesService и создание структуры листов NGS_Core_2026_2027.
 * Запускается вручную администратором из редактора Apps Script с передачей параметров.
 * Секреты (ID и SALT) не хранятся в коде и сохраняются только в ScriptProperties.
 *
 * @param {string} spreadsheetId ID таблицы Google Sheets
 * @param {string} rootDriveFolderId ID корневой папки на Google Диске
 * @param {string} [customSalt] Необязательная соль; если не передана, генерируется автоматически
 * @returns {Object} Результат инициализации
 */
function setupInitialProperties(spreadsheetId, rootDriveFolderId, customSalt) {
  const props = PropertiesService.getScriptProperties();

  const targetSsId = String(spreadsheetId || props.getProperty(PROP_KEYS.SPREADSHEET_ID) || '').trim();
  const targetFolderId = String(rootDriveFolderId || props.getProperty(PROP_KEYS.ROOT_DRIVE_FOLDER_ID) || '').trim();

  if (!targetSsId || !targetFolderId) {
    throw new Error('Необходимо передать spreadsheetId и rootDriveFolderId.');
  }

  let salt = String(customSalt || props.getProperty(PROP_KEYS.SALT) || '').trim();
  if (!salt) {
    salt = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  }

  props.setProperties({
    [PROP_KEYS.SPREADSHEET_ID]: targetSsId,
    [PROP_KEYS.ROOT_DRIVE_FOLDER_ID]: targetFolderId,
    [PROP_KEYS.SALT]: salt
  }, false);

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = SpreadsheetApp.openById(targetSsId);
    ensureAllSheets(ss);
    writeAuditLog(ss, 'SYSTEM', 'admin', 'SYSTEM_INIT', 'Инициализированы листы и ScriptProperties');
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    message: 'PropertiesService и структура листов успешно настроены.'
  };
}

/**
 * Создаёт первого администратора в листе Users с хешированным PIN-кодом.
 * Запускается вручную из редактора Apps Script; PIN не хранится в коде.
 *
 * @param {string} login Логин администратора
 * @param {string} fullName ФИО администратора
 * @param {string} pin PIN-код (минимум 6 символов для роли admin)
 * @returns {Object}
 */
function createInitialAdmin(login, fullName, pin) {
  const cleanLogin = String(login || '').trim();
  const cleanName = String(fullName || '').trim();
  const cleanPin = String(pin || '').trim();

  if (!cleanLogin || !cleanName) {
    throw new Error('Укажите login и fullName администратора.');
  }
  if (cleanPin.length < CONFIG.MIN_ADMIN_PIN_LENGTH) {
    throw new Error('PIN администратора должен содержать минимум ' + CONFIG.MIN_ADMIN_PIN_LENGTH + ' символов.');
  }

  const salt = getRequiredProperty(PROP_KEYS.SALT);
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = getSheetOrThrow(ss, SHEETS.USERS);
    const existing = findRecordByField(usersSheet, 'Login', cleanLogin, true);
    if (existing) {
      throw new Error('Пользователь с логином "' + cleanLogin + '" уже существует.');
    }

    const userId = 'USR-001';
    const pinHash = hashPin(cleanPin, salt);

    appendRowSafe(usersSheet, [
      userId,
      cleanName,
      'Администрация',
      'Общая',
      cleanLogin,
      pinHash,
      'admin',
      'Active',
      0,
      ''
    ]);

    writeAuditLog(ss, userId, 'admin', 'ADMIN_CREATED', 'Создан первичный администратор: ' + cleanLogin);
    return { ok: true, user_id: userId, login: cleanLogin };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Вспомогательная функция для генерации SHA-256(PIN + SALT) в редакторе Apps Script.
 * @param {string} pin
 * @returns {string}
 */
function generatePinHash(pin) {
  const cleanPin = String(pin || '').trim();
  if (!cleanPin) {
    throw new Error('Передайте непустой PIN-код.');
  }
  const salt = getRequiredProperty(PROP_KEYS.SALT);
  return hashPin(cleanPin, salt);
}

// === Безопасность, криптография и Rate Limiting ===

/**
 * Проверяет частоту запросов через CacheService (не более 20 запросов в минуту).
 * @param {string} key
 * @returns {boolean}
 */
function checkRateLimit(key) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'rl_' + Utilities.base64EncodeWebSafe(String(key)).slice(0, 64);
  const currentRaw = cache.get(cacheKey);
  const count = currentRaw ? Number(currentRaw) : 0;

  if (count >= CONFIG.RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }

  cache.put(cacheKey, String(count + 1), CONFIG.RATE_LIMIT_WINDOW_SECONDS);
  return true;
}

/**
 * Определяет ключ для Rate Limiting по токену или логину.
 * @param {Object} payload
 * @param {string} action
 * @returns {string}
 */
function extractRateLimitKey(payload, action) {
  const token = extractToken(payload);
  if (token) {
    return 'tok:' + token;
  }
  if (action === 'login' && payload.login) {
    return 'login:' + String(payload.login).trim().toLowerCase();
  }
  return 'anon:' + action;
}

/**
 * Вычисляет SHA-256(PIN + SALT) в hex-представлении.
 * @param {string} pin
 * @param {string} salt
 * @returns {string}
 */
function hashPin(pin, salt) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(pin) + String(salt),
    Utilities.Charset.UTF_8
  );
  return digest.map(function (byte) {
    const v = byte < 0 ? byte + 256 : byte;
    return ('0' + v.toString(16)).slice(-2);
  }).join('');
}

/**
 * Сравнение строк за постоянное время для защиты от timing-атак.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEquals(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (!strA || strA.length !== strB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Защита от Formula Injection: добавляет одинарную кавычку перед =, +, -, @.
 * @param {*} value
 * @returns {*}
 */
function sanitizeForSheet(value) {
  if (typeof value !== 'string') {
    return value;
  }
  if (/^[=+\-@]/.test(value)) {
    return "'" + value;
  }
  return value;
}

// === Работа с Google Sheets (строго по ID, с экранированием) ===

/**
 * Возвращает основную таблицу по ID из PropertiesService.
 * @returns {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getCoreSpreadsheet() {
  const ssId = getRequiredProperty(PROP_KEYS.SPREADSHEET_ID);
  return SpreadsheetApp.openById(ssId);
}

/**
 * Возвращает обязательное свойство из ScriptProperties или выбрасывает ошибку.
 * @param {string} key
 * @returns {string}
 */
function getRequiredProperty(key) {
  const value = PropertiesService.getScriptProperties().getProperty(key);
  if (!value) {
    throw new Error('Не настроено свойство скрипта: ' + key);
  }
  return value;
}

/**
 * Возвращает лист по имени или выбрасывает ошибку.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} sheetName
 * @returns {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getSheetOrThrow(ss, sheetName) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('Лист "' + sheetName + '" не найден. Выполните setupInitialProperties().');
  }
  return sheet;
}

/**
 * Создаёт отсутствующие листы, задаёт заголовки и скрывает служебные листы.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 */
function ensureAllSheets(ss) {
  Object.keys(SHEET_HEADERS).forEach(function (sheetName) {
    let sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
    }
    const headers = SHEET_HEADERS[sheetName];
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
    if (HIDDEN_SHEETS.indexOf(sheetName) !== -1 && !sheet.isSheetHidden()) {
      sheet.hideSheet();
    }
  });
}

/**
 * Безопасно добавляет строку в конец листа с экранированием формул.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {Array<*>} rowValues
 */
function appendRowSafe(sheet, rowValues) {
  const sanitized = rowValues.map(sanitizeForSheet);
  sheet.appendRow(sanitized);
}

/**
 * Ищет запись в листе по значению указанного поля.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} fieldName
 * @param {string} targetValue
 * @param {boolean} caseInsensitive
 * @returns {{data: Object, headers: Array<string>}|null}
 */
function findRecordByField(sheet, fieldName, targetValue, caseInsensitive) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return null;
  }

  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const colIndex = headers.indexOf(fieldName);
  if (colIndex === -1) {
    return null;
  }

  const normalizedTarget = caseInsensitive
    ? String(targetValue).trim().toLowerCase()
    : String(targetValue).trim();

  for (let i = 1; i < values.length; i++) {
    const cellRaw = String(values[i][colIndex]).trim();
    const cellNorm = caseInsensitive ? cellRaw.toLowerCase() : cellRaw;
    if (cellNorm === normalizedTarget) {
      const record = {};
      headers.forEach(function (header, idx) {
        record[header] = values[i][idx];
      });
      return { data: record, headers: headers };
    }
  }
  return null;
}

/**
 * Обновляет поля записи, найденной строго по уникальному полю ID (не по rowIndex с клиента).
 * Должна вызываться внутри LockService.getScriptLock().
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} idField
 * @param {string} idValue
 * @param {Object} updates
 * @returns {boolean}
 */
function updateRecordById(sheet, idField, idValue, updates) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return false;
  }

  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const idColIndex = headers.indexOf(idField);
  if (idColIndex === -1) {
    return false;
  }

  const targetId = String(idValue).trim();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][idColIndex]).trim() === targetId) {
      const sheetRowNumber = i + 1;
      Object.keys(updates).forEach(function (key) {
        const colIdx = headers.indexOf(key);
        if (colIdx !== -1) {
          sheet.getRange(sheetRowNumber, colIdx + 1).setValue(sanitizeForSheet(updates[key]));
        }
      });
      return true;
    }
  }
  return false;
}

/**
 * Удаляет запись из таблицы строго по уникальному полю ID.
 * Используется только для эфемерных записей (например, Sessions).
 * Должна вызываться внутри LockService.getScriptLock().
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} idField
 * @param {string} idValue
 * @returns {boolean}
 */
function deleteRecordById(sheet, idField, idValue) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return false;
  }

  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const idColIndex = headers.indexOf(idField);
  if (idColIndex === -1) {
    return false;
  }

  const targetId = String(idValue).trim();
  for (let i = values.length - 1; i >= 1; i--) {
    if (String(values[i][idColIndex]).trim() === targetId) {
      sheet.deleteRow(i + 1);
      return true;
    }
  }
  return false;
}

// === Журнал безопасности (Audit_Log) ===

/**
 * Записывает событие в скрытый лист Audit_Log.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} userId
 * @param {string} role
 * @param {string} action
 * @param {string} details
 */
function writeAuditLog(ss, userId, role, action, details) {
  const auditSheet = getSheetOrThrow(ss, SHEETS.AUDIT_LOG);
  appendRowSafe(auditSheet, [
    formatTimestamp(new Date()),
    String(userId || 'UNKNOWN'),
    String(role || 'NONE'),
    String(action || 'UNKNOWN'),
    String(details || '')
  ]);
}

// === Утилиты форматирования и ответов ===

/**
 * Формирует JSON-ответ ContentService.
 * @param {Object} obj
 * @returns {GoogleAppsScript.Content.TextOutput}
 */
function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Извлекает токен сессии из тела запроса.
 * @param {Object} payload
 * @returns {string}
 */
function extractToken(payload) {
  return String(payload.session_token || payload.token || '').trim();
}

/**
 * Формирует публичный профиль пользователя без конфиденциальных полей.
 * @param {Object} user
 * @returns {Object}
 */
function formatPublicUser(user) {
  return {
    user_id: String(user.User_ID),
    full_name: String(user.Full_Name),
    department: String(user.Department || ''),
    stage: String(user.Stage || ''),
    roles: parseRoles(user.Roles)
  };
}

/**
 * Разбирает строку ролей через запятую в массив.
 * @param {string} rolesStr
 * @returns {Array<string>}
 */
function parseRoles(rolesStr) {
  return String(rolesStr || '')
    .split(',')
    .map(function (r) { return r.trim().toLowerCase(); })
    .filter(Boolean);
}

/**
 * Форматирует дату в строку YYYY-MM-DD HH:mm:ss по часовому поясу школы.
 * @param {Date} date
 * @returns {string}
 */
function formatTimestamp(date) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

/**
 * Безопасно преобразует значение ячейки даты/строки в миллисекунды.
 * @param {*} value
 * @returns {number}
 */
function parseTimeMs(value) {
  if (!value) {
    return 0;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  const ms = new Date(String(value)).getTime();
  return isNaN(ms) ? 0 : ms;
}
