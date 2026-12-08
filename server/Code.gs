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
  RATE_LIMIT_AUTH_MAX_REQUESTS: 100,
  RATE_LIMIT_WINDOW_SECONDS: 60,
  LOCK_WAIT_MS: 15000,
  LOGIN_FAIL_DELAY_MS: 1000,
  TIMEZONE: 'Asia/Tashkent',
  MIN_ADMIN_PIN_LENGTH: 6,
  MIN_TEACHER_PIN_LENGTH: 6,
  MAX_PHOTO_COUNT: 10,
  MAX_PHOTO_BYTES: 2 * 1024 * 1024,
  ALLOWED_PHOTO_MIMES: ['image/jpeg', 'image/png', 'image/webp'],
  REPORTS_ROOT_SUBFOLDER: 'NGS_Photo_Reports',
  ALLOWED_ROLES: ['admin', 'director', 'org_admin', 'dept_head', 'teacher', 'monitor', 'monitoring', 'zavuch', 'accountant'],
  PRIVILEGED_ROLES: ['admin', 'director', 'org_admin', 'monitor', 'monitoring', 'zavuch', 'accountant'],
  ALLOWED_USER_STATUSES: ['Active', 'Blocked', 'Archived'],
  ALLOWED_CLASS_STAGES: ['Младшая школа', 'Старшая школа']
};

const PROP_KEYS = {
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  ROOT_DRIVE_FOLDER_ID: 'ROOT_DRIVE_FOLDER_ID',
  REPORTS_FOLDER_ID: 'REPORTS_FOLDER_ID',
  DIR_FOLDER_SCHOOL: 'DIR_FOLDER_SCHOOL',
  DIR_FOLDER_CLASS: 'DIR_FOLDER_CLASS',
  DIR_FOLDER_PROJECT: 'DIR_FOLDER_PROJECT',
  SALT: 'SALT'
};

const SHEETS = {
  USERS: 'Users',
  SESSIONS: 'Sessions',
  EVENTS_PLAN: 'Events_Plan',
  PHOTO_REPORTS: 'Photo_Reports',
  AUDIT_LOG: 'Audit_Log',
  CLASSES: 'Classes',
  HOLIDAYS: 'Holidays',
  HOMEROOMS: 'Homeroom_Classes'
};

const HIDDEN_SHEETS = [SHEETS.SESSIONS, SHEETS.AUDIT_LOG];

const SHEET_HEADERS = {
  [SHEETS.USERS]: [
    'User_ID', 'Full_Name', 'Department', 'Stage', 'Login',
    'PIN_Hash', 'Roles', 'Status', 'Failed_Attempts', 'Locked_Until', 'PIN_Plain'
  ],
  [SHEETS.SESSIONS]: [
    'Token', 'User_ID', 'Created_At', 'Expires_At'
  ],
  [SHEETS.EVENTS_PLAN]: [
    'Event_ID', 'Date', 'Original_Date', 'Stage', 'Department',
    'Responsible_ID', 'Short_Title', 'Full_Description', 'Category',
    'Status', 'Admin_Comment', 'Updated_At',
    'Scope', 'Class_ID', 'Class_Name', 'Assistant_ID',
    'Project_Type', 'Start_Date', 'End_Date', 'Prep_Dates_JSON', 'Progress'
  ],
  [SHEETS.PHOTO_REPORTS]: [
    'Report_ID', 'Event_ID', 'User_ID', 'Uploaded_At', 'Drive_Folder_ID',
    'File_IDs_JSON', 'Teacher_Note', 'Moderation_Status', 'Moderation_Comment'
  ],
  [SHEETS.AUDIT_LOG]: [
    'Timestamp', 'User_ID', 'Role', 'Action', 'Details'
  ],
  [SHEETS.CLASSES]: [
    'Class_ID', 'Name', 'Stage'
  ],
  [SHEETS.HOLIDAYS]: [
    'Date', 'Title', 'Created_By'
  ],
  [SHEETS.HOMEROOMS]: [
    'User_ID', 'Class_Name'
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

    // Проверка Rate Limiting до любого обращения к таблице (100/мин для авторизованных сессий, 20/мин для login)
    const rateKey = extractRateLimitKey(payload, action);
    const maxReq = extractToken(payload) ? CONFIG.RATE_LIMIT_AUTH_MAX_REQUESTS : CONFIG.RATE_LIMIT_MAX_REQUESTS;
    if (!checkRateLimit(rateKey, maxReq)) {
      return jsonResponse({
        ok: false,
        code: 429,
        error: 'Превышен лимит запросов (максимум ' + maxReq + ' в минуту). Повторите позже.'
      });
    }

    switch (action) {
      case 'login':
        return jsonResponse(handleLogin(payload));
      case 'verifySession':
        return jsonResponse(handleVerifySession(payload));
      case 'getBootstrapData':
        return jsonResponse(handleGetBootstrapData(payload));
      case 'logout':
        return jsonResponse(handleLogout(payload));
      case 'getUsers':
        return jsonResponse(handleGetUsers(payload));
      case 'addUser':
        return jsonResponse(handleAddUser(payload));
      case 'bulkCreateUsers':
        return jsonResponse(handleBulkCreateUsers(payload));
      case 'updateUser':
        return jsonResponse(handleUpdateUser(payload));
      case 'deleteUser':
        return jsonResponse(handleDeleteUser(payload));
      case 'resetUserPin':
        return jsonResponse(handleResetUserPin(payload));
      case 'bulkUpgradeSixDigitPins':
        return jsonResponse(handleBulkUpgradeSixDigitPins(payload));
      case 'setDepartmentHead':
        return jsonResponse(handleSetDepartmentHead(payload));
      case 'setHomeroomClass':
        return jsonResponse(handleSetHomeroomClass(payload));
      case 'getEvents':
        return jsonResponse(handleGetEvents(payload));
      case 'addEvent':
        return jsonResponse(handleAddEvent(payload));
      case 'bulkAddEvents':
        return jsonResponse(handleBulkAddEvents(payload));
      case 'bulkCreateEvents':
        return jsonResponse(handleBulkCreateEvents(payload));
      case 'updateEvent':
        return jsonResponse(handleUpdateEvent(payload));
      case 'deleteEvent':
        return jsonResponse(handleDeleteEvent(payload));
      case 'uploadPhotoReport':
        return jsonResponse(handleUploadPhotoReport(payload));
      case 'deletePhotoReport':
        return jsonResponse(handleDeletePhotoReport(payload));
      case 'completePrepStep':
        return jsonResponse(handleCompletePrepStep(payload));
      case 'getClasses':
        return jsonResponse(handleGetClasses(payload));
      case 'addClass':
        return jsonResponse(handleAddClass(payload));
      case 'bulkCreateClasses':
        return jsonResponse(handleBulkCreateClasses(payload));
      case 'updateClass':
        return jsonResponse(handleUpdateClass(payload));
      case 'deleteClass':
        return jsonResponse(handleDeleteClass(payload));
      case 'getHolidays':
        return jsonResponse(handleGetHolidays(payload));
      case 'setHoliday':
        return jsonResponse(handleSetHoliday(payload));
      case 'removeHoliday':
        return jsonResponse(handleRemoveHoliday(payload));
      case 'resetServerCache':
        return jsonResponse(handleResetServerCache(payload));
      default:
        return jsonResponse({ ok: false, code: 400, error: 'Неизвестное действие.' });
    }
  } catch (err) {
    const errorMsg = (err && err.message) ? err.message : String(err || 'Неизвестная ошибка сервера.');
    Logger.log('Критическая ошибка doPost: ' + errorMsg);
    return jsonResponse({ ok: false, code: 500, error: errorMsg });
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
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const userRecord = findRecordByField(usersSheet, 'Login', login, true);

    if (!userRecord) {
      writeAuditLog(ss, 'UNKNOWN', 'NONE', 'LOGIN_FAIL', 'Неизвестный логин: ' + login);
      Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
      return { ok: false, code: 401, error: 'Неверный логин или PIN-код.' };
    }

    const user = userRecord.data;
    const userId = String(user.User_ID);
    const rolesStr = String(user.Roles || '');
    const isAdminAccount = parseRoles(rolesStr).indexOf('admin') !== -1 ||
      String(user.Login || '').trim().toLowerCase() === 'admin';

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

    if (isAdminAccount) {
      if (pin.length < 4 || pin.length > 32) {
        Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
        return { ok: false, code: 400, error: 'Пароль администратора должен содержать от 4 до 32 символов.' };
      }
    } else if (!/^\d{6}$/.test(pin)) {
      Utilities.sleep(CONFIG.LOGIN_FAIL_DELAY_MS);
      return { ok: false, code: 400, error: 'Для сотрудников PIN-код должен состоять ровно из 6 цифр.' };
    }

    const inputHash = hashPin(pin, salt);
    const storedHash = String(user.PIN_Hash || '');
    const storedPlain = String(user.PIN_Plain || '').trim();
    let isMatch = constantTimeEquals(inputHash, storedHash);

    // Если PIN_Hash не совпал, проверяем PIN_Plain и автоматически обновляем PIN_Hash
    if (!isMatch && storedPlain && constantTimeEquals(pin, storedPlain)) {
      isMatch = true;
      updateRecordById(usersSheet, 'User_ID', userId, { PIN_Hash: inputHash });
    }

    if (!isMatch) {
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
 * Единая стартовая загрузка (Bootstrap): проверяет session_token
 * и за один запрос возвращает профиль, мероприятия по правам роли и сотрудников (для admin/monitor).
 * @param {Object} payload
 * @returns {Object}
 */
function handleGetBootstrapData(payload) {
  const token = extractToken(payload);
  if (!token) {
    return { ok: false, code: 401, error: 'Токен сессии отсутствует.' };
  }

  const authResult = authenticateSession(token);
  if (!authResult.ok) {
    return authResult;
  }

  const user = authResult.user;
  const userRoles = parseRoles(user.Roles);
  const ss = getCoreSpreadsheet();

  // Список сотрудников: админам/руководителям с login, учителям — публичный справочник для выбора напарника
  const canViewLogins = userRoles.some(function (r) {
    return ['admin', 'director', 'org_admin', 'monitor', 'monitoring'].indexOf(r) !== -1;
  });

  const homeroomsSheet = ensureSingleSheet(ss, SHEETS.HOMEROOMS);
  const homeroomByUserId = {};
  getAllRecords(homeroomsSheet).forEach(function (hr) {
    const hrUid = String(hr.User_ID || '').trim();
    const hrCls = String(hr.Class_Name || '').trim();
    if (hrUid && hrCls) {
      homeroomByUserId[hrUid] = hrCls;
    }
  });

  const isAdminUser = userRoles.indexOf('admin') !== -1;
  const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
  const allUsersRaw = getAllRecords(usersSheet);
  const userDeptsById = {};
  const visibleUsers = allUsersRaw.map(function (u) {
    const uid = String(u.User_ID || '');
    const dept = String(u.Department || '');
    userDeptsById[uid] = dept;
    const item = {
      user_id: uid,
      full_name: String(u.Full_Name || ''),
      department: dept,
      stage: String(u.Stage || ''),
      homeroom_class: homeroomByUserId[uid] || '',
      roles: parseRoles(u.Roles),
      status: String(u.Status || '')
    };
    if (canViewLogins) {
      item.login = String(u.Login || '');
    }
    if (isAdminUser) {
      item.pin_plain = String(u.PIN_Plain || '').trim();
    }
    return item;
  });

  // Мероприятия: с учётом ролей, кафедры заведующего, звена (Scope), напарника (Assistant_ID) и завершённых проектов
  const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
  const allEventRecords = getAllRecords(eventsSheet).map(formatEventRecord);
  const filteredEvents = filterVisibleEventsForUser(allEventRecords, user, userRoles, userDeptsById);
  const visibleEvents = attachPhotoReportsToEvents(ss, filteredEvents);

  // Справочник классов (без списка учеников)
  const classesSheet = ensureSingleSheet(ss, SHEETS.CLASSES);
  const visibleClasses = getAllRecords(classesSheet).map(formatClassRecord);

  // Пользовательские выходные и праздничные дни
  const holidaysSheet = ensureSingleSheet(ss, SHEETS.HOLIDAYS);
  const visibleHolidays = getAllRecords(holidaysSheet)
    .map(formatHolidayRecord)
    .filter(function (h) { return !!h.date; });

  return {
    ok: true,
    code: 200,
    data: {
      expires_at: authResult.session.Expires_At,
      user: formatPublicUser(user),
      events: visibleEvents,
      users: visibleUsers,
      classes: visibleClasses,
      holidays: visibleHolidays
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

// === Контроль прав доступа (RBAC) ===

/**
 * Проверяет session_token и наличие хотя бы одной разрешённой роли у активного пользователя.
 * При отказе в доступе (403) фиксирует инцидент в Audit_Log.
 * @param {Object} payload
 * @param {Array<string>} allowedRoles
 * @param {string} actionName
 * @returns {{ok: boolean, code?: number, error?: string, user?: Object, roles?: Array<string>}}
 */
function requireAuthorizedUser(payload, allowedRoles, actionName) {
  const token = extractToken(payload);
  if (!token) {
    return { ok: false, code: 401, error: 'Токен сессии отсутствует.' };
  }

  const authResult = authenticateSession(token);
  if (!authResult.ok) {
    return authResult;
  }

  const user = authResult.user;
  const userRoles = parseRoles(user.Roles);
  const hasAccess = userRoles.some(function (role) {
    return allowedRoles.indexOf(role) !== -1;
  });

  if (!hasAccess) {
    const lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
    try {
      const ss = getCoreSpreadsheet();
      writeAuditLog(
        ss,
        String(user.User_ID),
        String(user.Roles || 'NONE'),
        'ACCESS_DENIED',
        'Попытка вызова "' + actionName + '" без необходимых прав'
      );
    } finally {
      lock.releaseLock();
    }
    return { ok: false, code: 403, error: 'Доступ запрещён: недостаточно прав.' };
  }

  return {
    ok: true,
    user: user,
    roles: userRoles
  };
}

// === Административное управление сотрудниками (Users) ===

/**
 * Возвращает список всех сотрудников без конфиденциальных полей
 * (PIN_Hash, Failed_Attempts, Locked_Until исключены).
 * @param {Object} payload
 * @returns {Object}
 */
function handleGetUsers(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'getUsers');
  if (!auth.ok) {
    return auth;
  }

  const ss = getCoreSpreadsheet();
  const usersSheet = getSheetOrThrow(ss, SHEETS.USERS);
  const records = getAllRecords(usersSheet);

  const users = records.map(function (u) {
    return {
      user_id: String(u.User_ID || ''),
      full_name: String(u.Full_Name || ''),
      department: String(u.Department || ''),
      stage: String(u.Stage || ''),
      login: String(u.Login || ''),
      roles: parseRoles(u.Roles),
      status: String(u.Status || '')
    };
  });

  return { ok: true, code: 200, data: { users: users } };
}

/**
 * Создаёт нового сотрудника в листе Users с хешированием PIN-кода.
 * @param {Object} payload
 * @returns {Object}
 */
function handleAddUser(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'addUser');
  if (!auth.ok) {
    return auth;
  }

  const login = String(payload.login || '').trim();
  const fullName = String(payload.fullName || payload.full_name || '').trim();
  const department = String(payload.department || '').trim();
  const stage = String(payload.stage || 'Общая').trim();
  const roleInput = payload.role !== undefined ? payload.role : payload.roles;
  const pin = String(payload.pin || '').trim();

  if (!login || !fullName || !roleInput || !pin) {
    return { ok: false, code: 400, error: 'Заполните обязательные поля: login, fullName, role, pin.' };
  }

  const normalizedRoles = normalizeAndValidateRoles(roleInput);
  if (!normalizedRoles.ok) {
    return { ok: false, code: 400, error: normalizedRoles.error };
  }
  if (normalizedRoles.roles.indexOf('admin') !== -1) {
    return { ok: false, code: 403, error: 'Назначение роли admin через интерфейс запрещено.' };
  }

  const pinCheck = validatePinForRoles(pin, normalizedRoles.roles);
  if (!pinCheck.ok) {
    return { ok: false, code: 400, error: pinCheck.error };
  }

  const salt = getRequiredProperty(PROP_KEYS.SALT);
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);

    const existing = findRecordByField(usersSheet, 'Login', login, true);
    if (existing) {
      return { ok: false, code: 409, error: 'Пользователь с таким логином уже существует.' };
    }

    const allUsers = getAllRecords(usersSheet);
    const newUserId = generateNextPrefixedId(allUsers, 'User_ID', 'USR-', 3);
    const pinHash = hashPin(pin, salt);
    const rolesStr = normalizedRoles.roles.join(',');

    appendRowSafe(usersSheet, [
      newUserId,
      fullName,
      department,
      stage,
      login,
      pinHash,
      rolesStr,
      'Active',
      0,
      '',
      pin
    ]);

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'USER_CREATE',
      'Создан сотрудник ' + newUserId + ' (' + login + ', роли: ' + rolesStr + ')'
    );

    return {
      ok: true,
      code: 201,
      data: {
        user: {
          user_id: newUserId,
          full_name: fullName,
          department: department,
          stage: stage,
          login: login,
          roles: normalizedRoles.roles,
          status: 'Active'
        }
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Обновляет ФИО, роль, кафедру и статус сотрудника.
 * При переводе в Blocked/Archived немедленно удаляет все активные сессии пользователя.
 * @param {Object} payload
 * @returns {Object}
 */
function handleUpdateUser(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'updateUser');
  if (!auth.ok) {
    return auth;
  }

  const identifier = String(payload.user_id || payload.userId || payload.login || '').trim();
  if (!identifier) {
    return { ok: false, code: 400, error: 'Укажите user_id или login сотрудника.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const targetRecord = findUserByIdOrLogin(usersSheet, identifier);

    if (!targetRecord) {
      return { ok: false, code: 404, error: 'Сотрудник не найден.' };
    }

    const targetUserId = String(targetRecord.data.User_ID);
    const updates = {};

    const fullName = payload.fullName !== undefined ? payload.fullName : payload.full_name;
    if (fullName !== undefined) {
      const cleanName = String(fullName).trim();
      if (!cleanName) {
        return { ok: false, code: 400, error: 'ФИО не может быть пустым.' };
      }
      updates.Full_Name = cleanName;
    }

    if (payload.department !== undefined) {
      updates.Department = String(payload.department).trim();
    }

    if (payload.stage !== undefined) {
      updates.Stage = String(payload.stage).trim();
    }

    const roleInput = payload.role !== undefined ? payload.role : payload.roles;
    if (roleInput !== undefined) {
      const normalizedRoles = normalizeAndValidateRoles(roleInput);
      if (!normalizedRoles.ok) {
        return { ok: false, code: 400, error: normalizedRoles.error };
      }
      const existingRoles = parseRoles(targetRecord.data.Roles);
      if (normalizedRoles.roles.indexOf('admin') !== -1 && existingRoles.indexOf('admin') === -1) {
        return { ok: false, code: 403, error: 'Назначение роли admin другим сотрудникам запрещено.' };
      }
      updates.Roles = normalizedRoles.roles.join(',');
    }

    let isBlocking = false;
    if (payload.status !== undefined) {
      const cleanStatus = String(payload.status).trim();
      if (CONFIG.ALLOWED_USER_STATUSES.indexOf(cleanStatus) === -1) {
        return { ok: false, code: 400, error: 'Недопустимый статус пользователя.' };
      }
      updates.Status = cleanStatus;
      if (cleanStatus === 'Blocked' || cleanStatus === 'Archived') {
        isBlocking = true;
      } else if (cleanStatus === 'Active') {
        updates.Failed_Attempts = 0;
        updates.Locked_Until = '';
      }
    }

    const newPin = String(payload.newPin || payload.pin || '').trim();
    if (newPin) {
      const targetRoles = updates.Roles ? parseRoles(updates.Roles) : parseRoles(targetRecord.data.Roles);
      const pinCheck = validatePinForRoles(newPin, targetRoles, targetRecord.data.Login);
      if (!pinCheck.ok) {
        return { ok: false, code: 400, error: pinCheck.error };
      }
      const salt = getRequiredProperty(PROP_KEYS.SALT);
      updates.PIN_Hash = hashPin(newPin, salt);
      updates.PIN_Plain = newPin;
      updates.Failed_Attempts = 0;
      updates.Locked_Until = '';
      isBlocking = true;
    }

    if (Object.keys(updates).length === 0) {
      return { ok: false, code: 400, error: 'Нет полей для обновления.' };
    }

    updateRecordById(usersSheet, 'User_ID', targetUserId, updates);

    if (isBlocking) {
      const sessionsSheet = getSheetOrThrow(ss, SHEETS.SESSIONS);
      deleteUserSessions(sessionsSheet, targetUserId);
    }

    const safeUpdated = Object.assign({}, updates);
    if (safeUpdated.PIN_Hash) safeUpdated.PIN_Hash = '[UPDATED]';
    if (safeUpdated.PIN_Plain) safeUpdated.PIN_Plain = '[UPDATED]';

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'USER_UPDATE',
      'Обновлён сотрудник ' + targetUserId + ': ' + Object.keys(safeUpdated).join(', ')
    );

    return { ok: true, code: 200, data: { user_id: targetUserId, updated: safeUpdated } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Пакетное добавление сотрудников одним вызовом setValues() (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleBulkCreateUsers(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'bulkCreateUsers');
  if (!auth.ok) {
    return auth;
  }

  const items = Array.isArray(payload.usersArray)
    ? payload.usersArray
    : (Array.isArray(payload.users) ? payload.users : null);

  if (!items || items.length === 0) {
    return { ok: false, code: 400, error: 'Передайте непустой массив сотрудников.' };
  }

  const salt = getRequiredProperty(PROP_KEYS.SALT);
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const existingUsers = getAllRecords(usersSheet);
    const existingLogins = {};
    existingUsers.forEach(function (u) {
      const l = String(u.Login || '').trim().toLowerCase();
      if (l) existingLogins[l] = true;
    });

    let nextNum = extractMaxIdNumber(existingUsers, 'User_ID', 'USR-') + 1;
    const rowsToInsert = [];
    const createdIds = [];
    const skipped = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i] || {};
      const login = String(item.login || '').trim();
      const fullName = String(item.fullName || item.full_name || '').trim();
      const department = String(item.department || 'Общая').trim();
      const stage = String(item.stage || 'Младшая школа').trim();
      const pin = String(item.pin || '').trim();
      const roleRes = normalizeAndValidateRoles(item.role || item.roles || 'teacher');

      if (!login || !fullName || !pin || !roleRes.ok || roleRes.roles.indexOf('admin') !== -1) {
        skipped.push(login || ('Строка ' + (i + 1)));
        continue;
      }
      if (existingLogins[login.toLowerCase()]) {
        skipped.push(login + ' (дубликат)');
        continue;
      }
      const pinCheck = validatePinForRoles(pin, roleRes.roles);
      if (!pinCheck.ok) {
        skipped.push(login + ' (' + pinCheck.error + ')');
        continue;
      }

      existingLogins[login.toLowerCase()] = true;
      const userId = 'USR-' + padNumber(nextNum, 3);
      nextNum += 1;
      createdIds.push(userId);

      const rawStatus = String(item.status || '').trim().toLowerCase();
      const userStatus = (rawStatus === 'blocked' || rawStatus === 'заблокирован')
        ? 'Blocked'
        : ((rawStatus === 'archived' || rawStatus === 'архив') ? 'Archived' : 'Active');

      rowsToInsert.push([
        userId,
        fullName,
        department,
        stage,
        login,
        hashPin(pin, salt),
        roleRes.roles.join(','),
        userStatus,
        0,
        '',
        pin
      ].map(sanitizeForSheet));
    }

    if (rowsToInsert.length > 0) {
      const startRow = Math.max(usersSheet.getLastRow() + 1, 2);
      const numCols = SHEET_HEADERS[SHEETS.USERS].length;
      usersSheet.getRange(startRow, 1, rowsToInsert.length, numCols).setValues(rowsToInsert);

      writeAuditLog(
        ss,
        String(auth.user.User_ID),
        'admin',
        'USER_BULK_CREATE',
        'Импортировано сотрудников: ' + rowsToInsert.length + ', пропущено: ' + skipped.length
      );
    }

    return {
      ok: true,
      code: 201,
      data: { count: rowsToInsert.length, skipped: skipped, user_ids: createdIds }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Мягкое удаление сотрудника (перевод в статус Archived) с защитой от удаления себя
 * и последнего активного администратора.
 * @param {Object} payload
 * @returns {Object}
 */
function handleDeleteUser(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'deleteUser');
  if (!auth.ok) {
    return auth;
  }

  const identifier = String(payload.user_id || payload.userId || payload.login || '').trim();
  if (!identifier) {
    return { ok: false, code: 400, error: 'Укажите user_id сотрудника.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const targetRecord = findUserByIdOrLogin(usersSheet, identifier);
    if (!targetRecord) {
      return { ok: false, code: 404, error: 'Сотрудник не найден.' };
    }

    const targetUserId = String(targetRecord.data.User_ID).trim();
    const currentUserId = String(auth.user.User_ID).trim();
    if (targetUserId === currentUserId) {
      return { ok: false, code: 400, error: 'Нельзя удалить собственный аккаунт.' };
    }

    const targetRoles = parseRoles(targetRecord.data.Roles);
    if (targetRoles.indexOf('admin') !== -1) {
      const allUsers = getAllRecords(usersSheet);
      const activeAdmins = allUsers.filter(function (u) {
        return String(u.Status) === 'Active' &&
          parseRoles(u.Roles).indexOf('admin') !== -1 &&
          String(u.User_ID).trim() !== targetUserId;
      });
      if (activeAdmins.length === 0) {
        return { ok: false, code: 400, error: 'Нельзя удалить последнего активного администратора.' };
      }
    }

    updateRecordById(usersSheet, 'User_ID', targetUserId, { Status: 'Archived' });
    const sessionsSheet = getSheetOrThrow(ss, SHEETS.SESSIONS);
    deleteUserSessions(sessionsSheet, targetUserId);

    writeAuditLog(
      ss,
      currentUserId,
      'admin',
      'USER_ARCHIVE',
      'Сотрудник ' + targetUserId + ' (' + targetRecord.data.Full_Name + ') переведён в Archived'
    );

    return { ok: true, code: 200, data: { user_id: targetUserId, archived: true } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Сбрасывает PIN-код сотрудника, снимает блокировку и завершает его старые сессии.
 * @param {Object} payload
 * @returns {Object}
 */
function handleResetUserPin(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'resetUserPin');
  if (!auth.ok) {
    return auth;
  }

  const identifier = String(payload.user_id || payload.userId || payload.login || '').trim();
  const newPin = String(payload.newPin || payload.new_pin || payload.pin || '').trim();

  if (!identifier || !newPin) {
    return { ok: false, code: 400, error: 'Укажите сотрудника (user_id/login) и новый PIN-код.' };
  }

  const salt = getRequiredProperty(PROP_KEYS.SALT);
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const targetRecord = findUserByIdOrLogin(usersSheet, identifier);

    if (!targetRecord) {
      return { ok: false, code: 404, error: 'Сотрудник не найден.' };
    }

    const targetRoles = parseRoles(targetRecord.data.Roles);
    const pinCheck = validatePinForRoles(newPin, targetRoles, targetRecord.data.Login);
    if (!pinCheck.ok) {
      return { ok: false, code: 400, error: pinCheck.error };
    }

    const targetUserId = String(targetRecord.data.User_ID);
    const newPinHash = hashPin(newPin, salt);

    updateRecordById(usersSheet, 'User_ID', targetUserId, {
      PIN_Hash: newPinHash,
      PIN_Plain: newPin,
      Failed_Attempts: 0,
      Locked_Until: ''
    });

    const sessionsSheet = getSheetOrThrow(ss, SHEETS.SESSIONS);
    deleteUserSessions(sessionsSheet, targetUserId);

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'PIN_RESET',
      'Сброшен PIN и завершены сессии сотрудника ' + targetUserId
    );

    return { ok: true, code: 200, data: { user_id: targetUserId, message: 'PIN-код успешно сброшен.' } };
  } finally {
    lock.releaseLock();
  }
}

// === Управление планом мероприятий (Events_Plan) ===

/**
 * Возвращает список мероприятий с фильтрацией по роли.
 * admin, monitor, monitoring и director видят всё; teacher — только свои записи.
 * @param {Object} payload
 * @returns {Object}
 */
function handleGetEvents(payload) {
  const allowedRoles = ['admin', 'director', 'org_admin', 'dept_head', 'monitor', 'monitoring', 'teacher'];
  const auth = requireAuthorizedUser(payload, allowedRoles, 'getEvents');
  if (!auth.ok) {
    return auth;
  }

  const ss = getCoreSpreadsheet();
  const userDeptsById = {};
  if (auth.roles.indexOf('dept_head') !== -1) {
    const usersSheet = getSheetOrThrow(ss, SHEETS.USERS);
    getAllRecords(usersSheet).forEach(function (u) {
      userDeptsById[String(u.User_ID || '')] = String(u.Department || '');
    });
  }

  const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
  const allEvents = getAllRecords(eventsSheet).map(formatEventRecord);
  const visible = filterVisibleEventsForUser(allEvents, auth.user, auth.roles, userDeptsById);

  const events = attachPhotoReportsToEvents(ss, visible);
  return { ok: true, code: 200, data: { events: events } };
}

/**
 * Создаёт одно мероприятие в листе Events_Plan с ID формата EVT-XXXX.
 * Учитывает права по категориям (school -> admin/org_admin, project -> admin, class -> teacher/dept_head/admin/org_admin)
 * и жёсткую блокировку дат общешкольными мероприятиями.
 * @param {Object} payload
 * @returns {Object}
 */
function handleAddEvent(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'addEvent');
  if (!auth.ok) {
    if (auth.code === 403) {
      return { ok: false, code: 403, error: 'Access denied: only admin can modify events' };
    }
    return auth;
  }

  const input = extractEventInput(payload);
  const validation = validateEventInput(input);
  if (!validation.ok) {
    return { ok: false, code: 400, error: validation.error };
  }

  const cat = normalizeCategory(input.category);
  const isAdmin = auth.roles.indexOf('admin') !== -1;
  const isOrgAdmin = auth.roles.indexOf('org_admin') !== -1;

  if (cat === 'school' && !isAdmin && !isOrgAdmin) {
    return { ok: false, code: 403, error: 'Создавать школьные мероприятия могут только admin и org_admin.' };
  }
  if (cat === 'project' && !isAdmin) {
    return { ok: false, code: 403, error: 'Создавать проектные работы может только администратор.' };
  }

  // Если создаёт обычный учитель (не admin/org_admin), принудительно ставим его ответственным
  if (!isAdmin && !isOrgAdmin) {
    input.responsible_id = String(auth.user.User_ID);
  }
  input.category = cat;

  const respCheck = String(input.responsible_id || input.responsible || '').trim();
  const asstCheck = String(input.assistant_id || '').trim();
  if (respCheck && asstCheck && respCheck === asstCheck) {
    return { ok: false, code: 400, error: 'Ответственный и учитель-помощник не могут быть одним и тем же сотрудником.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
    const allEvents = getAllRecords(eventsSheet).map(formatEventRecord);

    const projectType = cat === 'project' ? (String(input.project_type || 'short').trim() === 'long' ? 'long' : 'short') : '';
    const targetDate = String(input.date || input.start_date || input.due_date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      const parsedUtc = new Date(targetDate + 'T12:00:00Z');
      if (parsedUtc.getUTCDay() === 0) {
        return {
          ok: false,
          code: 409,
          error: 'Воскресенье (' + targetDate + ') — выходной день. Создание мероприятий заблокировано.'
        };
      }
    }
    const holidayConflict = findHolidayByDate(ss, targetDate);
    if (holidayConflict) {
      return {
        ok: false,
        code: 409,
        error: 'Дата ' + targetDate + ' назначена выходным днём («' + holidayConflict.title + '»). Создание мероприятий заблокировано.'
      };
    }

    const shouldCheckDateLock = cat === 'class' || (cat === 'project' && projectType === 'short');

    if (shouldCheckDateLock) {
      const targetScope = resolveEventTargetScope(ss, input);
      const conflict = findBlockingSchoolEvent(allEvents, targetDate, targetScope);
      if (conflict) {
        return {
          ok: false,
          code: 409,
          error: 'Дата ' + targetDate + ' занята общешкольным мероприятием «' + conflict.short_title + '».'
        };
      }
    }

    const newEventId = generateNextPrefixedId(allEvents, 'event_id', 'EVT-', 4);
    const nowTs = formatTimestamp(new Date());
    const row = buildEventRow(input, newEventId, nowTs);
    appendRowSafe(eventsSheet, row);

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      auth.roles.join(','),
      'EVENT_CREATE',
      'Создано мероприятие ' + newEventId + ' (' + cat + '): ' + row[6]
    );

    return {
      ok: true,
      code: 201,
      data: { event_id: newEventId }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Массовое добавление мероприятий одним пакетным вызовом setValues().
 * @param {Object} payload
 * @returns {Object}
 */
function handleBulkAddEvents(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'bulkAddEvents');
  if (!auth.ok) {
    if (auth.code === 403) {
      return { ok: false, code: 403, error: 'Access denied: only admin can modify events' };
    }
    return auth;
  }

  const items = Array.isArray(payload.events)
    ? payload.events
    : (Array.isArray(payload.items) ? payload.items : null);

  return executeBulkCreateEvents(auth, items);
}

/**
 * Обработчик action: 'bulkCreateEvents' (пакетный импорт из Excel только для роли admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleBulkCreateEvents(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'bulkCreateEvents');
  if (!auth.ok) {
    if (auth.code === 403) {
      return { ok: false, code: 403, error: 'Access denied: only admin can modify events' };
    }
    return auth;
  }

  const items = Array.isArray(payload.eventsArray)
    ? payload.eventsArray
    : (Array.isArray(payload.events) ? payload.events : null);

  return executeBulkCreateEvents(auth, items);
}

/**
 * Записывает массив мероприятий в Events_Plan одним пакетным вызовом setValues().
 * @param {Array<Object>} eventsArray
 * @returns {Object}
 */
function bulkCreateEvents(eventsArray) {
  const ss = getCoreSpreadsheet();
  const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
  const allEvents = getAllRecords(eventsSheet);
  const nowTs = formatTimestamp(new Date());

  let nextNumber = extractMaxIdNumber(allEvents, 'Event_ID', 'EVT-') + 1;
  const createdIds = [];
  const rowsToInsert = eventsArray.map(function (item) {
    const eventId = 'EVT-' + padNumber(nextNumber, 4);
    nextNumber += 1;
    createdIds.push(eventId);
    return buildEventRow(item, eventId, nowTs).map(sanitizeForSheet);
  });

  const startRow = Math.max(eventsSheet.getLastRow() + 1, 2);
  const numCols = SHEET_HEADERS[SHEETS.EVENTS_PLAN].length;
  eventsSheet.getRange(startRow, 1, rowsToInsert.length, numCols).setValues(rowsToInsert);

  return { count: rowsToInsert.length, event_ids: createdIds, ss: ss };
}

function executeBulkCreateEvents(auth, items) {
  if (!items || items.length === 0) {
    return { ok: false, code: 400, error: 'Передайте непустой массив мероприятий.' };
  }

  for (let i = 0; i < items.length; i++) {
    if (!items[i] || typeof items[i] !== 'object') {
      return { ok: false, code: 400, error: 'Элемент #' + (i + 1) + ' должен быть объектом.' };
    }
    const validation = validateEventInput(items[i]);
    if (!validation.ok) {
      return { ok: false, code: 400, error: 'Ошибка в элементе #' + (i + 1) + ': ' + validation.error };
    }
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const result = bulkCreateEvents(items);
    writeAuditLog(
      result.ss,
      String(auth.user.User_ID),
      auth.roles.join(','),
      'EVENT_BULK_CREATE',
      'Пакетно добавлено мероприятий: ' + result.count + ' (' + result.event_ids[0] + ' .. ' + result.event_ids[result.event_ids.length - 1] + ')'
    );

    return {
      ok: true,
      code: 201,
      data: { count: result.count, event_ids: result.event_ids }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Обновляет поля существующего мероприятия строго по Event_ID.
 * При изменении даты сохраняет прежнюю дату в Original_Date (если ещё не заполнена).
 * @param {Object} payload
 * @returns {Object}
 */
function handleUpdateEvent(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'updateEvent');
  if (!auth.ok) {
    if (auth.code === 403) {
      return { ok: false, code: 403, error: 'Access denied: only admin can modify events' };
    }
    return auth;
  }

  const input = extractEventInput(payload);
  const eventId = String(payload.event_id || payload.id || input.event_id || input.id || '').trim();
  if (!eventId) {
    return { ok: false, code: 400, error: 'Укажите event_id мероприятия.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const eventsSheet = getSheetOrThrow(ss, SHEETS.EVENTS_PLAN);
    const existingRecord = findRecordByField(eventsSheet, 'Event_ID', eventId, false);

    if (!existingRecord) {
      return { ok: false, code: 404, error: 'Мероприятие с таким ID не найдено.' };
    }

    const existing = existingRecord.data;
    const updates = {};

    const newDate = input.date !== undefined ? input.date : input.due_date;
    if (newDate !== undefined) {
      const cleanDate = String(newDate).trim();
      const oldDate = formatCellDate(existing.Date);
      if (cleanDate !== oldDate && !existing.Original_Date && oldDate) {
        updates.Original_Date = oldDate;
      }
      updates.Date = cleanDate;
    }

    if (input.stage !== undefined) {
      updates.Stage = String(input.stage).trim();
    }
    if (input.department !== undefined) {
      updates.Department = String(input.department).trim();
    }
    const responsible = input.responsible_id !== undefined ? input.responsible_id : input.responsible;
    if (responsible !== undefined) {
      updates.Responsible_ID = String(responsible).trim();
    }
    const shortTitle = input.short_title !== undefined ? input.short_title : (input.title !== undefined ? input.title : input.topic);
    if (shortTitle !== undefined) {
      const cleanTitle = String(shortTitle).trim();
      if (!cleanTitle) {
        return { ok: false, code: 400, error: 'Название мероприятия не может быть пустым.' };
      }
      updates.Short_Title = cleanTitle;
    }
    const fullDesc = input.full_description !== undefined ? input.full_description : input.description;
    if (fullDesc !== undefined) {
      updates.Full_Description = String(fullDesc).trim();
    }
    if (input.category !== undefined) {
      updates.Category = normalizeCategory(input.category);
    }
    if (input.scope !== undefined) {
      updates.Scope = normalizeScope(input.scope);
    }
    if (input.class_id !== undefined) {
      updates.Class_ID = String(input.class_id).trim();
    }
    if (input.class_name !== undefined) {
      updates.Class_Name = String(input.class_name).trim();
    }
    if (input.assistant_id !== undefined) {
      updates.Assistant_ID = String(input.assistant_id).trim();
    }
    if (input.project_type !== undefined) {
      updates.Project_Type = String(input.project_type).trim();
    }
    if (input.start_date !== undefined) {
      updates.Start_Date = String(input.start_date).trim();
    }
    if (input.end_date !== undefined) {
      updates.End_Date = String(input.end_date).trim();
    }
    if (input.prep_dates !== undefined) {
      updates.Prep_Dates_JSON = JSON.stringify(Array.isArray(input.prep_dates) ? input.prep_dates : []);
    }
    if (input.progress !== undefined) {
      updates.Progress = Number(input.progress) || 0;
    }
    if (input.status !== undefined) {
      updates.Status = String(input.status).trim();
    }
    if (input.admin_comment !== undefined) {
      updates.Admin_Comment = String(input.admin_comment).trim();
    }

    if (Object.keys(updates).length === 0) {
      return { ok: false, code: 400, error: 'Нет полей для обновления.' };
    }

    const finalResp = updates.Responsible_ID !== undefined
      ? updates.Responsible_ID
      : String(existing.Responsible_ID || '').trim();
    const finalAsst = updates.Assistant_ID !== undefined
      ? updates.Assistant_ID
      : String(existing.Assistant_ID || '').trim();
    if (finalResp && finalAsst && finalResp === finalAsst) {
      return { ok: false, code: 400, error: 'Ответственный и учитель-помощник не могут быть одним и тем же сотрудником.' };
    }

    updates.Updated_At = formatTimestamp(new Date());
    updateRecordById(eventsSheet, 'Event_ID', eventId, updates);

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'EVENT_UPDATE',
      'Обновлено мероприятие ' + eventId + ': ' + Object.keys(updates).join(', ')
    );

    return { ok: true, code: 200, data: { event_id: eventId, updated: updates } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Удаляет мероприятие из Events_Plan строго по Event_ID с записью в Audit_Log.
 * Доступно ТОЛЬКО роли admin.
 * @param {Object} payload
 * @returns {Object}
 */
function handleDeleteEvent(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'deleteEvent');
  if (!auth.ok) {
    if (auth.code === 403) {
      return { ok: false, code: 403, error: 'Access denied: only admin can modify events' };
    }
    return auth;
  }

  const eventId = String(payload.event_id || payload.id || '').trim();
  if (!eventId) {
    return { ok: false, code: 400, error: 'Укажите event_id мероприятия.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const eventsSheet = getSheetOrThrow(ss, SHEETS.EVENTS_PLAN);
    const deleted = deleteRecordById(eventsSheet, 'Event_ID', eventId);

    if (!deleted) {
      return { ok: false, code: 404, error: 'Мероприятие с таким ID не найдено.' };
    }

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'EVENT_DELETE',
      'Удалено мероприятие ' + eventId
    );

    return { ok: true, code: 200, data: { event_id: eventId, deleted: true } };
  } finally {
    lock.releaseLock();
  }
}

// === Загрузка фотоотчётов (Photo_Reports + Google Drive) ===

/**
 * Принимает массив сжатых фотографий, сохраняет их в иерархии папок Google Drive,
 * записывает отчёт в Photo_Reports и обновляет статус мероприятия на «На проверке».
 * @param {Object} payload
 * @returns {Object}
 */
function handleUploadPhotoReport(payload) {
  const auth = requireAuthorizedUser(payload, CONFIG.ALLOWED_ROLES, 'uploadPhotoReport');
  if (!auth.ok) {
    return auth;
  }

  const eventId = String(payload.event_id || payload.eventId || '').trim();
  const note = String(payload.note || '').trim();
  const photos = Array.isArray(payload.photos) ? payload.photos : [];

  if (!eventId) {
    return { ok: false, code: 400, error: 'Не указан ID мероприятия.' };
  }
  if (photos.length === 0 || photos.length > CONFIG.MAX_PHOTO_COUNT) {
    return {
      ok: false,
      code: 400,
      error: 'Количество фотографий должно быть от 1 до ' + CONFIG.MAX_PHOTO_COUNT + '.'
    };
  }

  // Предварительная валидация MIME-типа и размера до обращения к таблице и Drive
  const preparedBlobs = [];
  for (let i = 0; i < photos.length; i++) {
    const item = photos[i];
    if (!item || typeof item !== 'object') {
      return { ok: false, code: 400, error: 'Некорректные данные файла #' + (i + 1) + '.' };
    }

    const mimeType = String(item.mimeType || item.mime_type || '').trim().toLowerCase();
    if (CONFIG.ALLOWED_PHOTO_MIMES.indexOf(mimeType) === -1) {
      return {
        ok: false,
        code: 400,
        error: 'Недопустимый формат файла #' + (i + 1) + '. Разрешены только JPEG, PNG, WEBP.'
      };
    }

    const rawBase64 = String(item.base64 || '')
      .replace(/^data:[^;]+;base64,/, '')
      .replace(/\s+/g, '')
      .trim();
    if (!rawBase64) {
      return { ok: false, code: 400, error: 'Пустое содержимое файла #' + (i + 1) + '.' };
    }

    let bytes;
    try {
      bytes = Utilities.base64Decode(rawBase64);
    } catch (decodeErr) {
      return { ok: false, code: 400, error: 'Некорректные данные base64 в файле #' + (i + 1) + '.' };
    }

    if (bytes.length > CONFIG.MAX_PHOTO_BYTES) {
      return {
        ok: false,
        code: 400,
        error: 'Размер файла #' + (i + 1) + ' превышает 2 МБ.'
      };
    }

    const safeName = sanitizeFolderName(String(item.fileName || (eventId + '_photo_' + (i + 1) + '.jpg')));
    preparedBlobs.push(Utilities.newBlob(bytes, mimeType, safeName));
  }

  const rootFolderId = getRootDriveFolderId();
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const eventsSheet = getSheetOrThrow(ss, SHEETS.EVENTS_PLAN);
    const eventRecord = findRecordByField(eventsSheet, 'Event_ID', eventId, false);

    if (!eventRecord) {
      return { ok: false, code: 404, error: 'Мероприятие не найдено.' };
    }

    const ev = eventRecord.data;
    const currentUserId = String(auth.user.User_ID).trim();
    const isAdmin = auth.roles.indexOf('admin') !== -1;
    const isOwner = String(ev.Responsible_ID || '').trim() === currentUserId;
    const isAssistant = String(ev.Assistant_ID || '').trim() === currentUserId;

    if (isAssistant && !isOwner && !isAdmin) {
      return { ok: false, code: 403, error: 'Учитель-помощник не может загружать фотоотчёт.' };
    }

    if (!isOwner && !isAdmin && auth.roles.indexOf('org_admin') === -1) {
      writeAuditLog(
        ss,
        currentUserId,
        auth.roles.join(','),
        'ACCESS_DENIED',
        'Попытка загрузки фотоотчёта к чужому мероприятию ' + eventId
      );
      return { ok: false, code: 403, error: 'Вы можете загружать фотоотчёт только по своим мероприятиям.' };
    }

    const allowedStatuses = ['pending', 'в плане', 'в работе', 'отклонено', 'перенесено', 'на проверке'];
    const currentStatusLow = String(ev.Status || 'Pending').trim().toLowerCase();
    if (allowedStatuses.indexOf(currentStatusLow) === -1) {
      return {
        ok: false,
        code: 400,
        error: 'Загрузка фотоотчёта недоступна для текущего статуса мероприятия (' + ev.Status + ').'
      };
    }

    // Плоская структура NGS_Photo_Reports: только 3 папки по направлениям (ID кэшируются в PropertiesService)
    const reportsRoot = getOrCreateReportsRootFolder(rootFolderId);
    const targetFolder = resolveDirectionFolder(reportsRoot, ev.Category);
    const datePrefix = formatCellDate(ev.Date) || Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
    const teacherLastName = String(auth.user.Full_Name || currentUserId).trim().split(/\s+/)[0] || currentUserId;
    const classLabel = extractClassLabelForFilename(ev);

    const savedFileIds = [];
    const savedFileUrls = [];
    const downloadUrls = [];
    preparedBlobs.forEach(function (blob, index) {
      const fileName = buildPhotoFileName(datePrefix, classLabel, ev.Short_Title, teacherLastName, index + 1);
      blob.setName(fileName);
      const file = targetFolder.createFile(blob);
      try {
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      } catch (shareErr) {
        Logger.log('Предупреждение setSharing для ' + file.getId() + ': ' + shareErr.message);
      }
      const fId = file.getId();
      savedFileIds.push(fId);
      savedFileUrls.push('https://lh3.googleusercontent.com/d/' + fId + '=w1200');
      downloadUrls.push('https://drive.google.com/uc?export=download&id=' + fId);
    });

    const reportsSheet = getSheetOrThrow(ss, SHEETS.PHOTO_REPORTS);
    if (reportsSheet.getLastRow() === 0) {
      const repHeaders = SHEET_HEADERS[SHEETS.PHOTO_REPORTS];
      reportsSheet.getRange(1, 1, 1, repHeaders.length).setValues([repHeaders]);
      reportsSheet.setFrozenRows(1);
    }
    const allReports = getAllRecords(reportsSheet);
    const reportId = generateNextPrefixedId(allReports, 'Report_ID', 'REP-', 4);
    const nowTs = formatTimestamp(new Date());
    const prepDate = String(payload.prep_date || '').trim();
    const isLongPrepStep = normalizeCategory(ev.Category) === 'project' &&
      String(ev.Project_Type || '').trim() === 'long' &&
      Boolean(prepDate);

    appendRowSafe(reportsSheet, [
      reportId,
      eventId,
      currentUserId,
      nowTs,
      targetFolder.getId(),
      JSON.stringify(savedFileIds),
      note,
      'Подтверждено',
      ''
    ]);

    let finalStatus = 'completed';
    let finalProgress = 100;

    if (isLongPrepStep) {
      const prepResult = markPrepStepInJson(ev.Prep_Dates_JSON, prepDate, true, savedFileIds);
      finalStatus = String(ev.Status || 'В работе');
      finalProgress = prepResult.progress;
      updateRecordById(eventsSheet, 'Event_ID', eventId, {
        Prep_Dates_JSON: prepResult.json,
        Progress: finalProgress,
        Status: finalStatus === 'Pending' ? 'В работе' : finalStatus,
        Updated_At: nowTs
      });
    } else {
      updateRecordById(eventsSheet, 'Event_ID', eventId, {
        Status: 'completed',
        Progress: 100,
        Updated_At: nowTs
      });
    }

    writeAuditLog(
      ss,
      currentUserId,
      auth.roles.join(','),
      'PHOTO_UPLOAD',
      'Загружен фотоотчёт ' + reportId + ' для ' + eventId + ' (' + savedFileIds.length + ' фото)'
    );

    return {
      ok: true,
      code: 201,
      data: {
        report_id: reportId,
        event_id: eventId,
        status: finalStatus,
        progress: finalProgress,
        folder_id: targetFolder.getId(),
        file_ids: savedFileIds,
        file_urls: savedFileUrls,
        download_urls: downloadUrls
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Возвращает ID корневой папки Google Drive из PropertiesService
 * (поддерживает оба ключа: ROOT_DRIVE_FOLDER_ID и DRIVE_FOLDER_ID).
 * @returns {string}
 */
function getRootDriveFolderId() {
  const props = PropertiesService.getScriptProperties();
  const folderId = props.getProperty(PROP_KEYS.ROOT_DRIVE_FOLDER_ID) || props.getProperty('DRIVE_FOLDER_ID');
  if (!folderId) {
    throw new Error('Не настроено свойство скрипта: ROOT_DRIVE_FOLDER_ID / DRIVE_FOLDER_ID');
  }
  return folderId;
}

/**
 * Удаляет загруженный фотоотчёт мероприятия и возвращает статус мероприятия в Pending (Запланировано).
 * Доступно ТОЛЬКО роли admin.
 * @param {Object} payload
 * @returns {Object}
 */
function handleDeletePhotoReport(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'deletePhotoReport');
  if (!auth.ok) {
    return auth;
  }

  const eventId = String(payload.event_id || payload.id || '').trim();
  if (!eventId) {
    return { ok: false, code: 400, error: 'Укажите event_id мероприятия.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
    const eventRecord = findRecordByField(eventsSheet, 'Event_ID', eventId, false);
    if (!eventRecord) {
      return { ok: false, code: 404, error: 'Мероприятие не найдено.' };
    }

    const reportsSheet = ss.getSheetByName(SHEETS.PHOTO_REPORTS);
    if (reportsSheet && reportsSheet.getLastRow() >= 2) {
      deleteRecordById(reportsSheet, 'Event_ID', eventId);
    }

    const nowTs = formatTimestamp(new Date());
    updateRecordById(eventsSheet, 'Event_ID', eventId, {
      Status: 'Pending',
      Progress: 0,
      Updated_At: nowTs
    });

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'REPORT_DELETE',
      'Удалён фотоотчёт по мероприятию ' + eventId + ', статус возвращён в Pending'
    );

    return {
      ok: true,
      code: 200,
      data: { event_id: eventId, status: 'Pending', progress: 0 }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Возвращает папку Отчёты_NGS_2026_2027, кэшируя её ID в PropertiesService
 * для исключения лишних вызовов getFoldersByName при каждой загрузке фото.
 * @param {string} rootFolderId
 * @returns {GoogleAppsScript.Drive.Folder}
 */
function getOrCreateReportsRootFolder(rootFolderId) {
  const props = PropertiesService.getScriptProperties();
  const cachedId = props.getProperty(PROP_KEYS.REPORTS_FOLDER_ID);
  if (cachedId) {
    try {
      const existing = DriveApp.getFolderById(cachedId);
      if (!existing.isTrashed()) {
        return existing;
      }
    } catch (e) {
      // Папка недоступна или удалена — пересоздадим ниже
    }
  }

  const rootFolder = DriveApp.getFolderById(rootFolderId);
  const reportsRoot = getOrCreateSubfolder(rootFolder, CONFIG.REPORTS_ROOT_SUBFOLDER);
  props.setProperty(PROP_KEYS.REPORTS_FOLDER_ID, reportsRoot.getId());
  return reportsRoot;
}

/**
 * Возвращает существующую подпапку по имени или создаёт новую (с кэшем в ScriptCache).
 * @param {GoogleAppsScript.Drive.Folder} parentFolder
 * @param {string} name
 * @returns {GoogleAppsScript.Drive.Folder}
 */
function getOrCreateSubfolder(parentFolder, name) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'drv_' + Utilities.base64EncodeWebSafe(parentFolder.getId() + ':' + name).slice(0, 64);
  const cachedId = cache.get(cacheKey);
  if (cachedId) {
    try {
      const cachedFolder = DriveApp.getFolderById(cachedId);
      if (!cachedFolder.isTrashed()) {
        return cachedFolder;
      }
    } catch (e) {
      // Игнорируем устаревший кэш
    }
  }

  const folders = parentFolder.getFoldersByName(name);
  const folder = folders.hasNext() ? folders.next() : parentFolder.createFolder(name);
  cache.put(cacheKey, folder.getId(), 21600);
  return folder;
}

/**
 * Очищает имя папки или файла от недопустимых символов.
 * @param {string} name
 * @returns {string}
 */
function sanitizeFolderName(name) {
  return String(name || 'item')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 100) || 'item';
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
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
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
 * Проверяет частоту запросов через CacheService (100/мин для сессий, 20/мин для login).
 * @param {string} key
 * @param {number} [maxRequests]
 * @returns {boolean}
 */
function checkRateLimit(key, maxRequests) {
  const limit = Number(maxRequests) || CONFIG.RATE_LIMIT_MAX_REQUESTS;
  const cache = CacheService.getScriptCache();
  const cacheKey = 'rl_' + Utilities.base64EncodeWebSafe(String(key)).slice(0, 64);
  const currentRaw = cache.get(cacheKey);
  const count = currentRaw ? Number(currentRaw) : 0;

  if (count >= limit) {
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

// === Работа с Google Sheets (строго по ID, с экранированием и кэшированием) ===

// Кэш объекта таблицы на время выполнения одного HTTP-запроса
let cachedCoreSpreadsheet = null;

/**
 * Возвращает основную таблицу по ID из PropertiesService (с кэшированием на время запроса).
 * @returns {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getCoreSpreadsheet() {
  if (cachedCoreSpreadsheet) {
    return cachedCoreSpreadsheet;
  }
  const ssId = getRequiredProperty(PROP_KEYS.SPREADSHEET_ID);
  cachedCoreSpreadsheet = SpreadsheetApp.openById(ssId);
  return cachedCoreSpreadsheet;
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

// === Вспомогательные функции для CRUD пользователей и мероприятий ===

/**
 * Считывает все строки листа в виде массива объектов { header: value }.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @returns {Array<Object>}
 */
function getAllRecords(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return [];
  }
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const result = [];

  for (let i = 1; i < values.length; i++) {
    const isEmptyRow = values[i].every(function (cell) {
      return cell === '' || cell === null || cell === undefined;
    });
    if (isEmptyRow) {
      continue;
    }
    const rowObj = {};
    headers.forEach(function (header, idx) {
      rowObj[header] = values[i][idx];
    });
    result.push(rowObj);
  }
  return result;
}

/**
 * Ищет сотрудника сначала по User_ID, затем по Login (без учёта регистра).
 * @param {GoogleAppsScript.Spreadsheet.Sheet} usersSheet
 * @param {string} identifier
 * @returns {{data: Object, headers: Array<string>}|null}
 */
function findUserByIdOrLogin(usersSheet, identifier) {
  const byId = findRecordByField(usersSheet, 'User_ID', identifier, false);
  if (byId) {
    return byId;
  }
  return findRecordByField(usersSheet, 'Login', identifier, true);
}

/**
 * Удаляет все активные сессии указанного пользователя из листа Sessions.
 * Должна вызываться внутри LockService.getScriptLock().
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sessionsSheet
 * @param {string} userId
 */
function deleteUserSessions(sessionsSheet, userId) {
  const lastRow = sessionsSheet.getLastRow();
  if (lastRow < 2) {
    return;
  }
  const values = sessionsSheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const userIdCol = headers.indexOf('User_ID');
  if (userIdCol === -1) {
    return;
  }

  const targetId = String(userId).trim();
  for (let i = values.length - 1; i >= 1; i--) {
    if (String(values[i][userIdCol]).trim() === targetId) {
      sessionsSheet.deleteRow(i + 1);
    }
  }
}

/**
 * Нормализует и проверяет список ролей.
 * @param {string|Array<string>} roleInput
 * @returns {{ok: boolean, roles?: Array<string>, error?: string}}
 */
function normalizeAndValidateRoles(roleInput) {
  const list = Array.isArray(roleInput)
    ? roleInput.map(function (r) { return String(r).trim().toLowerCase(); }).filter(Boolean)
    : parseRoles(String(roleInput));

  if (list.length === 0) {
    return { ok: false, error: 'Укажите хотя бы одну роль пользователя.' };
  }

  for (let i = 0; i < list.length; i++) {
    if (CONFIG.ALLOWED_ROLES.indexOf(list[i]) === -1) {
      return { ok: false, error: 'Недопустимая роль: ' + list[i] };
    }
  }

  return { ok: true, roles: list };
}

/**
 * Проверяет минимальную длину PIN-кода в зависимости от ролей.
 * Для привилегированных ролей требуется минимум 6 символов.
 * @param {string} pin
 * @param {Array<string>} roles
 * @returns {{ok: boolean, error?: string}}
 */
function validatePinForRoles(pin, roles, login) {
  const cleanPin = String(pin || '').trim();
  const isAdmin = (Array.isArray(roles) && roles.indexOf('admin') !== -1) ||
    String(login || '').trim().toLowerCase() === 'admin';
  if (isAdmin) {
    if (cleanPin.length < 4 || cleanPin.length > 32) {
      return {
        ok: false,
        error: 'Пароль администратора должен содержать от 4 до 32 символов.'
      };
    }
    return { ok: true };
  }
  if (!/^\d{6}$/.test(cleanPin)) {
    return {
      ok: false,
      error: 'Для сотрудников PIN-код должен состоять ровно из 6 цифр.'
    };
  }
  return { ok: true };
}

/**
 * Вычисляет максимальный числовой суффикс ID с указанным префиксом.
 * @param {Array<Object>} records
 * @param {string} idField
 * @param {string} prefix
 * @returns {number}
 */
function extractMaxIdNumber(records, idField, prefix) {
  let maxNum = 0;
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp('^' + escapedPrefix + '(\\d+)$');

  records.forEach(function (rec) {
    const val = String(rec[idField] || '').trim();
    const match = val.match(regex);
    if (match) {
      const num = parseInt(match[1], 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  });
  return maxNum;
}

/**
 * Генерирует следующий уникальный ID вида PREFIX-0001.
 * @param {Array<Object>} records
 * @param {string} idField
 * @param {string} prefix
 * @param {number} padLength
 * @returns {string}
 */
function generateNextPrefixedId(records, idField, prefix, padLength) {
  const nextNum = extractMaxIdNumber(records, idField, prefix) + 1;
  return prefix + padNumber(nextNum, padLength);
}

/**
 * Дополняет число ведущими нулями до нужной длины.
 * @param {number} num
 * @param {number} length
 * @returns {string}
 */
function padNumber(num, length) {
  let str = String(num);
  while (str.length < length) {
    str = '0' + str;
  }
  return str;
}

/**
 * Извлекает данные мероприятия из payload (поддерживает event, event_data или корень payload).
 * @param {Object} payload
 * @returns {Object}
 */
function extractEventInput(payload) {
  if (payload.event && typeof payload.event === 'object') {
    return payload.event;
  }
  if (payload.event_data && typeof payload.event_data === 'object') {
    return payload.event_data;
  }
  return payload;
}

/**
 * Проверяет обязательные поля мероприятия.
 * @param {Object} input
 * @returns {{ok: boolean, error?: string}}
 */
function validateEventInput(input) {
  const title = String(input.short_title || input.title || input.topic || '').trim();
  if (!title) {
    return { ok: false, error: 'Не указана тема/название мероприятия.' };
  }
  return { ok: true };
}

/**
 * Собирает массив значений строки для листа Events_Plan в порядке заголовков.
 * @param {Object} input
 * @param {string} eventId
 * @param {string} nowTs
 * @returns {Array<*>}
 */
function buildEventRow(input, eventId, nowTs) {
  const catVal = normalizeCategory(input.category);
  const dateVal = String(input.date || input.start_date || input.due_date || '').trim();
  const stageVal = String(input.stage || input.class_name || 'Общешкольная').trim();
  const deptVal = String(input.department || '').trim();
  const respVal = String(input.responsible_id || input.responsible || '').trim();
  const titleVal = String(input.short_title || input.title || input.topic || '').trim();
  const descVal = String(input.full_description || input.description || '').trim();
  const statusVal = String(input.status || 'Pending').trim();
  const commentVal = String(input.admin_comment || '').trim();

  const scopeVal = catVal === 'school' ? normalizeScope(input.scope || 'all') : String(input.scope || '').trim();
  const classIdVal = String(input.class_id || '').trim();
  const classNameVal = String(input.class_name || '').trim();
  const assistantIdVal = String(input.assistant_id || '').trim();
  const projectTypeVal = catVal === 'project'
    ? (String(input.project_type || 'short').trim() === 'long' ? 'long' : 'short')
    : '';
  const startDateVal = String(input.start_date || dateVal).trim();
  const endDateVal = String(input.end_date || dateVal).trim();

  let prepDatesJson = '[]';
  if (Array.isArray(input.prep_dates)) {
    const normalizedSteps = input.prep_dates.map(function (step) {
      if (typeof step === 'string') {
        return { date: step.trim(), done: false, photos: [] };
      }
      return {
        date: String((step && step.date) || '').trim(),
        done: Boolean(step && step.done),
        photos: Array.isArray(step && step.photos) ? step.photos : []
      };
    }).filter(function (s) { return Boolean(s.date); });
    prepDatesJson = JSON.stringify(normalizedSteps);
  } else if (typeof input.prep_dates_json === 'string' && input.prep_dates_json.trim()) {
    prepDatesJson = input.prep_dates_json.trim();
  }

  const progressVal = Number(input.progress) || 0;

  return [
    eventId,
    dateVal,
    '',
    stageVal,
    deptVal,
    respVal,
    titleVal,
    descVal,
    catVal,
    statusVal,
    commentVal,
    nowTs,
    scopeVal,
    classIdVal,
    classNameVal,
    assistantIdVal,
    projectTypeVal,
    startDateVal,
    endDateVal,
    prepDatesJson,
    progressVal
  ];
}

/**
 * Форматирует запись из Events_Plan для ответа API (с обратной совместимостью).
 * @param {Object} ev
 * @returns {Object}
 */
function formatEventRecord(ev) {
  let prepDates = [];
  try {
    const parsed = JSON.parse(String(ev.Prep_Dates_JSON || '[]'));
    if (Array.isArray(parsed)) {
      prepDates = parsed;
    }
  } catch (e) {
    prepDates = [];
  }

  const dateStr = formatCellDate(ev.Date);
  const startDateStr = formatCellDate(ev.Start_Date) || dateStr;
  const endDateStr = formatCellDate(ev.End_Date) || dateStr;
  const catNorm = normalizeCategory(ev.Category);
  const statusStr = String(ev.Status || 'Pending');
  let progressVal = Number(ev.Progress);
  if (isNaN(progressVal)) {
    const lowStatus = statusStr.trim().toLowerCase();
    progressVal = (lowStatus === 'completed' || lowStatus === 'выполнено' || lowStatus === 'done') ? 100 : 0;
  }

  return {
    event_id: String(ev.Event_ID || ''),
    date: dateStr,
    original_date: formatCellDate(ev.Original_Date),
    stage: String(ev.Stage || ''),
    department: String(ev.Department || ''),
    responsible_id: String(ev.Responsible_ID || ''),
    short_title: String(ev.Short_Title || ''),
    full_description: String(ev.Full_Description || ''),
    category: catNorm,
    status: statusStr,
    admin_comment: String(ev.Admin_Comment || ''),
    updated_at: String(ev.Updated_At || ''),
    scope: String(ev.Scope || ''),
    class_id: String(ev.Class_ID || ''),
    class_name: String(ev.Class_Name || ''),
    assistant_id: String(ev.Assistant_ID || ''),
    project_type: String(ev.Project_Type || ''),
    start_date: startDateStr,
    end_date: endDateStr,
    prep_dates: prepDates,
    progress: progressVal
  };
}

/**
 * Преобразует значение ячейки даты в строку YYYY-MM-DD.
 * @param {*} value
 * @returns {string}
 */
function formatCellDate(value) {
  if (!value) {
    return '';
  }
  if (value instanceof Date) {
    return Utilities.formatDate(value, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }
  return String(value).trim();
}

// === Справочник классов (Classes) ===

/**
 * Возвращает список классов и звеньев (без списка учеников).
 * @param {Object} payload
 * @returns {Object}
 */
function handleGetClasses(payload) {
  const auth = requireAuthorizedUser(payload, CONFIG.ALLOWED_ROLES, 'getClasses');
  if (!auth.ok) {
    return auth;
  }
  const ss = getCoreSpreadsheet();
  const sheet = ensureSingleSheet(ss, SHEETS.CLASSES);
  const classes = getAllRecords(sheet).map(formatClassRecord);
  return { ok: true, code: 200, data: { classes: classes } };
}

/**
 * Добавляет класс в справочник Classes (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleAddClass(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'addClass');
  if (!auth.ok) {
    return auth;
  }

  const name = String(payload.name || '').trim();
  const stage = String(payload.stage || '').trim();
  if (!name || !stage) {
    return { ok: false, code: 400, error: 'Укажите название класса и звено.' };
  }
  if (CONFIG.ALLOWED_CLASS_STAGES.indexOf(stage) === -1) {
    return { ok: false, code: 400, error: 'Допустимые звенья: Младшая школа, Старшая школа.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.CLASSES);
    const existing = findRecordByField(sheet, 'Name', name, true);
    if (existing) {
      return { ok: false, code: 409, error: 'Класс "' + name + '" уже существует.' };
    }

    const allClasses = getAllRecords(sheet);
    const classId = generateNextPrefixedId(allClasses, 'Class_ID', 'CLS-', 3);
    appendRowSafe(sheet, [classId, name, stage]);

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'CLASS_CREATE',
      'Добавлен класс ' + classId + ': ' + name + ' (' + stage + ')'
    );

    return {
      ok: true,
      code: 201,
      data: { class_item: { class_id: classId, name: name, stage: stage } }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Пакетное добавление классов (для параллелей и импорта из Excel, только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleBulkCreateClasses(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'bulkCreateClasses');
  if (!auth.ok) {
    return auth;
  }

  const items = Array.isArray(payload.classesArray)
    ? payload.classesArray
    : (Array.isArray(payload.classes) ? payload.classes : null);

  if (!items || items.length === 0) {
    return { ok: false, code: 400, error: 'Передайте непустой массив классов.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);

  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.CLASSES);
    const existingClasses = getAllRecords(sheet);
    const existingNames = {};
    existingClasses.forEach(function (c) {
      const n = String(c.Name || '').trim().toLowerCase();
      if (n) existingNames[n] = true;
    });

    let nextNum = extractMaxIdNumber(existingClasses, 'Class_ID', 'CLS-') + 1;
    const rowsToInsert = [];
    const createdIds = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i] || {};
      const name = String(item.name || '').trim();
      const stage = String(item.stage || '').trim();
      if (!name || CONFIG.ALLOWED_CLASS_STAGES.indexOf(stage) === -1) {
        continue;
      }
      if (existingNames[name.toLowerCase()]) {
        continue;
      }
      existingNames[name.toLowerCase()] = true;
      const classId = 'CLS-' + padNumber(nextNum, 3);
      nextNum += 1;
      createdIds.push(classId);
      rowsToInsert.push([classId, name, stage].map(sanitizeForSheet));
    }

    if (rowsToInsert.length > 0) {
      const startRow = Math.max(sheet.getLastRow() + 1, 2);
      sheet.getRange(startRow, 1, rowsToInsert.length, 3).setValues(rowsToInsert);
      writeAuditLog(
        ss,
        String(auth.user.User_ID),
        'admin',
        'CLASS_BULK_CREATE',
        'Добавлено классов: ' + rowsToInsert.length
      );
    }

    return { ok: true, code: 201, data: { count: rowsToInsert.length, class_ids: createdIds } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Обновляет название и звено класса (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleUpdateClass(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'updateClass');
  if (!auth.ok) {
    return auth;
  }

  const classId = String(payload.class_id || payload.id || '').trim();
  const name = String(payload.name || '').trim();
  const stage = String(payload.stage || '').trim();
  if (!classId || !name || CONFIG.ALLOWED_CLASS_STAGES.indexOf(stage) === -1) {
    return { ok: false, code: 400, error: 'Укажите class_id, корректное название и звено класса.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.CLASSES);
    const updated = updateRecordById(sheet, 'Class_ID', classId, { Name: name, Stage: stage });
    if (!updated) {
      return { ok: false, code: 404, error: 'Класс не найден.' };
    }
    writeAuditLog(ss, String(auth.user.User_ID), 'admin', 'CLASS_UPDATE', 'Обновлён класс ' + classId + ': ' + name + ' (' + stage + ')');
    return { ok: true, code: 200, data: { class_id: classId, name: name, stage: stage } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Удаляет класс из справочника Classes по Class_ID (только admin).
 * Проверяет отсутствие привязанных мероприятий в Events_Plan.
 * @param {Object} payload
 * @returns {Object}
 */
function handleDeleteClass(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'deleteClass');
  if (!auth.ok) {
    return auth;
  }

  const classId = String(payload.class_id || payload.id || '').trim();
  if (!classId) {
    return { ok: false, code: 400, error: 'Укажите class_id.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.CLASSES);
    const clsRecord = findRecordByField(sheet, 'Class_ID', classId, false);
    if (!clsRecord) {
      return { ok: false, code: 404, error: 'Класс не найден.' };
    }

    const className = String(clsRecord.data.Name || '').trim();
    const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
    const allEvents = getAllRecords(eventsSheet);
    const linkedEvents = allEvents.filter(function (ev) {
      const evClassId = String(ev.Class_ID || '').trim();
      const evClassName = String(ev.Class_Name || '').trim();
      return evClassId === classId || (className && evClassName === className);
    });

    if (linkedEvents.length > 0) {
      return {
        ok: false,
        code: 409,
        error: 'Нельзя удалить класс «' + className + '»: к нему привязано мероприятий (' + linkedEvents.length + ').'
      };
    }

    deleteRecordById(sheet, 'Class_ID', classId);
    writeAuditLog(ss, String(auth.user.User_ID), 'admin', 'CLASS_DELETE', 'Удалён класс ' + classId + ' (' + className + ')');
    return { ok: true, code: 200, data: { class_id: classId, deleted: true } };
  } finally {
    lock.releaseLock();
  }
}

// === Управление выходными и праздничными днями (Holidays) ===

/**
 * Приводит запись листа Holidays к клиентскому формату.
 * @param {Object} row
 * @returns {{date: string, title: string, created_by: string}}
 */
function formatHolidayRecord(row) {
  return {
    date: formatCellDate(row.Date),
    title: String(row.Title || '').trim(),
    created_by: String(row.Created_By || '').trim()
  };
}

/**
 * Ищет выходной день по дате YYYY-MM-DD в листе Holidays.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} dateIso
 * @returns {{date: string, title: string, created_by: string}|null}
 */
function findHolidayByDate(ss, dateIso) {
  const cleanDate = formatCellDate(dateIso);
  if (!cleanDate) return null;
  const sheet = ensureSingleSheet(ss, SHEETS.HOLIDAYS);
  const all = getAllRecords(sheet).map(formatHolidayRecord);
  for (let i = 0; i < all.length; i += 1) {
    if (all[i].date === cleanDate) {
      return all[i];
    }
  }
  return null;
}

/**
 * Возвращает список всех пользовательских выходных дней.
 * @param {Object} payload
 * @returns {Object}
 */
function handleGetHolidays(payload) {
  const auth = requireAuthorizedUser(payload, CONFIG.ALLOWED_ROLES, 'getHolidays');
  if (!auth.ok) {
    return auth;
  }
  const ss = getCoreSpreadsheet();
  const sheet = ensureSingleSheet(ss, SHEETS.HOLIDAYS);
  const list = getAllRecords(sheet)
    .map(formatHolidayRecord)
    .filter(function (h) { return !!h.date; });
  return { ok: true, code: 200, data: list };
}

/**
 * Назначает дату выходным днём или обновляет его название (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleSetHoliday(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'setHoliday');
  if (!auth.ok) {
    return auth;
  }

  const dateIso = formatCellDate(payload.date);
  const title = String(payload.title || '').trim();
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
    return { ok: false, code: 400, error: 'Укажите корректную дату в формате ГГГГ-ММ-ДД.' };
  }
  if (!title) {
    return { ok: false, code: 400, error: 'Укажите название или причину выходного дня.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.HOLIDAYS);
    const values = sheet.getDataRange().getValues();
    const createdBy = String(auth.user.Full_Name || auth.user.User_ID || 'admin').trim();

    let updated = false;
    for (let i = 1; i < values.length; i += 1) {
      if (formatCellDate(values[i][0]) === dateIso) {
        sheet.getRange(i + 1, 1, 1, 3).setValues([[
          sanitizeForSheet(dateIso),
          sanitizeForSheet(title),
          sanitizeForSheet(createdBy)
        ]]);
        updated = true;
        break;
      }
    }

    if (!updated) {
      appendRowSafe(sheet, [
        sanitizeForSheet(dateIso),
        sanitizeForSheet(title),
        sanitizeForSheet(createdBy)
      ]);
    }

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'HOLIDAY_SET',
      'Выходной ' + dateIso + ': ' + title
    );

    return {
      ok: true,
      code: 200,
      data: { date: dateIso, title: title, created_by: createdBy }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Отменяет выходной день по дате (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleRemoveHoliday(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'removeHoliday');
  if (!auth.ok) {
    return auth;
  }

  const dateIso = formatCellDate(payload.date);
  if (!dateIso) {
    return { ok: false, code: 400, error: 'Укажите дату выходного дня.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.HOLIDAYS);
    const values = sheet.getDataRange().getValues();
    let removedTitle = '';

    for (let i = values.length - 1; i >= 1; i -= 1) {
      if (formatCellDate(values[i][0]) === dateIso) {
        removedTitle = String(values[i][1] || '').trim();
        sheet.deleteRow(i + 1);
      }
    }

    if (!removedTitle && values.length <= 1) {
      return { ok: false, code: 404, error: 'Выходной день не найден.' };
    }

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'HOLIDAY_REMOVE',
      'Отменён выходной ' + dateIso + (removedTitle ? ' (' + removedTitle + ')' : '')
    );

    return { ok: true, code: 200, data: { date: dateIso, removed: true } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Сбрасывает кэшированные ID папок Google Drive в PropertiesService
 * (не затрагивая SPREADSHEET_ID, ROOT_DRIVE_FOLDER_ID и SALT) для чистого пересоздания папок.
 * @param {Object} payload
 * @returns {Object}
 */
function handleResetServerCache(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'resetServerCache');
  if (!auth.ok) {
    return auth;
  }

  const props = PropertiesService.getScriptProperties();
  [
    PROP_KEYS.REPORTS_FOLDER_ID,
    PROP_KEYS.DIR_FOLDER_SCHOOL,
    PROP_KEYS.DIR_FOLDER_CLASS,
    PROP_KEYS.DIR_FOLDER_PROJECT
  ].forEach(function (key) {
    props.deleteProperty(key);
  });

  const ss = getCoreSpreadsheet();
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'CACHE_RESET',
      'Сброшен серверный кэш ID папок Drive'
    );
  } finally {
    lock.releaseLock();
  }

  return { ok: true, code: 200, data: { message: 'Серверный кэш папок Drive очищен.' } };
}

/**
 * Гарантирует наличие листа и строки заголовков.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} sheetName
 * @returns {GoogleAppsScript.Spreadsheet.Sheet}
 */
function ensureSingleSheet(ss, sheetName) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  const headers = SHEET_HEADERS[sheetName];
  if (!headers) {
    return sheet;
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    return sheet;
  }

  // Обратная совместимость: дописываем новые столбцы в конец заголовка, если их ещё нет
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  const missing = headers.filter(function (h) {
    return existingHeaders.indexOf(h) === -1;
  });
  if (missing.length > 0) {
    sheet.getRange(1, existingHeaders.length + 1, 1, missing.length).setValues([missing]);
  }
  return sheet;
}

/**
 * Форматирует запись класса для ответа API.
 * @param {Object} cls
 * @returns {Object}
 */
function formatClassRecord(cls) {
  return {
    class_id: String(cls.Class_ID || ''),
    name: String(cls.Name || ''),
    stage: String(cls.Stage || '')
  };
}

// === Хелперы плоских папок Drive и привязки фотоотчётов ===

/**
 * Обогащает мероприятия последними загруженными File_ID и ссылками из Photo_Reports.
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {Array<Object>} events
 * @returns {Array<Object>}
 */
function attachPhotoReportsToEvents(ss, events) {
  const reportsSheet = ss.getSheetByName(SHEETS.PHOTO_REPORTS);
  if (!reportsSheet || reportsSheet.getLastRow() < 2) {
    return events;
  }

  const reports = getAllRecords(reportsSheet);
  const latestByEvent = {};
  reports.forEach(function (rep) {
    const evId = String(rep.Event_ID || '').trim();
    if (!evId) return;
    latestByEvent[evId] = rep;
  });

  return events.map(function (ev) {
    const rep = latestByEvent[ev.event_id];
    if (!rep) {
      return ev;
    }
    let fileIds = [];
    try {
      const parsed = JSON.parse(String(rep.File_IDs_JSON || '[]'));
      if (Array.isArray(parsed)) {
        fileIds = parsed.map(String).filter(Boolean);
      }
    } catch (e) {
      fileIds = [];
    }
    ev.file_ids = fileIds;
    ev.file_urls = fileIds.map(function (id) {
      return 'https://lh3.googleusercontent.com/d/' + id + '=w1200';
    });
    ev.download_urls = fileIds.map(function (id) {
      return 'https://drive.google.com/uc?export=download&id=' + id;
    });
    ev.report_note = String(rep.Teacher_Note || '');
    return ev;
  });
}

/**
 * Возвращает одну из 3 плоских папок направлений внутри NGS_Photo_Reports,
 * кэшируя её ID в PropertiesService.getScriptProperties().
 * @param {GoogleAppsScript.Drive.Folder} reportsRoot
 * @param {string} category
 * @returns {GoogleAppsScript.Drive.Folder}
 */
function resolveDirectionFolder(reportsRoot, category) {
  const cat = normalizeCategory(category);
  let folderName = '01_Школьные_мероприятия';
  let propKey = PROP_KEYS.DIR_FOLDER_SCHOOL;

  if (cat === 'class') {
    folderName = '02_Мероприятия_с_классом';
    propKey = PROP_KEYS.DIR_FOLDER_CLASS;
  } else if (cat === 'project') {
    folderName = '03_Проектная_работа';
    propKey = PROP_KEYS.DIR_FOLDER_PROJECT;
  }

  const props = PropertiesService.getScriptProperties();
  const cachedId = props.getProperty(propKey);
  if (cachedId) {
    try {
      const existing = DriveApp.getFolderById(cachedId);
      if (!existing.isTrashed()) {
        return existing;
      }
    } catch (e) {
      // Пересоздадим папку ниже
    }
  }

  const folder = getOrCreateSubfolder(reportsRoot, folderName);
  props.setProperty(propKey, folder.getId());
  return folder;
}

/**
 * Извлекает обозначение класса, если оно указано в Class_Name, Stage или Department.
 * @param {Object} ev
 * @returns {string}
 */
function extractClassLabelForFilename(ev) {
  const className = String(ev.Class_Name || '').trim();
  if (className) return className;
  const stage = String(ev.Stage || '').trim();
  const dept = String(ev.Department || '').trim();
  if (/\d/.test(stage)) return stage;
  if (/\d/.test(dept)) return dept;
  return '';
}

/**
 * Формирует имя файла: YYYY-MM-DD_[Класс-если-есть]_[Название-мероприятия]_[Фамилия-учителя]_01.jpg
 * @param {string} datePrefix
 * @param {string} classLabel
 * @param {string} title
 * @param {string} teacherLastName
 * @param {number} index
 * @returns {string}
 */
function buildPhotoFileName(datePrefix, classLabel, title, teacherLastName, index) {
  const cleanPart = function (val, maxLen) {
    return String(val || '')
      .replace(/[\\/:*?"<>|«»]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, maxLen);
  };

  const parts = [datePrefix];
  const cleanClass = cleanPart(classLabel, 15);
  if (cleanClass) parts.push(cleanClass);
  parts.push(cleanPart(title, 40) || 'Мероприятие');
  parts.push(cleanPart(teacherLastName, 25) || 'Учитель');
  parts.push(padNumber(index, 2));

  return parts.join('_') + '.jpg';
}

// === Бизнес-логика Этапа 2: категории, блокировка дат, этапы проектов ===

/**
 * Отметка выполнения промежуточного этапа подготовки долгосрочного проекта.
 * @param {Object} payload
 * @returns {Object}
 */
function handleCompletePrepStep(payload) {
  const auth = requireAuthorizedUser(payload, ['teacher', 'admin', 'org_admin'], 'completePrepStep');
  if (!auth.ok) {
    return auth;
  }

  const eventId = String(payload.event_id || '').trim();
  const prepDate = String(payload.prep_date || '').trim();
  const doneVal = payload.done !== undefined ? Boolean(payload.done) : true;

  if (!eventId || !prepDate) {
    return { ok: false, code: 400, error: 'Укажите event_id и prep_date.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const eventsSheet = ensureSingleSheet(ss, SHEETS.EVENTS_PLAN);
    const record = findRecordByField(eventsSheet, 'Event_ID', eventId, false);
    if (!record) {
      return { ok: false, code: 404, error: 'Мероприятие не найдено.' };
    }

    const ev = record.data;
    const currentUserId = String(auth.user.User_ID).trim();
    const isAdmin = auth.roles.indexOf('admin') !== -1;
    const isOwner = String(ev.Responsible_ID || '').trim() === currentUserId;

    if (!isOwner && !isAdmin) {
      return { ok: false, code: 403, error: 'Отмечать этапы подготовки может только ответственный учитель.' };
    }

    const prepResult = markPrepStepInJson(ev.Prep_Dates_JSON, prepDate, doneVal, null);
    if (!prepResult.found) {
      return { ok: false, code: 404, error: 'Этап подготовки на дату ' + prepDate + ' не найден.' };
    }

    const nowTs = formatTimestamp(new Date());
    const nextStatus = String(ev.Status || 'Pending') === 'Pending' ? 'В работе' : String(ev.Status);
    updateRecordById(eventsSheet, 'Event_ID', eventId, {
      Prep_Dates_JSON: prepResult.json,
      Progress: prepResult.progress,
      Status: nextStatus,
      Updated_At: nowTs
    });

    writeAuditLog(
      ss,
      currentUserId,
      auth.roles.join(','),
      'PREP_STEP_UPDATE',
      'Этап ' + prepDate + ' проекта ' + eventId + ' -> ' + (doneVal ? 'выполнен' : 'снят') + ' (' + prepResult.progress + '%)'
    );

    return {
      ok: true,
      code: 200,
      data: {
        event_id: eventId,
        prep_date: prepDate,
        progress: prepResult.progress,
        prep_dates: prepResult.steps
      }
    };
  } finally {
    lock.releaseLock();
  }
}

function markPrepStepInJson(rawJson, prepDate, doneVal, newPhotos) {
  let steps = [];
  try {
    const parsed = JSON.parse(String(rawJson || '[]'));
    if (Array.isArray(parsed)) steps = parsed;
  } catch (e) {
    steps = [];
  }

  let found = false;
  steps = steps.map(function (step) {
    if (String(step.date || '').trim() === prepDate) {
      found = true;
      const existingPhotos = Array.isArray(step.photos) ? step.photos : [];
      return {
        date: prepDate,
        done: doneVal,
        photos: Array.isArray(newPhotos) ? existingPhotos.concat(newPhotos) : existingPhotos
      };
    }
    return step;
  });

  const doneCount = steps.filter(function (s) { return Boolean(s.done); }).length;
  const progress = steps.length > 0 ? Math.round((doneCount / steps.length) * 100) : 0;

  return {
    found: found,
    steps: steps,
    json: JSON.stringify(steps),
    progress: progress
  };
}

function normalizeCategory(category) {
  const low = String(category || '').trim().toLowerCase();
  if (low === 'school' || low === 'школьные мероприятия' || low === 'администрация') return 'school';
  if (low === 'class' || low === 'мероприятия с классом' || low === 'кафедры') return 'class';
  if (low === 'project' || low === 'проектная работа' || low === 'проектные работы') return 'project';
  return low || 'class';
}

function normalizeScope(scopeOrStage) {
  const low = String(scopeOrStage || '').trim().toLowerCase();
  if (low === 'junior' || low === 'младшая школа' || low === 'начальная') return 'junior';
  if (low === 'senior' || low === 'старшая школа' || low === 'средняя' || low === 'старшая') return 'senior';
  if (low === 'all' || low === 'вся школа' || low === 'оба звена' || low === 'both' || low === 'общешкольная') return 'all';
  return 'all';
}

function filterVisibleEventsForUser(events, user, userRoles, userDeptsById) {
  const canViewAll = userRoles.some(function (r) {
    return ['admin', 'director', 'org_admin', 'monitor', 'monitoring'].indexOf(r) !== -1;
  });
  if (canViewAll) {
    return events;
  }

  const userId = String(user.User_ID || '').trim();
  const userScope = normalizeScope(user.Stage);
  const isDeptHead = userRoles.indexOf('dept_head') !== -1;
  const myDept = String(user.Department || '').trim().toLowerCase();
  const deptsMap = userDeptsById || {};

  return events.filter(function (ev) {
    if (String(ev.responsible_id || '').trim() === userId) return true;
    if (String(ev.assistant_id || '').trim() === userId) return true;

    if (isDeptHead && myDept) {
      const evDept = String(ev.department || '').trim().toLowerCase();
      const respDept = String(deptsMap[String(ev.responsible_id || '').trim()] || '').trim().toLowerCase();
      if (evDept === myDept || respDept === myDept) {
        return true;
      }
    }

    if (ev.category === 'school') {
      const evScope = normalizeScope(ev.scope || 'all');
      if (userScope === 'all' || evScope === 'all' || evScope === userScope) {
        return true;
      }
      return false;
    }

    // Завершённые проекты доступны для просмотра и скачивания фото всей школе
    const statusLow = String(ev.status || '').trim().toLowerCase();
    if (ev.category === 'project' && (statusLow === 'completed' || statusLow === 'выполнено')) {
      return true;
    }
    return false;
  });
}

function resolveEventTargetScope(ss, input) {
  const className = String(input.class_name || '').trim();
  const classId = String(input.class_id || '').trim();
  if (className || classId) {
    const classesSheet = ensureSingleSheet(ss, SHEETS.CLASSES);
    const classes = getAllRecords(classesSheet);
    for (let i = 0; i < classes.length; i++) {
      if (
        (classId && String(classes[i].Class_ID).trim() === classId) ||
        (className && String(classes[i].Name).trim().toLowerCase() === className.toLowerCase())
      ) {
        return normalizeScope(classes[i].Stage);
      }
    }
  }
  return normalizeScope(input.scope || input.stage || 'all');
}

function findBlockingSchoolEvent(allEvents, targetDate, targetScope) {
  if (!targetDate) return null;
  for (let i = 0; i < allEvents.length; i++) {
    const ev = allEvents[i];
    if (ev.category !== 'school') continue;

    const start = ev.start_date || ev.date;
    const end = ev.end_date || ev.date;
    if (!start) continue;
    const inRange = targetDate >= start && targetDate <= (end || start);
    if (!inRange) continue;

    const evScope = normalizeScope(ev.scope || 'all');
    if (evScope === 'all' || targetScope === 'all' || evScope === targetScope) {
      return ev;
    }
  }
  return null;
}

/**
 * Назначает или снимает заведующего кафедрой (только admin).
 * Автоматически обновляет роль выбранного сотрудника на dept_head и снимает dept_head у прежнего.
 * @param {Object} payload
 * @returns {Object}
 */
function handleSetDepartmentHead(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'setDepartmentHead');
  if (!auth.ok) {
    return auth;
  }

  const department = String(payload.department || '').trim();
  const userId = String(payload.user_id || '').trim();
  if (!department) {
    return { ok: false, code: 400, error: 'Укажите название кафедры.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const values = usersSheet.getDataRange().getValues();
    if (values.length <= 1) {
      return { ok: false, code: 404, error: 'Список сотрудников пуст.' };
    }

    const headers = values[0];
    const idIdx = headers.indexOf('User_ID');
    const deptIdx = headers.indexOf('Department');
    const rolesIdx = headers.indexOf('Roles');
    const nameIdx = headers.indexOf('Full_Name');

    const deptLow = department.toLowerCase();
    let assignedName = '';

    for (let i = 1; i < values.length; i += 1) {
      const rowId = String(values[i][idIdx] || '').trim();
      const rowDept = String(values[i][deptIdx] || '').trim();
      const rowRoles = parseRoles(values[i][rolesIdx]);

      if (rowDept.toLowerCase() === deptLow && rowRoles.indexOf('dept_head') !== -1 && rowId !== userId) {
        const nextRoles = rowRoles.filter(function (r) { return r !== 'dept_head'; });
        if (nextRoles.length === 0) nextRoles.push('teacher');
        usersSheet.getRange(i + 1, rolesIdx + 1).setValue(sanitizeForSheet(nextRoles.join(',')));
      }

      if (userId && rowId === userId) {
        assignedName = String(values[i][nameIdx] || '').trim();
        const keptRoles = rowRoles.filter(function (r) { return r !== 'teacher' && r !== 'dept_head'; });
        keptRoles.unshift('dept_head');
        usersSheet.getRange(i + 1, rolesIdx + 1).setValue(sanitizeForSheet(keptRoles.join(',')));
        if (rowDept.toLowerCase() !== deptLow) {
          usersSheet.getRange(i + 1, deptIdx + 1).setValue(sanitizeForSheet(department));
        }
      }
    }

    if (userId && !assignedName) {
      return { ok: false, code: 404, error: 'Выбранный сотрудник не найден.' };
    }

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'DEPT_HEAD_SET',
      userId
        ? ('Назначен зав. кафедрой «' + department + '»: ' + assignedName + ' (' + userId + ')')
        : ('Снят зав. кафедрой «' + department + '»')
    );

    return { ok: true, code: 200, data: { department: department, user_id: userId } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Назначает или снимает классное руководство сотрудника (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleSetHomeroomClass(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'setHomeroomClass');
  if (!auth.ok) {
    return auth;
  }

  const userId = String(payload.user_id || '').trim();
  const className = String(payload.class_name || '').trim();
  if (!userId) {
    return { ok: false, code: 400, error: 'Укажите user_id сотрудника.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const sheet = ensureSingleSheet(ss, SHEETS.HOMEROOMS);
    const values = sheet.getDataRange().getValues();

    for (let i = values.length - 1; i >= 1; i -= 1) {
      const rowUid = String(values[i][0] || '').trim();
      const rowCls = String(values[i][1] || '').trim();
      if (rowUid === userId || (className && rowCls === className)) {
        sheet.deleteRow(i + 1);
      }
    }

    if (className) {
      appendRowSafe(sheet, [
        sanitizeForSheet(userId),
        sanitizeForSheet(className)
      ]);
    }

    writeAuditLog(
      ss,
      String(auth.user.User_ID),
      'admin',
      'HOMEROOM_SET',
      className
        ? ('Назначено кл. руководство ' + userId + ': ' + className)
        : ('Снято кл. руководство ' + userId)
    );

    return { ok: true, code: 200, data: { user_id: userId, class_name: className } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Массово генерирует 6-значные PIN-коды для активных сотрудников,
 * у которых ещё не сохранён 6-значный PIN_Plain (только admin).
 * @param {Object} payload
 * @returns {Object}
 */
function handleBulkUpgradeSixDigitPins(payload) {
  const auth = requireAuthorizedUser(payload, ['admin'], 'bulkUpgradeSixDigitPins');
  if (!auth.ok) {
    return auth;
  }

  const salt = getRequiredProperty(PROP_KEYS.SALT);
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    const ss = getCoreSpreadsheet();
    const usersSheet = ensureSingleSheet(ss, SHEETS.USERS);
    const values = usersSheet.getDataRange().getValues();
    if (values.length <= 1) {
      return { ok: true, code: 200, data: { updated_count: 0 } };
    }

    const headers = values[0].map(String);
    const rolesIdx = headers.indexOf('Roles');
    const statusIdx = headers.indexOf('Status');
    const hashIdx = headers.indexOf('PIN_Hash');
    const plainIdx = headers.indexOf('PIN_Plain');
    const failedIdx = headers.indexOf('Failed_Attempts');
    const lockedIdx = headers.indexOf('Locked_Until');

    let updatedCount = 0;
    for (let i = 1; i < values.length; i += 1) {
      const rowStatus = String(values[i][statusIdx] || '').trim();
      if (rowStatus !== 'Active') continue;

      const rowRoles = parseRoles(values[i][rolesIdx]);
      if (rowRoles.indexOf('admin') !== -1) continue;

      const existingPlain = String(values[i][plainIdx] || '').trim();
      if (/^\d{6}$/.test(existingPlain)) continue;

      const newPin = String(Math.floor(100000 + Math.random() * 900000));
      values[i][hashIdx] = hashPin(newPin, salt);
      values[i][plainIdx] = sanitizeForSheet(newPin);
      if (failedIdx !== -1) values[i][failedIdx] = 0;
      if (lockedIdx !== -1) values[i][lockedIdx] = '';
      updatedCount += 1;
    }

    if (updatedCount > 0) {
      usersSheet.getRange(1, 1, values.length, headers.length).setValues(values);
      writeAuditLog(
        ss,
        String(auth.user.User_ID),
        'admin',
        'BULK_PIN_6_UPGRADE',
        'Обновлены 6-значные PIN-коды для сотрудников: ' + updatedCount
      );
    }

    return { ok: true, code: 200, data: { updated_count: updatedCount } };
  } finally {
    lock.releaseLock();
  }
}
