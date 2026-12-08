/**
 * Административный модуль:
 * 1) «План таблицей» (для admin и org_admin):
 *    - Конструктор «Школьных мероприятий» (admin и org_admin) с охватом и ответственным.
 *    - Конструктор «Проектной работы» (только admin): краткосрочная (1 день) и долгосрочная (генератор дат по дням недели + ручные даты).
 * 2) «Сотрудники и доступы» (только admin): 4 роли, звено учителя, справочник классов.
 */

import { apiRequest, getLocalCache, setLocalCache, clearAllLocalCaches } from './api.js';
import {
  CATEGORIES,
  normalizeCategory,
  getCategoryLabel,
  normalizeScope,
  getScopeLabel,
  findBlockingSchoolEvent,
  generateDatesByWeekdays,
  escapeHtml,
  formatDateRu,
  getRoleLabel,
  getUserStatusLabel,
  getStatusBadgeInfo,
  isEventOverdue,
  ensureDefaultClasses,
  initCustomDropdowns,
  syncCustomDropdown,
  initCustomDatepickers,
  initSearchClearButtons,
  renderIcons,
  showToast
} from './utils.js';

const USERS_CACHE_PREFIX = 'ngs_cache_users_';
const CLASSES_CACHE_PREFIX = 'ngs_cache_classes_';
const ADMIN_PINS_SESSION_KEY = 'ngs_admin_known_pins';
const FIXED_DEPARTMENTS = [
  'Начальные классы',
  'Филология (младшая школа)',
  'Филология (старшая школа)',
  'Точные науки (младшая школа)',
  'Точные науки (старшая школа)',
  'Иностранные языки',
  'Естественные науки',
  'Информатика',
  'История и обществознание',
  'Физическая культура и эстетика',
  'Администрация'
];

function loadKnownPinsMap() {
  try {
    const raw = sessionStorage.getItem(ADMIN_PINS_SESSION_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveKnownPin(key, pin) {
  if (!key || !pin) return;
  try {
    const map = loadKnownPinsMap();
    map[String(key).trim().toLowerCase()] = String(pin).trim();
    sessionStorage.setItem(ADMIN_PINS_SESSION_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function getKnownPinForUser(user) {
  if (!user) return '';
  const isAdmin = (Array.isArray(user.roles) && user.roles.includes('admin'))
    || String(user.login || '').trim().toLowerCase() === 'admin';
  const plain = String(user.pin_plain || '').trim();
  if (plain && (isAdmin || /^\d{6}$/.test(plain))) {
    return plain;
  }
  const map = loadKnownPinsMap();
  const byId = user.user_id ? map[String(user.user_id).trim().toLowerCase()] : '';
  const byLogin = user.login ? map[String(user.login).trim().toLowerCase()] : '';
  return byId || byLogin || '';
}

function validateStaffPinInput(pin, isAdminTarget) {
  const clean = String(pin || '').trim();
  if (isAdminTarget) {
    if (clean.length < 4 || clean.length > 32) {
      return 'Пароль администратора должен содержать от 4 до 32 символов.';
    }
    return '';
  }
  if (!/^\d{6}$/.test(clean)) {
    return 'Для сотрудников PIN-код должен состоять ровно из 6 цифр.';
  }
  return '';
}

function formatShortTeacherName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  const initials = parts.slice(1, 3).map((p) => `${p.charAt(0).toUpperCase()}.`).join('');
  return `${parts[0]} ${initials}`;
}

function resolveStaffDepartment(user) {
  const rawDept = String((user && user.department) || '').trim();
  const low = rawDept.toLowerCase();
  const stage = String((user && user.stage) || '').trim();
  if (low === 'филология') {
    return stage === 'Младшая школа'
      ? 'Филология (младшая школа)'
      : 'Филология (старшая школа)';
  }
  if (low === 'математика' || low === 'точные науки') {
    return stage === 'Младшая школа'
      ? 'Точные науки (младшая школа)'
      : 'Точные науки (старшая школа)';
  }
  return rawDept;
}

export function getCachedUsers(userId) {
  if (!userId) return null;
  const parsed = getLocalCache(USERS_CACHE_PREFIX + userId);
  return Array.isArray(parsed) ? parsed : null;
}

export function saveCachedUsers(userId, users) {
  if (!userId || !Array.isArray(users)) return;
  setLocalCache(USERS_CACHE_PREFIX + userId, users);
}

export function getCachedClasses(userId) {
  if (!userId) return null;
  const parsed = getLocalCache(CLASSES_CACHE_PREFIX + userId);
  return Array.isArray(parsed) ? parsed : null;
}

export function saveCachedClasses(userId, classes) {
  if (!userId || !Array.isArray(classes)) return;
  setLocalCache(CLASSES_CACHE_PREFIX + userId, classes);
}

let adminState = {
  users: [],
  events: [],
  classes: [],
  activeRole: 'admin',
  constructorMode: 'school', // 'school' | 'project'
  projectType: 'short', // 'short' | 'long'
  prepDates: [], // массив строк YYYY-MM-DD
  excelValidPayloads: [], // проверенные строки Excel для bulkCreateEvents
  directorySubTab: 'users', // 'users' | 'classes'
  userSearch: '',
  userStageFilter: 'Младшая школа',
  userDeptFilter: 'Начальные классы',
  collapsedAllDepts: {},
  dirParsedUsers: [],
  dirParsedClasses: []
};

let bound = false;
let onRefreshAll = null;
let onSubTabChange = null;

export function setDirectorySubTab(subTab) {
  if (subTab === 'users' || subTab === 'classes') {
    adminState.directorySubTab = subTab;
  }
}

export function initAdminModule(refreshCallback, subTabCallback = null) {
  onRefreshAll = refreshCallback;
  onSubTabChange = subTabCallback;
  if (bound) return;
  bound = true;

  const plansTab = document.getElementById('tabTable');
  if (plansTab) {
    plansTab.addEventListener('submit', async (e) => {
      if (e.target.id === 'schoolEventForm') {
        e.preventDefault();
        await handleAddSchoolEvent(e.target);
      } else if (e.target.id === 'projectEventForm') {
        e.preventDefault();
        await handleAddProjectEvent(e.target);
      }
    });

    plansTab.addEventListener('change', (e) => {
      if (e.target.name === 'project_type') {
        adminState.projectType = e.target.value;
        renderProjectTypeSection();
        renderIcons();
      } else if (e.target.matches('[data-weekday-cb]')) {
        regenerateProjectDatesFromWeekdays();
      }
    });

    plansTab.addEventListener('click', (e) => {
      const modeBtn = e.target.closest('[data-admin-creator]');
      if (modeBtn) {
        adminState.constructorMode = modeBtn.getAttribute('data-admin-creator');
        renderAdminPlansTab();
        renderIcons();
        return;
      }

      if (e.target.closest('[data-action="add-manual-prep-date"]')) {
        const input = document.getElementById('manualPrepDateInput');
        const val = input ? input.value : '';
        if (val && !adminState.prepDates.includes(val)) {
          adminState.prepDates.push(val);
          adminState.prepDates.sort();
          renderPrepDatesChips();
          renderIcons();
        }
        return;
      }

      const rmPrep = e.target.closest('[data-action="remove-prep-date"]');
      if (rmPrep) {
        const d = rmPrep.getAttribute('data-date');
        adminState.prepDates = adminState.prepDates.filter((item) => item !== d);
        renderPrepDatesChips();
        renderIcons();
        return;
      }

      if (e.target.closest('[data-action="open-excel-import"]')) {
        openExcelImportModal();
        return;
      }

      if (e.target.closest('[data-action="open-bulk-modal"]')) {
        openModal('bulkEventsModal');
        return;
      }
      const editBtn = e.target.closest('[data-action="edit-event"]');
      if (editBtn) {
        openEditEventModal(editBtn.getAttribute('data-event-id'));
        return;
      }
      const delBtn = e.target.closest('[data-action="delete-event"]');
      if (delBtn) {
        handleDeleteEvent(delBtn.getAttribute('data-event-id'));
      }
    });
  }

  // Вкладка «Справочники и сотрудники» (только admin)
  const usersTab = document.getElementById('tabAdminUsers');
  if (usersTab) {
    usersTab.addEventListener('input', (e) => {
      if (e.target.id === 'adminUserSearch') {
        adminState.userSearch = e.target.value.trim().toLowerCase();
        renderUsersListOnly();
      }
    });

    usersTab.addEventListener('change', (e) => {
      if (e.target.classList.contains('dept-head-select')) {
        handleDeptHeadSelectChange(e);
      } else if (e.target.classList.contains('homeroom-select')) {
        handleHomeroomSelectChange(e);
      }
    });

    usersTab.addEventListener('submit', async (e) => {
      if (e.target.id === 'addUserForm') {
        e.preventDefault();
        await handleAddUser(e.target);
      } else if (e.target.id === 'addClassForm') {
        e.preventDefault();
        await handleAddClass(e.target);
      }
    });

    usersTab.addEventListener('click', (e) => {
      const subBtn = e.target.closest('[data-dir-subtab]');
      if (subBtn) {
        adminState.directorySubTab = subBtn.getAttribute('data-dir-subtab');
        if (typeof onSubTabChange === 'function') {
          onSubTabChange(adminState.directorySubTab);
        }
        renderAdminUsersTab();
        renderIcons();
        return;
      }

      const stagePill = e.target.closest('[data-staff-stage]');
      if (stagePill) {
        const savedY = window.scrollY;
        adminState.userStageFilter = stagePill.getAttribute('data-staff-stage') || '';
        document.querySelectorAll('[data-staff-stage]').forEach((btn) => {
          const isActive = btn === stagePill;
          btn.classList.toggle('active', isActive);
          if (btn.getAttribute('data-staff-stage') === '') {
            btn.classList.toggle('hint-pulse-btn', !isActive);
          }
        });
        renderUsersListOnly();
        requestAnimationFrame(() => window.scrollTo(0, savedY));
        return;
      }

      const deptPill = e.target.closest('[data-staff-dept]');
      if (deptPill) {
        const savedY = window.scrollY;
        adminState.userDeptFilter = deptPill.getAttribute('data-staff-dept') || '';
        renderUsersListOnly();
        requestAnimationFrame(() => window.scrollTo(0, savedY));
        return;
      }

      const toggleAllBtn = e.target.closest('[data-action="toggle-all-dept-rows"]');
      if (toggleAllBtn) {
        const sections = Array.from(document.querySelectorAll('.dept-accordion-section[data-dept-group]'));
        const hasExpanded = sections.some((s) => !s.classList.contains('is-collapsed'));
        const collapseAll = hasExpanded;
        sections.forEach((s) => {
          const d = s.getAttribute('data-dept-group');
          if (d) adminState.collapsedAllDepts[d] = collapseAll;
          s.classList.toggle('is-collapsed', collapseAll);
        });
        const span = toggleAllBtn.querySelector('span');
        if (span) span.textContent = collapseAll ? 'Развернуть все' : 'Свернуть все';
        return;
      }

      const accHeader = e.target.closest('.dept-accordion-header');
      if (accHeader && !e.target.closest('.dept-inline-head-control')) {
        const section = accHeader.closest('.dept-accordion-section');
        if (section) {
          const d = section.getAttribute('data-dept-group') || '';
          const nextCollapsed = !section.classList.contains('is-collapsed');
          section.classList.toggle('is-collapsed', nextCollapsed);
          if (d) adminState.collapsedAllDepts[d] = nextCollapsed;
          updateToggleAllDeptRowsBtn();
        }
        return;
      }

      const viewPinBtn = e.target.closest('[data-action="view-user-pin"]');
      if (viewPinBtn) {
        e.stopPropagation();
        openPinViewerPopover(viewPinBtn.getAttribute('data-user-id'), viewPinBtn);
        return;
      }

      if (e.target.closest('[data-action="bulk-upgrade-pins"]')) {
        handleBulkUpgradeSixDigitPins();
        return;
      }

      if (e.target.closest('[data-action="reset-all-caches"]')) {
        handleResetAllCaches();
        return;
      }

      if (e.target.closest('[data-action="generate-user-pin"]')) {
        const pinInput = document.getElementById('usrPin');
        if (pinInput) {
          const randomPin = String(Math.floor(100000 + Math.random() * 900000));
          pinInput.type = 'text';
          pinInput.value = randomPin;
        }
        return;
      }

      if (e.target.closest('[data-action="open-dir-excel-import"]')) {
        openDirectoryExcelModal();
        return;
      }

      if (e.target.closest('[data-action="open-dept-heads-modal"]')) {
        openDeptHeadsModal();
        return;
      }

      if (e.target.closest('[data-action="open-parallel-modal"]')) {
        openModal('parallelClassModal');
        renderIcons();
        return;
      }

      const editUserBtn = e.target.closest('[data-action="open-edit-user"]');
      if (editUserBtn) {
        openEditUserModal(editUserBtn.getAttribute('data-user-id'));
        return;
      }

      const deleteUserBtn = e.target.closest('[data-action="delete-user"]');
      if (deleteUserBtn) {
        handleDeleteUser(
          deleteUserBtn.getAttribute('data-user-id'),
          deleteUserBtn.getAttribute('data-user-name')
        );
        return;
      }

      const editClassBtn = e.target.closest('[data-action="open-edit-class"]');
      if (editClassBtn) {
        openEditClassModal(editClassBtn.getAttribute('data-class-id'));
        return;
      }

      const delClassBtn = e.target.closest('[data-action="delete-class"]');
      if (delClassBtn) {
        handleDeleteClass(delClassBtn.getAttribute('data-class-id'));
      }
    });
  }

  bindModal('bulkEventsModal', 'bulkEventsForm', handleBulkAddEvents);
  bindModal('editEventModal', 'editEventForm', handleUpdateEvent);
  bindModal('resetPinModal', 'resetPinForm', handleResetPinSubmit);
  bindModal('editUserModal', 'editUserForm', handleEditUserSubmit);
  bindModal('editClassModal', 'editClassForm', handleEditClassSubmit);
  bindModal('parallelClassModal', 'parallelClassForm', handleParallelClassSubmit);

  document.getElementById('parallelNumber')?.addEventListener('input', (e) => {
    const num = parseInt(e.target.value, 10);
    const stageSelect = document.getElementById('parallelStage');
    if (!stageSelect || isNaN(num)) return;
    if (num >= 0 && num <= 5) {
      stageSelect.value = 'Младшая школа';
    } else if (num >= 6 && num <= 11) {
      stageSelect.value = 'Старшая школа';
    }
    syncCustomDropdown(stageSelect);
  });

  const deptHeadsModal = document.getElementById('deptHeadsModal');
  if (deptHeadsModal) {
    deptHeadsModal.addEventListener('click', (e) => {
      if (e.target === deptHeadsModal || e.target.closest('[data-close-modal="deptHeadsModal"]')) {
        closeModal('deptHeadsModal');
      }
    });
    deptHeadsModal.addEventListener('change', handleDeptHeadSelectChange);
  }

  document.getElementById('editClassDeleteBtn')?.addEventListener('click', async () => {
    const classId = document.getElementById('editClassId')?.value || '';
    if (!classId) return;
    const deleted = await handleDeleteClass(classId);
    if (deleted) {
      closeModal('editClassModal');
    }
  });

  // Модалка «Импорт учителей и классов из Excel»
  const dirModal = document.getElementById('excelDirectoryImportModal');
  if (dirModal) {
    dirModal.addEventListener('click', (e) => {
      if (e.target === dirModal || e.target.closest('[data-close-modal="excelDirectoryImportModal"]')) {
        closeModal('excelDirectoryImportModal');
      }
    });
  }
  document.getElementById('downloadDirectoryTemplateBtn')?.addEventListener('click', handleDownloadDirectoryTemplate);
  document.getElementById('directoryExcelInput')?.addEventListener('change', handleDirectoryExcelSelected);
  document.getElementById('directoryUploadBtn')?.addEventListener('click', handleDirectoryUpload);

  // Модалка «Умный импорт из Excel»
  const excelModal = document.getElementById('excelImportModal');
  if (excelModal) {
    excelModal.addEventListener('click', (e) => {
      if (e.target === excelModal || e.target.closest('[data-close-modal="excelImportModal"]')) {
        closeModal('excelImportModal');
      }
    });
  }
  document.getElementById('downloadExcelTemplateBtn')?.addEventListener('click', handleDownloadExcelTemplate);
  document.getElementById('excelFileInput')?.addEventListener('change', handleExcelFileSelected);
  document.getElementById('excelUploadValidBtn')?.addEventListener('click', handleExcelUploadValid);
}

function bindModal(modalId, formId, submitHandler) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal || e.target.closest(`[data-close-modal="${modalId}"]`)) {
        closeModal(modalId);
      }
    });
  }
  const form = document.getElementById(formId);
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await submitHandler(form);
    });
  }
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('is-closing-smooth', 'hidden');
    initCustomDropdowns(modal);
    initCustomDatepickers(modal);
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('is-closing-smooth');
    modal.classList.add('hidden');
  }
}

export function renderAdminPanels(events, users, classes = [], activeRole = 'admin') {
  adminState.events = Array.isArray(events) ? events : [];
  adminState.users = Array.isArray(users) ? users : [];
  adminState.classes = ensureDefaultClasses(classes);
  adminState.activeRole = activeRole;

  if (activeRole === 'org_admin') {
    adminState.constructorMode = 'school';
  }

  renderAdminPlansTab();
  if (activeRole === 'admin') {
    renderAdminUsersTab();
  }
  populateModalUserSelects();
  initCustomDropdowns(document);
  initCustomDatepickers(document);
  initSearchClearButtons(document);
  renderIcons();
}

function getResponsibleOptionsHtml(selectedId = '', emptyLabel = 'Выберите ответственного...') {
  const activeUsers = adminState.users.filter((u) => u.status === 'Active');
  return [
    `<option value="">${escapeHtml(emptyLabel)}</option>`,
    ...activeUsers.map((u) => {
      const sel = u.user_id === selectedId ? 'selected' : '';
      return `<option value="${escapeHtml(u.user_id)}" ${sel}>${escapeHtml(u.full_name)} (${escapeHtml(u.department || 'Общая')})</option>`;
    })
  ].join('');
}

function getClassOptionsHtml(selectedId = '') {
  return [
    '<option value="">Без привязки к классу</option>',
    ...adminState.classes.map((c) => {
      const sel = c.class_id === selectedId ? 'selected' : '';
      return `<option value="${escapeHtml(c.class_id)}" data-name="${escapeHtml(c.name)}" data-stage="${escapeHtml(c.stage)}" ${sel}>${escapeHtml(c.name)} (${escapeHtml(c.stage)})</option>`;
    })
  ].join('');
}

function populateModalUserSelects() {
  const bulkSelect = document.getElementById('bulkResponsibleSelect');
  if (bulkSelect) bulkSelect.innerHTML = getResponsibleOptionsHtml();
  const editSelect = document.getElementById('editEventResponsible');
  if (editSelect) editSelect.innerHTML = getResponsibleOptionsHtml();
}

function renderAdminPlansTab() {
  const container = document.getElementById('tabTable');
  if (!container) return;

  const usersMap = {};
  adminState.users.forEach((u) => {
    usersMap[u.user_id] = u;
  });

  const isAdmin = adminState.activeRole === 'admin';

  container.innerHTML = `
    <div class="admin-stack">
      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Конструктор мероприятий и проектов</h2>
            <p class="section-subtitle">${isAdmin ? 'Школьные мероприятия (приоритет и блокировка дат) и проектные работы' : 'Создание и управление общешкольными мероприятиями'}</p>
          </div>
          <div class="row-actions">
            ${isAdmin ? `
              <div class="segmented-control">
                <button type="button" class="seg-btn ${adminState.constructorMode === 'school' ? 'active' : ''}" data-admin-creator="school">
                  Школьное мероприятие
                </button>
                <button type="button" class="seg-btn ${adminState.constructorMode === 'project' ? 'active' : ''}" data-admin-creator="project">
                  Проектная работа
                </button>
              </div>
            ` : ''}
            ${isAdmin ? `
              <button type="button" class="btn btn-primary btn-sm" data-action="open-excel-import">
                <i data-lucide="file-spreadsheet"></i>
                <span>Импорт плана из Excel (.xlsx)</span>
              </button>
            ` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-bulk-modal">
              <i data-lucide="list-plus"></i>
              <span>Списком</span>
            </button>
          </div>
        </div>

        ${adminState.constructorMode === 'project' && isAdmin ? renderProjectConstructorHtml() : renderSchoolConstructorHtml()}
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Мероприятие</th>
              <th>Направление / Охват</th>
              <th>Ответственный</th>
              <th>Дата / Период</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            ${adminState.events.length === 0 ? `
              <tr>
                <td colspan="6" class="empty-state">План мероприятий пока пуст.</td>
              </tr>
            ` : adminState.events.map((ev) => {
              const resp = usersMap[ev.responsible_id];
              const respName = resp ? resp.full_name : (ev.responsible_id || '—');
              const badge = getStatusBadgeInfo(ev.status, isEventOverdue(ev));
              const cat = normalizeCategory(ev.category);
              const subInfo = cat === 'school'
                ? getScopeLabel(ev.scope || 'all')
                : (ev.class_name || ev.department || '—');
              const dateLabel = ev.project_type === 'long' && ev.start_date && ev.end_date
                ? `${formatDateRu(ev.start_date)} — ${formatDateRu(ev.end_date)}`
                : formatDateRu(ev.date);

              return `
                <tr>
                  <td class="td-primary">
                    <div class="cell-title">${escapeHtml(ev.short_title)}</div>
                    <div class="cell-sub">${escapeHtml(ev.event_id)}${cat === 'project' && ev.project_type === 'long' ? ` • Прогресс ${ev.progress || 0}%` : ''}</div>
                  </td>
                  <td data-label="Направление / Охват">
                    <div>${escapeHtml(getCategoryLabel(cat))}</div>
                    <div class="cell-sub">${escapeHtml(subInfo)}</div>
                  </td>
                  <td data-label="Ответственный">
                    <div>${escapeHtml(respName)}</div>
                    ${ev.assistant_id && usersMap[ev.assistant_id] ? `<div class="cell-sub">Помощник: ${escapeHtml(usersMap[ev.assistant_id].full_name)}</div>` : ''}
                  </td>
                  <td data-label="Дата / Период">${escapeHtml(dateLabel)}</td>
                  <td data-label="Статус">
                    <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
                  </td>
                  <td data-label="Действия">
                    <div class="row-actions">
                      <button type="button" class="btn btn-secondary btn-sm" data-action="edit-event" data-event-id="${escapeHtml(ev.event_id)}">
                        <i data-lucide="pencil"></i>
                        <span>Изменить</span>
                      </button>
                      ${isAdmin ? `
                        <button type="button" class="btn btn-ghost btn-sm" data-action="delete-event" data-event-id="${escapeHtml(ev.event_id)}">
                          <i data-lucide="trash-2"></i>
                        </button>
                      ` : ''}
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  if (adminState.constructorMode === 'project' && isAdmin) {
    renderProjectTypeSection();
    bindProjectAssigneeAssistantPair();
  }
  initCustomDropdowns(container);
}

function bindProjectAssigneeAssistantPair() {
  const respSelect = document.getElementById('prjResponsible');
  const asstSelect = document.getElementById('prjAssistant');
  if (!respSelect || !asstSelect) return;

  const syncPair = (changedSource) => {
    const respVal = String(respSelect.value || '').trim();
    const asstVal = String(asstSelect.value || '').trim();
    if (changedSource === 'responsible' && respVal && asstVal === respVal) {
      asstSelect.value = '';
    } else if (changedSource === 'assistant' && asstVal && respVal === asstVal) {
      asstSelect.value = '';
      showToast('Ответственный и учитель-помощник не могут быть одним и тем же сотрудником.', 'warn');
    }

    const activeResp = String(respSelect.value || '').trim();
    const activeAsst = String(asstSelect.value || '').trim();
    Array.from(asstSelect.options).forEach((opt) => {
      const hide = Boolean(opt.value && activeResp && opt.value === activeResp);
      opt.hidden = hide;
      opt.disabled = hide;
    });
    Array.from(respSelect.options).forEach((opt) => {
      const hide = Boolean(opt.value && activeAsst && opt.value === activeAsst);
      opt.hidden = hide;
      opt.disabled = hide;
    });
    syncCustomDropdown(respSelect);
    syncCustomDropdown(asstSelect);
  };

  respSelect.addEventListener('change', () => syncPair('responsible'));
  asstSelect.addEventListener('change', () => syncPair('assistant'));
  syncPair('init');
}

function renderSchoolConstructorHtml() {
  return `
    <form id="schoolEventForm">
      <div class="form-grid-3">
        <div class="form-group">
          <label>Название школьного мероприятия</label>
          <input id="schTitle" name="short_title" type="text" class="input" placeholder="Например: День учителя" required />
        </div>
        <div class="form-group">
          <label>Охват звена</label>
          <select id="schScope" name="scope" class="select" required>
            <option value="all">Вся школа</option>
            <option value="junior">Младшая школа</option>
            <option value="senior">Старшая школа</option>
          </select>
        </div>
        <div class="form-group">
          <label>Ответственное лицо</label>
          <select id="schResponsible" name="responsible_id" class="select" required>
            ${getResponsibleOptionsHtml()}
          </select>
        </div>
        <div class="form-group">
          <label>Дата начала</label>
          <input id="schStartDate" name="start_date" type="date" class="input" required />
        </div>
        <div class="form-group">
          <label>Дата окончания (для 1 дня — та же)</label>
          <input id="schEndDate" name="end_date" type="date" class="input" />
        </div>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary">
          <i data-lucide="plus"></i>
          <span>Создать школьное мероприятие</span>
        </button>
      </div>
    </form>
  `;
}

function renderProjectConstructorHtml() {
  return `
    <form id="projectEventForm">
      <div class="form-grid-3">
        <div class="form-group">
          <label>Название проекта</label>
          <input id="prjTitle" name="short_title" type="text" class="input" placeholder="Например: Научная выставка" required />
        </div>
        <div class="form-group">
          <label>Класс (опционально)</label>
          <select id="prjClass" name="class_id" class="select">
            ${getClassOptionsHtml()}
          </select>
        </div>
        <div class="form-group">
          <label>Ответственный учитель</label>
          <select id="prjResponsible" name="responsible_id" class="select" required>
            ${getResponsibleOptionsHtml()}
          </select>
        </div>
        <div class="form-group">
          <label>Учитель-помощник (опционально)</label>
          <select id="prjAssistant" name="assistant_id" class="select">
            ${getResponsibleOptionsHtml('', 'Без помощника')}
          </select>
        </div>
        <div class="form-group">
          <label>Тип проектной работы</label>
          <div class="weekday-chips">
            <label class="weekday-chip">
              <input type="radio" name="project_type" value="short" ${adminState.projectType === 'short' ? 'checked' : ''} />
              <span>Краткосрочная (1 день)</span>
            </label>
            <label class="weekday-chip">
              <input type="radio" name="project_type" value="long" ${adminState.projectType === 'long' ? 'checked' : ''} />
              <span>Долгосрочная (период)</span>
            </label>
          </div>
        </div>
      </div>

      <div id="projectTypeDetails"></div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">
          <i data-lucide="plus"></i>
          <span>Создать проектную работу</span>
        </button>
      </div>
    </form>
  `;
}

function renderProjectTypeSection() {
  const box = document.getElementById('projectTypeDetails');
  if (!box) return;

  if (adminState.projectType === 'short') {
    box.innerHTML = `
      <div class="form-grid" style="margin-top: 8px;">
        <div class="form-group">
          <label>Дата проведения (1 свободный день)</label>
          <input id="prjShortDate" name="date" type="date" class="input" required />
        </div>
      </div>
    `;
    return;
  }

  box.innerHTML = `
    <div style="margin-top: 10px; padding: 16px; border: 1px solid var(--border-hairline); border-radius: var(--radius-sm); background: var(--bg-subtle);">
      <div class="form-grid">
        <div class="form-group">
          <label>Дата начала периода</label>
          <input id="prjStartDate" name="start_date" type="date" class="input" required />
        </div>
        <div class="form-group">
          <label>Дата финальной сдачи</label>
          <input id="prjEndDate" name="end_date" type="date" class="input" required />
        </div>
      </div>

      <div class="form-group">
        <label>Генератор дат подготовки по дням недели</label>
        <div class="weekday-chips">
          ${[
            { day: 1, label: 'Пн' },
            { day: 2, label: 'Вт' },
            { day: 3, label: 'Ср' },
            { day: 4, label: 'Чт' },
            { day: 5, label: 'Пт' },
            { day: 6, label: 'Сб' }
          ].map((w) => `
            <label class="weekday-chip">
              <input type="checkbox" data-weekday-cb="${w.day}" value="${w.day}" />
              <span>${w.label}</span>
            </label>
          `).join('')}
        </div>
      </div>

      <div class="form-group" style="margin-bottom: 0;">
        <label>Или добавьте конкретную дату подготовки вручную</label>
        <div class="row-actions">
          <input id="manualPrepDateInput" type="date" class="input" style="max-width: 220px;" />
          <button type="button" class="btn btn-secondary btn-sm" data-action="add-manual-prep-date">
            <i data-lucide="plus"></i>
            <span>Добавить дату</span>
          </button>
        </div>
        <div id="prepDatesChips" class="prep-dates-list"></div>
      </div>
    </div>
  `;

  document.getElementById('prjStartDate')?.addEventListener('change', regenerateProjectDatesFromWeekdays);
  document.getElementById('prjEndDate')?.addEventListener('change', regenerateProjectDatesFromWeekdays);
  renderPrepDatesChips();
}

function regenerateProjectDatesFromWeekdays() {
  const start = document.getElementById('prjStartDate')?.value || '';
  const end = document.getElementById('prjEndDate')?.value || '';
  const checked = Array.from(document.querySelectorAll('[data-weekday-cb]:checked'))
    .map((cb) => Number(cb.value));

  if (!start || !end || checked.length === 0) {
    renderPrepDatesChips();
    return;
  }

  adminState.prepDates = generateDatesByWeekdays(start, end, checked);
  renderPrepDatesChips();
  renderIcons();
}

function renderPrepDatesChips() {
  const container = document.getElementById('prepDatesChips');
  if (!container) return;

  if (adminState.prepDates.length === 0) {
    container.innerHTML = '<span class="section-subtitle">Этапы подготовки пока не выбраны.</span>';
    return;
  }

  container.innerHTML = adminState.prepDates.map((d) => `
    <span class="prep-date-chip">
      <span>${escapeHtml(formatDateRu(d))}</span>
      <button type="button" data-action="remove-prep-date" data-date="${escapeHtml(d)}" aria-label="Удалить дату">
        <i data-lucide="x"></i>
      </button>
    </span>
  `).join('');
}

function renderAdminUsersTab() {
  const container = document.getElementById('tabAdminUsers');
  if (!container) return;

  container.innerHTML = `
    <div class="admin-stack">
      <div class="section-header">
        <div class="segmented-control" role="tablist" aria-label="Справочники и сотрудники">
          <button type="button" class="seg-btn ${adminState.directorySubTab === 'users' ? 'active' : ''}" data-dir-subtab="users">
            <i data-lucide="users"></i>
            <span>Сотрудники и роли</span>
          </button>
          <button type="button" class="seg-btn ${adminState.directorySubTab === 'classes' ? 'active' : ''}" data-dir-subtab="classes">
            <i data-lucide="graduation-cap"></i>
            <span>Классы школы</span>
          </button>
        </div>

        <div class="row-actions">
          <button type="button" id="bulkUpgradePinsBtn" class="btn btn-secondary btn-sm" data-action="bulk-upgrade-pins">
            <i data-lucide="key-round"></i>
            <span>Обновить всем 6-значные PIN</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="reset-all-caches">
            <i data-lucide="refresh-ccw"></i>
            <span>Синхронизировать и очистить локальный кэш</span>
          </button>
        </div>
      </div>

      ${adminState.directorySubTab === 'classes' ? renderClassesSubTabHtml() : renderUsersSubTabHtml()}
    </div>
  `;

  if (adminState.directorySubTab === 'users') {
    renderUsersListOnly();
  }
}

function renderUsersSubTabHtml() {
  return `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Добавить сотрудника</h2>
          <p class="section-subtitle">Роли доступа, звено учителя и безопасное хеширование PIN</p>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="open-dept-heads-modal">
            <i data-lucide="users"></i>
            <span>Назначить заведующих кафедр</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="open-dir-excel-import">
            <i data-lucide="file-spreadsheet"></i>
            <span>Импорт списка учителей и классов из Excel (.xlsx)</span>
          </button>
        </div>
      </div>

      <form id="addUserForm">
        <div class="form-grid-3">
          <div class="form-group">
            <label>ФИО сотрудника</label>
            <input id="usrFullName" name="fullName" type="text" class="input" placeholder="Иванова Мария Петровна" required />
          </div>
          <div class="form-group">
            <label>Логин</label>
            <input id="usrLogin" name="login" type="text" class="input" placeholder="m.ivanova" required />
          </div>
          <div class="form-group">
            <label>Кафедра</label>
            <select id="usrDepartment" name="department" class="select" required>
              ${FIXED_DEPARTMENTS.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('')}
            </select>
          </div>
          <div class="form-group">
            <label>Звено</label>
            <select id="usrStage" name="stage" class="select" required>
              <option value="Младшая школа">Младшая школа</option>
              <option value="Старшая школа">Старшая школа</option>
              <option value="Оба звена">Оба звена</option>
            </select>
          </div>
          <div class="form-group">
            <label>Роль</label>
            <select id="usrRole" name="role" class="select" required>
              <option value="teacher">Учитель</option>
              <option value="dept_head">Заведующий кафедрой</option>
              <option value="org_admin">Зам. директора по организационной работе</option>
              <option value="director">Директор</option>
            </select>
          </div>
          <div class="form-group">
            <label>PIN-код</label>
            <div class="row-actions" style="flex-wrap: nowrap;">
              <input id="usrPin" name="pin" type="password" inputmode="numeric" minlength="6" maxlength="6" class="input" placeholder="6 цифр" required />
              <button type="button" class="btn btn-secondary btn-sm" data-action="generate-user-pin" title="Сгенерировать случайный PIN">
                <i data-lucide="wand-2"></i>
                <span>Сгенерировать PIN</span>
              </button>
            </div>
          </div>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary">
            <i data-lucide="user-plus"></i>
            <span>Создать сотрудника</span>
          </button>
        </div>
      </form>
    </div>

    <div class="staff-toolbar">
      <div class="direction-pills staff-stage-pills" role="tablist" aria-label="Фильтр по звеньям школы">
        <button type="button" class="direction-pill ${adminState.userStageFilter === 'Младшая школа' ? 'active' : ''}" data-staff-stage="Младшая школа">
          <span>Младшая школа</span>
        </button>
        <button type="button" class="direction-pill ${adminState.userStageFilter === 'Старшая школа' ? 'active' : ''}" data-staff-stage="Старшая школа">
          <span>Старшая школа</span>
        </button>
        <button type="button" class="direction-pill ${adminState.userStageFilter === '' ? 'active' : 'hint-pulse-btn'}" data-staff-stage="">
          <span>Вся школа</span>
        </button>
      </div>
      <div class="staff-toolbar-right">
        <div class="input-icon-wrap staff-search-wrap">
          <i data-lucide="search"></i>
          <input id="adminUserSearch" type="text" class="input" placeholder="Поиск по ФИО, логину или классу..." value="${escapeHtml(adminState.userSearch)}" />
        </div>
      </div>
    </div>

    <div id="adminDeptPillsWrap" class="dept-filter-pills"></div>
    <div id="adminSelectedDeptBar" class="hidden"></div>
    <div id="adminUsersListWrap" class="table-wrap"></div>
  `;
  initCustomDropdowns(container);
}

const STAFF_DEPARTMENT_ORDER = FIXED_DEPARTMENTS.slice();

function getStaffSortRank(u) {
  const roles = Array.isArray(u.roles) ? u.roles : [];
  if (roles.includes('admin')) return 0;
  if (roles.includes('director')) return 1;
  if (roles.includes('org_admin')) return 2;
  if (roles.includes('dept_head')) return 3;
  return 4;
}

function buildDeptHeadSelectorHtml(dept) {
  if (!dept || dept === 'Администрация' || dept === 'Другие кафедры') return '';
  const allDeptActive = adminState.users
    .filter((u) => u.status === 'Active' && resolveStaffDepartment(u).toLowerCase() === dept.toLowerCase())
    .sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru'));
  const currentHead = allDeptActive.find((u) => Array.isArray(u.roles) && u.roles.includes('dept_head'));

  return `
    <div class="dept-inline-head-control">
      <label class="dept-inline-head-label">Заведующий кафедрой:</label>
      <select class="select select-sm dept-head-select" data-dept="${escapeHtml(dept)}" aria-label="Заведующий кафедрой ${escapeHtml(dept)}">
        <option value="">— Не назначен —</option>
        ${allDeptActive.map((u) => {
          const selected = currentHead && currentHead.user_id === u.user_id ? 'selected' : '';
          return `<option value="${escapeHtml(u.user_id)}" ${selected}>${escapeHtml(u.full_name)}</option>`;
        }).join('')}
      </select>
    </div>
  `;
}

function renderUsersListOnly() {
  const wrap = document.getElementById('adminUsersListWrap');
  const deptPillsWrap = document.getElementById('adminDeptPillsWrap');
  const selectedDeptBar = document.getElementById('adminSelectedDeptBar');
  if (!wrap) return;

  const baseFiltered = adminState.users.filter((u) => {
    if (String(u.status) === 'Archived') return false;
    const stageVal = String(u.stage || '').trim();
    if (adminState.userStageFilter === 'Младшая школа') {
      if (stageVal !== 'Младшая школа' && stageVal !== 'Оба звена') return false;
    } else if (adminState.userStageFilter === 'Старшая школа') {
      if (stageVal !== 'Старшая школа' && stageVal !== 'Оба звена') return false;
    }
    if (adminState.userSearch) {
      const homeroom = String(u.homeroom_class || u.homeroomClass || '').trim();
      const resolvedDept = resolveStaffDepartment(u);
      const hay = `${u.full_name} ${u.login} ${resolvedDept} ${u.department} ${homeroom}`.toLowerCase();
      if (!hay.includes(adminState.userSearch)) return false;
    }
    return true;
  });

  const grouped = {};
  STAFF_DEPARTMENT_ORDER.forEach((d) => { grouped[d] = []; });
  const otherKey = 'Другие кафедры';

  baseFiltered.forEach((u) => {
    const resolvedDept = resolveStaffDepartment(u);
    const matchedDept = STAFF_DEPARTMENT_ORDER.find((d) => d.toLowerCase() === resolvedDept.toLowerCase());
    if (matchedDept) {
      grouped[matchedDept].push(u);
    } else {
      if (!grouped[otherKey]) grouped[otherKey] = [];
      grouped[otherKey].push(u);
    }
  });

  if (deptPillsWrap) {
    const pillsHtml = [
      ...STAFF_DEPARTMENT_ORDER.map((dept) => {
        const count = grouped[dept] ? grouped[dept].length : 0;
        return `
          <button type="button" class="dept-tab-pill ${adminState.userDeptFilter === dept ? 'active' : ''}" data-staff-dept="${escapeHtml(dept)}">
            <span>${escapeHtml(dept)}</span>
            <span class="dept-tab-count">${count}</span>
          </button>
        `;
      }),
      ...(grouped[otherKey] && grouped[otherKey].length > 0
        ? [`
          <button type="button" class="dept-tab-pill ${adminState.userDeptFilter === otherKey ? 'active' : ''}" data-staff-dept="${otherKey}">
            <span>${otherKey}</span>
            <span class="dept-tab-count">${grouped[otherKey].length}</span>
          </button>
        `]
        : []),
      `<button type="button" class="dept-tab-pill ${adminState.userDeptFilter === '' ? 'active' : 'hint-pulse-btn'}" data-staff-dept="">
        <span>Все кафедры</span>
        <span class="dept-tab-count">${baseFiltered.length}</span>
      </button>`
    ];
    deptPillsWrap.innerHTML = pillsHtml.join('');
  }

  const isSingleDept = adminState.userDeptFilter !== '';
  if (selectedDeptBar) {
    if (isSingleDept && adminState.userDeptFilter !== 'Администрация' && adminState.userDeptFilter !== otherKey) {
      const deptCount = (grouped[adminState.userDeptFilter] || []).length;
      selectedDeptBar.className = 'card selected-dept-bar';
      selectedDeptBar.innerHTML = `
        <div class="dept-group-title-wrap">
          <h3 class="section-title">${escapeHtml(adminState.userDeptFilter)}</h3>
          <span class="dept-count-badge">${deptCount}</span>
        </div>
        ${buildDeptHeadSelectorHtml(adminState.userDeptFilter)}
      `;
      initCustomDropdowns(selectedDeptBar);
    } else if (!isSingleDept) {
      selectedDeptBar.className = 'card selected-dept-bar';
      selectedDeptBar.innerHTML = `
        <div class="dept-group-title-wrap">
          <h3 class="section-title">Все кафедры</h3>
          <span class="dept-count-badge">${baseFiltered.length}</span>
        </div>
        <button type="button" id="toggleAllDeptRowsBtn" class="btn btn-secondary btn-sm hint-pulse-btn" data-action="toggle-all-dept-rows">
          <i data-lucide="chevrons-up-down"></i>
          <span>Свернуть все</span>
        </button>
      `;
    } else {
      selectedDeptBar.className = 'hidden';
      selectedDeptBar.innerHTML = '';
    }
  }

  const deptKeysToRender = isSingleDept
    ? [adminState.userDeptFilter]
    : [...STAFF_DEPARTMENT_ORDER, ...(grouped[otherKey] && grouped[otherKey].length > 0 ? [otherKey] : [])];

  const visibleMembersTotal = deptKeysToRender.reduce((acc, d) => acc + (grouped[d] ? grouped[d].length : 0), 0);
  if (visibleMembersTotal === 0) {
    wrap.innerHTML = '<div class="empty-state">Сотрудники по фильтру не найдены.</div>';
    return;
  }

  const sortedClassNames = ensureDefaultClasses(adminState.classes)
    .map((c) => String(c.name || '').trim())
    .filter(Boolean)
    .sort((a, b) => {
      const ma = a.match(/^(\d+)/);
      const mb = b.match(/^(\d+)/);
      if (ma && mb && ma[1] !== mb[1]) return parseInt(ma[1], 10) - parseInt(mb[1], 10);
      return a.localeCompare(b, 'ru');
    });

  const homeroomOwnerByClass = {};
  adminState.users.forEach((usr) => {
    if (String(usr.status) === 'Archived') return;
    const hr = String(usr.homeroom_class || usr.homeroomClass || '').trim();
    if (hr) homeroomOwnerByClass[hr] = usr;
  });

  const renderMemberRow = (u, rowDeptKey = '', isCollapsedRow = false) => {
    const isBlocked = u.status === 'Blocked';
    const rolesArr = Array.isArray(u.roles) ? u.roles : [];
    const isDeptHead = rolesArr.includes('dept_head');
    const roleText = rolesArr.map(getRoleLabel).join(', ');
    const homeroom = String(u.homeroom_class || u.homeroomClass || '').trim();
    const classOpts = sortedClassNames.slice();
    if (homeroom && !classOpts.includes(homeroom)) {
      classOpts.unshift(homeroom);
    }

    return `
      <tr class="dept-member-row ${isCollapsedRow ? 'is-collapsed-row' : ''}" data-dept-group="${escapeHtml(rowDeptKey)}">
        <td class="td-primary">
          <div class="staff-person-stack">
            <span class="staff-person-name">${escapeHtml(u.full_name)}</span>
            <span class="staff-login-sub">${escapeHtml(u.login || '—')}</span>
          </div>
        </td>
        <td data-label="Звено">${escapeHtml(u.stage || '—')}</td>
        <td data-label="Роль">
          <span class="badge ${isDeptHead ? 'badge-dept-head' : 'badge-neutral'}">${escapeHtml(roleText)}</span>
        </td>
        <td data-label="Кл. руководство">
          <select class="select homeroom-select" data-user-id="${escapeHtml(u.user_id)}" aria-label="Классное руководство для ${escapeHtml(u.full_name)}">
            <option value="">— Нет —</option>
            ${classOpts.map((clsName) => {
              const owner = homeroomOwnerByClass[clsName];
              const ownerNote = owner && owner.user_id !== u.user_id
                ? ` (${formatShortTeacherName(owner.full_name)})`
                : '';
              return `<option value="${escapeHtml(clsName)}" ${homeroom === clsName ? 'selected' : ''}>${escapeHtml(clsName + ownerNote)}</option>`;
            }).join('')}
          </select>
        </td>
        <td data-label="Статус">
          <span class="badge ${isBlocked ? 'badge-danger' : 'badge-status-active'}">
            ${isBlocked ? 'Заблокирован' : 'Активен'}
          </span>
        </td>
        <td data-label="Действия">
          <div class="staff-actions-row">
            <button type="button" class="btn btn-secondary btn-icon-sm"
              data-action="view-user-pin"
              data-user-id="${escapeHtml(u.user_id)}"
              title="Показать / скопировать PIN" aria-label="Показать / скопировать PIN">
              <i data-lucide="eye"></i>
            </button>
            <button type="button" class="btn btn-secondary btn-icon-sm"
              data-action="open-edit-user"
              data-user-id="${escapeHtml(u.user_id)}"
              title="Редактировать" aria-label="Редактировать">
              <i data-lucide="pencil"></i>
            </button>
            <button type="button" class="btn btn-ghost btn-icon-sm"
              data-action="delete-user"
              data-user-id="${escapeHtml(u.user_id)}"
              data-user-name="${escapeHtml(u.full_name)}"
              title="Удалить" aria-label="Удалить">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </td>
      </tr>
    `;
  };

  const tableHeaderHtml = `
    <thead>
      <tr>
        <th>Сотрудник</th>
        <th>Звено</th>
        <th>Роль</th>
        <th>Кл. руководство</th>
        <th>Статус</th>
        <th>Действия</th>
      </tr>
    </thead>
  `;

  if (isSingleDept) {
    const dept = adminState.userDeptFilter;
    const members = (grouped[dept] || []).slice().sort((a, b) => {
      const ra = getStaffSortRank(a);
      const rb = getStaffSortRank(b);
      if (ra !== rb) return ra - rb;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru');
    });
    wrap.innerHTML = `
      <table class="data-table staff-table staff-table-fixed">
        ${tableHeaderHtml}
        <tbody>${members.map((m) => renderMemberRow(m, dept, false)).join('')}</tbody>
      </table>
    `;
  } else {
    const accordionSectionsHtml = deptKeysToRender
      .filter((dept) => grouped[dept] && grouped[dept].length > 0)
      .map((dept) => {
        const members = grouped[dept].slice().sort((a, b) => {
          const ra = getStaffSortRank(a);
          const rb = getStaffSortRank(b);
          if (ra !== rb) return ra - rb;
          return String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru');
        });
        const isCollapsed = Boolean(adminState.collapsedAllDepts[dept]);
        return `
          <div class="dept-accordion-section ${isCollapsed ? 'is-collapsed' : ''}" data-dept-group="${escapeHtml(dept)}">
            <div class="dept-accordion-header">
              <div class="dept-group-title-wrap">
                <i data-lucide="chevron-right" class="dept-accordion-chevron"></i>
                <span class="dept-divider-title">${escapeHtml(dept)}</span>
                <span class="dept-count-badge">${members.length}</span>
              </div>
              ${buildDeptHeadSelectorHtml(dept)}
            </div>
            <div class="dept-accordion-panel">
              <div class="dept-accordion-inner">
                <table class="data-table staff-table staff-table-fixed">
                  ${tableHeaderHtml}
                  <tbody>${members.map((m) => renderMemberRow(m, dept, false)).join('')}</tbody>
                </table>
              </div>
            </div>
          </div>
        `;
      }).join('');

    wrap.innerHTML = `<div class="dept-accordion-list">${accordionSectionsHtml}</div>`;
    updateToggleAllDeptRowsBtn();
  }

  initCustomDropdowns(wrap);
  initSearchClearButtons(document.getElementById('tabAdminUsers') || document);
  wrap.classList.remove('soft-fade-in');
  void wrap.offsetWidth;
  wrap.classList.add('soft-fade-in');
  renderIcons();
}

function updateToggleAllDeptRowsBtn() {
  const btn = document.getElementById('toggleAllDeptRowsBtn');
  if (!btn) return;
  const sections = Array.from(document.querySelectorAll('.dept-accordion-section[data-dept-group]'));
  const hasExpanded = sections.some((s) => !s.classList.contains('is-collapsed'));
  const span = btn.querySelector('span');
  if (span) span.textContent = hasExpanded ? 'Свернуть все' : 'Развернуть все';
}

function resolveStageByClassNameOrGrade(nameOrGrade, fallbackStage = 'Младшая школа') {
  const m = String(nameOrGrade || '').trim().match(/^(\d+)/);
  if (m) {
    const num = parseInt(m[1], 10);
    if (num >= 0 && num <= 5) return 'Младшая школа';
    if (num >= 6 && num <= 11) return 'Старшая школа';
  }
  return fallbackStage || 'Младшая школа';
}

function renderClassesSubTabHtml() {
  const juniorClasses = adminState.classes.filter((c) => resolveStageByClassNameOrGrade(c.name, c.stage) === 'Младшая школа');
  const seniorClasses = adminState.classes.filter((c) => resolveStageByClassNameOrGrade(c.name, c.stage) === 'Старшая школа');

  const renderGroup = (title, items) => {
    if (items.length === 0) {
      return `
        <div class="card">
          <div class="section-header">
            <h3 class="section-title">${escapeHtml(title)} (0)</h3>
          </div>
          <p class="section-subtitle">Классов в этом звене пока нет.</p>
        </div>
      `;
    }

    const parallelsMap = {};
    items.forEach((cls) => {
      const m = String(cls.name || '').trim().match(/^(\d+)/);
      const key = m ? m[1] : '—';
      if (!parallelsMap[key]) parallelsMap[key] = [];
      parallelsMap[key].push(cls);
    });

    const sortedKeys = Object.keys(parallelsMap).sort((a, b) => {
      const na = parseInt(a, 10);
      const nb = parseInt(b, 10);
      if (!isNaN(na) && !isNaN(nb)) return na - nb;
      if (!isNaN(na)) return -1;
      if (!isNaN(nb)) return 1;
      return a.localeCompare(b, 'ru');
    });

    const colsHtml = sortedKeys.map((numKey) => {
      const sortedClasses = parallelsMap[numKey].slice().sort((a, b) =>
        String(a.name || '').localeCompare(String(b.name || ''), 'ru')
      );
      return `
        <div class="parallel-column">
          <div class="parallel-header">${escapeHtml(numKey)}</div>
          <div class="parallel-list">
            ${sortedClasses.map((cls) => {
              const hrUser = adminState.users.find(
                (u) => String(u.status) !== 'Archived'
                  && String(u.homeroom_class || u.homeroomClass || '').trim() === String(cls.name || '').trim()
              );
              return `
                <button type="button" class="class-pill" data-action="open-edit-class" data-class-id="${escapeHtml(cls.class_id)}">
                  <span>${escapeHtml(cls.name)}</span>
                  ${hrUser ? `<span class="class-pill-homeroom">${escapeHtml(formatShortTeacherName(hrUser.full_name))}</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="card">
        <div class="section-header">
          <div>
            <h3 class="section-title">${escapeHtml(title)} (${items.length})</h3>
            <p class="section-subtitle">Нажмите на класс для редактирования или удаления</p>
          </div>
        </div>
        <div class="parallel-columns-grid">${colsHtml}</div>
      </div>
    `;
  };

  return `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Быстрое добавление класса</h2>
          <p class="section-subtitle">Добавляйте классы по одному или сразу целую параллель</p>
        </div>
        <button type="button" class="btn btn-secondary" data-action="open-parallel-modal">
          <i data-lucide="layers"></i>
          <span>Быстро создать параллель</span>
        </button>
      </div>

      <form id="addClassForm">
        <div class="form-grid">
          <div class="form-group">
            <label>Название класса</label>
            <input id="clsName" name="name" type="text" class="input" placeholder="Например: 1 «А» или 10 «Б»" required />
          </div>
          <div class="form-group">
            <label>Звено</label>
            <div class="weekday-chips">
              <label class="weekday-chip">
                <input type="radio" name="stage" value="Младшая школа" checked />
                <span>Младшая школа</span>
              </label>
              <label class="weekday-chip">
                <input type="radio" name="stage" value="Старшая школа" />
                <span>Старшая школа</span>
              </label>
            </div>
          </div>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary">
            <i data-lucide="plus"></i>
            <span>Добавить класс</span>
          </button>
        </div>
      </form>
    </div>

    ${renderGroup('Младшая школа', juniorClasses)}
    ${renderGroup('Старшая школа', seniorClasses)}
  `;
}

// === Обработчики API ===

function isSundayIsoAdmin(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
  const p = iso.split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2]).getDay() === 0;
}

async function handleAddSchoolEvent(form) {
  const fd = new FormData(form);
  const startDate = String(fd.get('start_date') || '').trim();
  const endDate = String(fd.get('end_date') || startDate).trim();
  if (isSundayIsoAdmin(startDate)) {
    showToast('Воскресенье — выходной день. Выберите учебный день.', 'warn');
    return;
  }

  try {
    await apiRequest('addEvent', {
      category: 'school',
      short_title: fd.get('short_title'),
      scope: fd.get('scope'),
      responsible_id: fd.get('responsible_id'),
      date: startDate,
      start_date: startDate,
      end_date: endDate,
      stage: getScopeLabel(String(fd.get('scope') || 'all'))
    });
    showToast('Школьное мероприятие добавлено.', 'success');
    form.reset();
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleAddProjectEvent(form) {
  const fd = new FormData(form);
  const projectType = adminState.projectType;
  const classSelect = document.getElementById('prjClass');
  const selectedOpt = classSelect?.selectedOptions?.[0];
  const classId = classSelect?.value || '';
  const className = classId && selectedOpt ? selectedOpt.getAttribute('data-name') : '';
  const classStage = classId && selectedOpt ? selectedOpt.getAttribute('data-stage') : 'Общешкольная';

  const payload = {
    category: 'project',
    project_type: projectType,
    short_title: fd.get('short_title'),
    class_id: classId,
    class_name: className,
    stage: classStage,
    responsible_id: fd.get('responsible_id'),
    assistant_id: fd.get('assistant_id') || ''
  };
  if (payload.assistant_id && payload.assistant_id === payload.responsible_id) {
    showToast('Ответственный и учитель-помощник не могут быть одним и тем же сотрудником.', 'warn');
    return;
  }

  if (projectType === 'short') {
    const singleDate = String(fd.get('date') || '').trim();
    if (isSundayIsoAdmin(singleDate)) {
      showToast('Воскресенье — выходной день. Выберите учебный день.', 'warn');
      return;
    }
    const conflict = findBlockingSchoolEvent(adminState.events, singleDate, classStage === 'Общешкольная' ? 'all' : classStage);
    if (conflict) {
      showToast(`Дата ${formatDateRu(singleDate)} занята общешкольным мероприятием «${conflict.short_title}».`, 'error');
      return;
    }
    payload.date = singleDate;
    payload.start_date = singleDate;
    payload.end_date = singleDate;
  } else {
    const startDate = String(fd.get('start_date') || '').trim();
    const endDate = String(fd.get('end_date') || '').trim();
    if (!startDate || !endDate || startDate > endDate) {
      showToast('Проверьте даты начала и финальной сдачи проекта.', 'warn');
      return;
    }
    payload.date = endDate;
    payload.start_date = startDate;
    payload.end_date = endDate;
    payload.prep_dates = adminState.prepDates.slice();
  }

  try {
    await apiRequest('addEvent', payload);
    showToast('Проектная работа создана.', 'success');
    adminState.prepDates = [];
    form.reset();
    renderProjectTypeSection();
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleBulkAddEvents(form) {
  const fd = new FormData(form);
  const rawText = String(fd.get('topics') || '');
  const lines = rawText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  if (lines.length === 0) {
    showToast('Введите хотя бы одну тему (по одной в строке).', 'warn');
    return;
  }

  const category = normalizeCategory(fd.get('category'));
  const department = String(fd.get('department') || '').trim();
  const responsibleId = String(fd.get('responsible_id') || '');
  const date = String(fd.get('date') || '');

  const events = lines.map((title) => ({
    category,
    department,
    responsible_id: responsibleId,
    short_title: title,
    date
  }));

  try {
    const res = await apiRequest('bulkAddEvents', { events });
    showToast(`Добавлено мероприятий: ${res.data.count}`, 'success');
    form.reset();
    closeModal('bulkEventsModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openEditEventModal(eventId) {
  const ev = adminState.events.find((item) => item.event_id === eventId);
  if (!ev) return;

  document.getElementById('editEventId').value = ev.event_id;
  document.getElementById('editEventTitle').value = ev.short_title || '';
  document.getElementById('editEventCategory').value = getCategoryLabel(ev.category);
  document.getElementById('editEventDepartment').value = ev.department || '';
  document.getElementById('editEventResponsible').innerHTML = getResponsibleOptionsHtml(ev.responsible_id);
  document.getElementById('editEventDate').value = ev.date || '';
  document.getElementById('editEventStatus').value = ev.status || 'Pending';

  openModal('editEventModal');
}

async function handleUpdateEvent(form) {
  const fd = new FormData(form);
  try {
    await apiRequest('updateEvent', {
      event_id: fd.get('event_id'),
      short_title: fd.get('short_title'),
      category: normalizeCategory(fd.get('category')),
      department: fd.get('department'),
      responsible_id: fd.get('responsible_id'),
      date: fd.get('date'),
      status: fd.get('status')
    });
    showToast('Мероприятие обновлено.', 'success');
    closeModal('editEventModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleDeleteEvent(eventId) {
  if (!eventId) return;
  if (!window.confirm(`Удалить мероприятие ${eventId}? Это действие нельзя отменить.`)) return;
  try {
    await apiRequest('deleteEvent', { event_id: eventId });
    showToast(`Мероприятие ${eventId} удалено.`, 'success');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleAddUser(form) {
  const fd = new FormData(form);
  const loginVal = String(fd.get('login') || '').trim();
  const roleVal = String(fd.get('role') || 'teacher').trim().toLowerCase();
  const pinVal = String(fd.get('pin') || '').trim();
  const isAdminTarget = roleVal === 'admin' || loginVal.toLowerCase() === 'admin';
  const pinErr = validateStaffPinInput(pinVal, isAdminTarget);
  if (pinErr) {
    showToast(pinErr, 'warn');
    return;
  }
  try {
    const res = await apiRequest('addUser', {
      fullName: fd.get('fullName'),
      login: loginVal,
      department: fd.get('department'),
      stage: fd.get('stage'),
      role: roleVal,
      pin: pinVal
    });
    if (res.data && res.data.user_id) saveKnownPin(res.data.user_id, pinVal);
    if (loginVal) saveKnownPin(loginVal, pinVal);
    showToast('Сотрудник успешно создан.', 'success');
    form.reset();
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleToggleUserStatus(userId, nextStatus) {
  try {
    await apiRequest('updateUser', { user_id: userId, status: nextStatus });
    showToast(`Статус сотрудника обновлён на ${nextStatus}.`, 'success');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openResetPinModal(userId, userName) {
  document.getElementById('resetPinUserId').value = userId;
  document.getElementById('resetPinUserName').textContent = userName || userId;
  document.getElementById('resetPinInput').value = '';
  openModal('resetPinModal');
}

async function handleResetPinSubmit(form) {
  const fd = new FormData(form);
  const uid = String(fd.get('user_id') || '').trim();
  const newPin = String(fd.get('newPin') || '').trim();
  try {
    await apiRequest('resetUserPin', {
      user_id: uid,
      newPin
    });
    saveKnownPin(uid, newPin);
    showToast('PIN-код сброшен, активные сессии сотрудника завершены.', 'success');
    closeModal('resetPinModal');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleAddClass(form) {
  const fd = new FormData(form);
  try {
    await apiRequest('addClass', {
      name: fd.get('name'),
      stage: fd.get('stage')
    });
    showToast('Класс добавлен в справочник.', 'success');
    form.reset();
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleDeleteClass(classId) {
  if (!classId) return false;
  const cls = adminState.classes.find((c) => c.class_id === classId);
  const label = cls ? cls.name : classId;
  if (!window.confirm(`Удалить класс «${label}» из справочника?`)) return false;
  try {
    await apiRequest('deleteClass', { class_id: classId });
    showToast('Класс удалён.', 'success');
    if (onRefreshAll) await onRefreshAll();
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  }
}

// === Умный импорт из Excel (.xlsx) с Pre-flight проверкой конфликтов ===

function openExcelImportModal() {
  adminState.excelValidPayloads = [];
  const fileInput = document.getElementById('excelFileInput');
  const fileNameLabel = document.getElementById('excelFileNameLabel');
  const previewSection = document.getElementById('excelPreviewSection');
  const uploadBtn = document.getElementById('excelUploadValidBtn');

  if (fileInput) fileInput.value = '';
  if (fileNameLabel) fileNameLabel.textContent = 'Проверка дат, учителей, классов и наложений выполнится мгновенно';
  if (previewSection) previewSection.classList.add('hidden');
  if (uploadBtn) {
    uploadBtn.classList.add('hidden');
    uploadBtn.disabled = true;
  }

  openModal('excelImportModal');
  renderIcons();
}

function handleDownloadExcelTemplate() {
  if (!window.XLSX) {
    showToast('Библиотека Excel (SheetJS) ещё загружается. Попробуйте через секунду.', 'warn');
    return;
  }

  const activeTeachers = adminState.users.filter((u) => u.status === 'Active');
  const sampleTeacher1 = activeTeachers[0] ? (activeTeachers[0].login || activeTeachers[0].full_name) : 'teacher1';
  const sampleTeacher2 = activeTeachers[1] ? (activeTeachers[1].login || activeTeachers[1].full_name) : '';
  const sampleClass = adminState.classes[0] ? adminState.classes[0].name : '5 «А»';

  const planRows = [
    [
      'Дата (ДД.ММ.ГГГГ)',
      'Тип (Школьное / С классом)',
      'Название мероприятия',
      'Класс или Охват (Младшая / Старшая / Вся школа)',
      'Ответственный (Логин или ФИО)',
      'Помощник (Логин или ФИО, необязательно)'
    ],
    ['18.12.2026', 'Школьное', 'Новогодний праздник', 'Старшая школа', sampleTeacher1, ''],
    ['19.12.2026', 'С классом', 'Открытый урок по математике', sampleClass, sampleTeacher1, sampleTeacher2]
  ];

  const refRows = [
    ['--- УЧИТЕЛЯ И СОТРУДНИКИ ---', '', '', ''],
    ['ФИО', 'Логин', 'Кафедра', 'Звено']
  ];
  activeTeachers.forEach((u) => {
    refRows.push([u.full_name || '', u.login || '', u.department || '', u.stage || '']);
  });
  refRows.push(['', '', '', '']);
  refRows.push(['--- СПРАВОЧНИК КЛАССОВ ---', '', '', '']);
  refRows.push(['Название класса', 'Звено', '', '']);
  adminState.classes.forEach((c) => {
    refRows.push([c.name || '', c.stage || '', '', '']);
  });

  const wb = window.XLSX.utils.book_new();
  const wsPlan = window.XLSX.utils.aoa_to_sheet(planRows);
  wsPlan['!cols'] = [
    { wch: 18 }, { wch: 24 }, { wch: 32 }, { wch: 36 }, { wch: 28 }, { wch: 28 }
  ];
  const wsRef = window.XLSX.utils.aoa_to_sheet(refRows);
  wsRef['!cols'] = [{ wch: 30 }, { wch: 20 }, { wch: 22 }, { wch: 18 }];

  window.XLSX.utils.book_append_sheet(wb, wsPlan, 'План_мероприятий');
  window.XLSX.utils.book_append_sheet(wb, wsRef, 'Справочник_для_справки');
  window.XLSX.writeFile(wb, 'NGS_Shablon_Plana.xlsx');
}

async function handleExcelFileSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  if (!window.XLSX) {
    showToast('Библиотека Excel (SheetJS) не загружена.', 'error');
    return;
  }

  const label = document.getElementById('excelFileNameLabel');
  if (label) label.textContent = `Файл: ${file.name}`;

  try {
    const buffer = await file.arrayBuffer();
    const wb = window.XLSX.read(buffer, { type: 'array', cellDates: true });
    const sheetName = wb.SheetNames.includes('План_мероприятий')
      ? 'План_мероприятий'
      : wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const rawRows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

    const parsedRows = [];
    // Пропускаем заголовок (индекс 0)
    for (let i = 1; i < rawRows.length; i++) {
      const cells = rawRows[i];
      if (!Array.isArray(cells) || cells.every((c) => String(c || '').trim() === '')) {
        continue;
      }

      const rowNum = i + 1;
      const dateParsed = parseExcelDateCell(cells[0]);
      const rawType = String(cells[1] || '').trim();
      const title = String(cells[2] || '').trim();
      const classOrScope = String(cells[3] || '').trim();
      const rawResp = String(cells[4] || '').trim();
      const rawAsst = String(cells[5] || '').trim();

      const errors = [];
      if (!dateParsed) {
        errors.push('Некорректная дата (ожидается ДД.ММ.ГГГГ)');
      }

      const catKey = parseExcelEventType(rawType);
      if (!catKey) {
        errors.push('Неизвестный тип (укажите «Школьное» или «С классом»)');
      }

      if (!title) {
        errors.push('Не указано название мероприятия');
      }

      const respUser = findUserByLoginOrName(rawResp);
      if (!respUser) {
        errors.push(`Ответственный «${rawResp || 'пусто'}» не найден в базе`);
      }

      let asstUser = null;
      if (rawAsst) {
        asstUser = findUserByLoginOrName(rawAsst);
        if (!asstUser) {
          errors.push(`Помощник «${rawAsst}» не найден в базе`);
        }
      }

      let scopeVal = '';
      let classObj = null;
      if (catKey === 'school') {
        scopeVal = parseExcelScope(classOrScope);
        if (!scopeVal) {
          errors.push('Укажите охват: «Младшая школа», «Старшая школа» или «Вся школа»');
        }
      } else if (catKey === 'class') {
        classObj = findClassByName(classOrScope);
        if (!classObj) {
          errors.push(`Класс «${classOrScope || 'пусто'}» не найден в справочнике`);
        }
      }

      parsedRows.push({
        rowNum,
        isoDate: dateParsed ? dateParsed.iso : '',
        displayDate: dateParsed ? dateParsed.display : String(cells[0] || ''),
        catKey,
        title,
        classOrScope,
        respUser,
        asstUser,
        scopeVal,
        classObj,
        errors
      });
    }

    // Двухпроходная проверка конфликтов: учитываем и базу, и школьные события внутри самого Excel
    const excelSchoolEvents = parsedRows
      .filter((r) => r.errors.length === 0 && r.catKey === 'school')
      .map((r) => ({
        category: 'school',
        date: r.isoDate,
        start_date: r.isoDate,
        end_date: r.isoDate,
        scope: r.scopeVal,
        short_title: r.title
      }));

    const existingSchoolEvents = adminState.events.filter(
      (ev) => normalizeCategory(ev.category) === 'school'
    );
    const allSchoolEvents = existingSchoolEvents.concat(excelSchoolEvents);

    const validPayloads = [];
    parsedRows.forEach((r) => {
      if (r.errors.length === 0 && r.catKey === 'class') {
        const classScope = normalizeScope(r.classObj.stage);
        const conflict = findBlockingSchoolEvent(allSchoolEvents, r.isoDate, classScope);
        if (conflict) {
          r.errors.push(
            `Конфликт — в этот день проходит общешкольное мероприятие «${conflict.short_title}» (${getScopeLabel(conflict.scope || 'all')})`
          );
        }
      }

      if (r.errors.length === 0) {
        validPayloads.push({
          category: r.catKey,
          date: r.isoDate,
          start_date: r.isoDate,
          end_date: r.isoDate,
          short_title: r.title,
          responsible_id: r.respUser.user_id,
          assistant_id: r.asstUser ? r.asstUser.user_id : '',
          department: r.respUser.department || '',
          scope: r.catKey === 'school' ? r.scopeVal : '',
          class_id: r.classObj ? r.classObj.class_id : '',
          class_name: r.classObj ? r.classObj.name : '',
          stage: r.classObj ? r.classObj.stage : (r.catKey === 'school' ? getScopeLabel(r.scopeVal) : 'Общешкольная')
        });
      }
    });

    adminState.excelValidPayloads = validPayloads;
    const errorCount = parsedRows.length - validPayloads.length;
    renderExcelPreview(parsedRows, parsedRows.length, validPayloads.length, errorCount);
  } catch (err) {
    showToast('Не удалось прочитать Excel-файл: ' + err.message, 'error');
  }
}

function parseExcelDateCell(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return { iso: `${y}-${m}-${d}`, display: `${d}.${m}.${y}` };
  }
  if (typeof val === 'number' && window.XLSX?.SSF?.parse_date_code) {
    const parsed = window.XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const y = String(parsed.y);
      const m = String(parsed.m).padStart(2, '0');
      const d = String(parsed.d).padStart(2, '0');
      return { iso: `${y}-${m}-${d}`, display: `${d}.${m}.${y}` };
    }
  }
  const str = String(val || '').trim();
  const ruMatch = str.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (ruMatch) {
    const d = ruMatch[1].padStart(2, '0');
    const m = ruMatch[2].padStart(2, '0');
    const y = ruMatch[3];
    const dt = new Date(`${y}-${m}-${d}T00:00:00`);
    if (!isNaN(dt.getTime()) && dt.getMonth() + 1 === Number(m) && dt.getDate() === Number(d)) {
      return { iso: `${y}-${m}-${d}`, display: `${d}.${m}.${y}` };
    }
  }
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return { iso: str, display: `${d}.${m}.${y}` };
  }
  return null;
}

function parseExcelEventType(raw) {
  const low = String(raw || '').trim().toLowerCase();
  if (low === 'школьное' || low === 'school' || low === 'школьное мероприятие') return 'school';
  if (low === 'с классом' || low === 'классное' || low === 'class' || low === 'мероприятия с классом') return 'class';
  return '';
}

function parseExcelScope(raw) {
  const low = String(raw || '').trim().toLowerCase();
  if (!low) return '';
  if (low.includes('младш') || low === 'junior') return 'junior';
  if (low.includes('старш') || low === 'senior') return 'senior';
  if (low.includes('вся') || low === 'все' || low === 'all') return 'all';
  return '';
}

function findUserByLoginOrName(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  return adminState.users.find((u) => {
    if (u.status !== 'Active') return false;
    const login = String(u.login || '').trim().toLowerCase();
    const name = String(u.full_name || '').trim().toLowerCase();
    return (login && login === q) || (name && name === q);
  }) || null;
}

function findClassByName(query) {
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[«»"'\s]+/g, '');
  const q = norm(query);
  if (!q) return null;
  return adminState.classes.find((c) => norm(c.name) === q) || null;
}

function renderExcelPreview(rows, total, validCount, errorCount) {
  const section = document.getElementById('excelPreviewSection');
  const statsBar = document.getElementById('excelStatsBar');
  const tbody = document.getElementById('excelPreviewBody');
  const uploadBtn = document.getElementById('excelUploadValidBtn');

  if (section) section.classList.remove('hidden');
  if (statsBar) {
    statsBar.innerHTML = `
      <span>Всего строк: ${total}</span>
      <span class="badge badge-done">Готово к загрузке: ${validCount}</span>
      <span class="badge ${errorCount > 0 ? 'badge-danger' : 'badge-neutral'}">Конфликтов / ошибок: ${errorCount}</span>
    `;
  }

  if (tbody) {
    tbody.innerHTML = rows.length === 0
      ? '<tr><td colspan="4" class="empty-state">В файле не найдено строк для импорта.</td></tr>'
      : rows.map((r) => {
          const isErr = r.errors.length > 0;
          const respText = r.respUser ? r.respUser.full_name : '—';
          const asstText = r.asstUser ? ` • Помощник: ${r.asstUser.full_name}` : '';
          return `
            <tr class="${isErr ? 'import-row-error' : ''}">
              <td class="td-primary">
                <div class="cell-title">Строка ${r.rowNum}</div>
              </td>
              <td data-label="Дата / Тип">
                <div>${escapeHtml(r.displayDate)}</div>
                <div class="cell-sub">${escapeHtml(r.catKey ? getCategoryLabel(r.catKey) : '—')}</div>
              </td>
              <td data-label="Мероприятие">
                <div class="cell-title">${escapeHtml(r.title || '—')}</div>
                <div class="cell-sub">${escapeHtml(r.classOrScope || '—')} • ${escapeHtml(respText)}${escapeHtml(asstText)}</div>
                ${isErr ? `<div class="import-error-text">Строка ${r.rowNum} (${escapeHtml(r.displayDate)}): ${escapeHtml(r.errors.join('; '))}</div>` : ''}
              </td>
              <td data-label="Статус проверки">
                <span class="badge ${isErr ? 'badge-danger' : 'badge-done'}">
                  ${isErr ? 'Конфликт / Ошибка' : 'Готово'}
                </span>
              </td>
            </tr>
          `;
        }).join('');
  }

  if (uploadBtn) {
    uploadBtn.classList.toggle('hidden', validCount === 0);
    uploadBtn.disabled = validCount === 0;
    const span = uploadBtn.querySelector('span');
    if (span) span.textContent = `Загрузить корректные мероприятия (${validCount} шт.)`;
  }
  renderIcons();
}

async function handleExcelUploadValid() {
  const payloads = adminState.excelValidPayloads;
  if (!Array.isArray(payloads) || payloads.length === 0) return;

  const btn = document.getElementById('excelUploadValidBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span><span>Загрузка (${payloads.length} шт.)...</span>`;
  }

  try {
    const res = await apiRequest('bulkCreateEvents', { eventsArray: payloads });
    showToast(`Успешно импортировано мероприятий: ${res.data.count}`, 'success');
    closeModal('excelImportModal');
    adminState.excelValidPayloads = [];
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message || 'Ошибка пакетной загрузки.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="check-circle-2"></i><span>Загрузить корректные мероприятия</span>';
      renderIcons();
    }
  }
}

// === Расширенный CRUD сотрудников, классов, параллелей, сброс кэша и импорт справочников ===

function openEditUserModal(userId) {
  const user = adminState.users.find((u) => u.user_id === userId);
  if (!user) return;

  const isTargetAdmin = Array.isArray(user.roles) && user.roles.includes('admin');
  document.getElementById('editUserId').value = user.user_id;
  document.getElementById('editUserIdLabel').textContent = `Логин: ${user.login || '—'}`;
  document.getElementById('editUserFullName').value = user.full_name || '';

  const deptSelect = document.getElementById('editUserDepartment');
  if (deptSelect) {
    const userDept = resolveStaffDepartment(user);
    const opts = FIXED_DEPARTMENTS.slice();
    if (userDept && !opts.includes(userDept)) {
      opts.push(userDept);
    }
    deptSelect.innerHTML = opts.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('');
    deptSelect.value = userDept || FIXED_DEPARTMENTS[0];
  }

  document.getElementById('editUserStage').value = user.stage || 'Младшая школа';
  document.getElementById('editUserStatus').value = user.status === 'Blocked' ? 'Blocked' : 'Active';

  const roleGroup = document.getElementById('editUserRoleGroup');
  const roleSelect = document.getElementById('editUserRole');
  if (roleGroup && roleSelect) {
    roleGroup.classList.toggle('hidden', isTargetAdmin);
    roleSelect.disabled = isTargetAdmin;
    if (!isTargetAdmin) {
      roleSelect.value = (user.roles && user.roles[0]) || 'teacher';
    }
  }

  openModal('editUserModal');
  initCustomDropdowns(document.getElementById('editUserModal'));
  renderIcons();
}

async function handleEditUserSubmit(form) {
  const fd = new FormData(form);
  const payload = {
    user_id: fd.get('user_id'),
    fullName: fd.get('fullName'),
    department: fd.get('department'),
    stage: fd.get('stage'),
    status: fd.get('status')
  };
  const roleVal = fd.get('role');
  if (roleVal) {
    payload.role = roleVal;
  }

  try {
    await apiRequest('updateUser', payload);
    showToast('Данные сотрудника обновлены.', 'success');
    closeModal('editUserModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleDeleteUser(userId, userName) {
  if (!userId) return;
  if (!window.confirm(`Удалить сотрудника «${userName || userId}»? Активные сессии будут завершены.`)) {
    return;
  }
  try {
    await apiRequest('deleteUser', { user_id: userId });
    showToast('Сотрудник переведён в архив.', 'success');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openEditClassModal(classId) {
  const cls = adminState.classes.find((c) => c.class_id === classId);
  if (!cls) return;

  document.getElementById('editClassId').value = cls.class_id;
  document.getElementById('editClassName').value = cls.name || '';
  document.getElementById('editClassStage').value = cls.stage || 'Младшая школа';

  openModal('editClassModal');
  renderIcons();
}

async function handleEditClassSubmit(form) {
  const fd = new FormData(form);
  try {
    await apiRequest('updateClass', {
      class_id: fd.get('class_id'),
      name: fd.get('name'),
      stage: fd.get('stage')
    });
    showToast('Класс обновлён.', 'success');
    closeModal('editClassModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleParallelClassSubmit(form) {
  const fd = new FormData(form);
  const grade = String(fd.get('grade') || '').trim();
  const stage = resolveStageByClassNameOrGrade(grade, String(fd.get('stage') || '').trim());
  const letters = fd.getAll('letters').map((l) => String(l).trim()).filter(Boolean);

  if (!grade || letters.length === 0) {
    showToast('Укажите номер параллели и выберите хотя бы одну букву.', 'warn');
    return;
  }

  const classesArray = letters.map((letter) => ({
    name: `${grade} «${letter}»`,
    stage
  }));

  try {
    const res = await apiRequest('bulkCreateClasses', { classesArray });
    showToast(`Создано классов в параллели: ${res.data.count}`, 'success');
    form.reset();
    closeModal('parallelClassModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleResetAllCaches() {
  try {
    await apiRequest('resetServerCache', {});
    clearAllLocalCaches();
    showToast('Локальный и серверный кэш очищены. Обновление данных...', 'success');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message || 'Не удалось сбросить кэш.', 'error');
  }
}

function openDirectoryExcelModal() {
  adminState.dirParsedUsers = [];
  adminState.dirParsedClasses = [];
  const input = document.getElementById('directoryExcelInput');
  const label = document.getElementById('directoryExcelLabel');
  const bar = document.getElementById('directoryPreviewBar');
  const btn = document.getElementById('directoryUploadBtn');

  if (input) input.value = '';
  if (label) label.textContent = 'Листы «Сотрудники» и «Классы» будут проверены автоматически';
  if (bar) bar.classList.add('hidden');
  if (btn) {
    btn.classList.add('hidden');
    btn.disabled = true;
  }
  openModal('excelDirectoryImportModal');
  renderIcons();
}

function handleDownloadDirectoryTemplate() {
  if (!window.XLSX) {
    showToast('Библиотека Excel (SheetJS) ещё загружается.', 'warn');
    return;
  }

  const usersSheetRows = [
    ['ФИО сотрудника', 'Логин', 'Кафедра', 'Звено', 'Роль', 'Классное руководство', 'PIN-код', 'Статус'],
    ['Гончарова Елена Викторовна', 'e.goncharova', 'Начальные классы', 'Младшая школа', 'Учитель', '0 «А»', '2824', 'Активен']
  ];
  const classesSheetRows = [
    ['Класс', 'Звено'],
    ['0 «А»', 'Младшая школа']
  ];

  const wb = window.XLSX.utils.book_new();
  const wsUsers = window.XLSX.utils.aoa_to_sheet(usersSheetRows);
  wsUsers['!cols'] = [
    { wch: 30 }, { wch: 18 }, { wch: 24 }, { wch: 18 },
    { wch: 36 }, { wch: 22 }, { wch: 12 }, { wch: 14 }
  ];
  const wsClasses = window.XLSX.utils.aoa_to_sheet(classesSheetRows);
  wsClasses['!cols'] = [{ wch: 18 }, { wch: 22 }];

  window.XLSX.utils.book_append_sheet(wb, wsUsers, 'Сотрудники');
  window.XLSX.utils.book_append_sheet(wb, wsClasses, 'Классы');
  window.XLSX.writeFile(wb, 'NGS_Sotrudniki_i_Klassy.xlsx');
}

function translitRuToLat(str) {
  const map = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
    и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
    с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
    ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
  };
  return String(str || '')
    .toLowerCase()
    .split('')
    .map((ch) => (map[ch] !== undefined ? map[ch] : ch))
    .join('')
    .replace(/[^a-z0-9]/g, '');
}

function generateLoginFromFullName(fullName, usedLoginsSet) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  const surname = translitRuToLat(parts[0] || 'user');
  const firstInitial = parts[1] ? translitRuToLat(parts[1]).charAt(0) : '';
  const base = firstInitial ? `${firstInitial}.${surname}` : (surname || 'user');

  let candidate = base;
  let counter = 2;
  while (usedLoginsSet.has(candidate.toLowerCase())) {
    candidate = `${base}${counter}`;
    counter += 1;
  }
  usedLoginsSet.add(candidate.toLowerCase());
  return candidate;
}

function normalizeImportedRole(rawRole) {
  const val = String(rawRole || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!val || val === 'учитель' || val === 'teacher') return 'teacher';
  if (val.includes('заведующ') || val.includes('зав.') || val.includes('зав ') || val === 'dept_head') return 'dept_head';
  if (val.includes('зам') || val.includes('организацион') || val === 'org_admin') return 'org_admin';
  if (val === 'директор' || val === 'director') return 'director';
  if (val === 'админ' || val === 'администратор' || val === 'admin') return 'admin';
  if (val === 'мониторинг' || val === 'monitor' || val === 'monitoring') return 'monitor';
  return val;
}

function normalizeExcelHeader(h) {
  return String(h || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function findHeaderIndex(headers, aliases, fallbackIndex = -1) {
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (aliases.includes(h)) return i;
  }
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (aliases.some((alias) => h.startsWith(alias))) return i;
  }
  return fallbackIndex;
}

async function handleDirectoryExcelSelected(e) {
  const file = e.target.files?.[0];
  if (!file || !window.XLSX) return;

  const label = document.getElementById('directoryExcelLabel');
  if (label) label.textContent = `Файл: ${file.name}`;

  try {
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, { type: 'array' });

    const parsedUsers = [];
    const usedLogins = new Set(
      adminState.users.map((u) => String(u.login || '').trim().toLowerCase()).filter(Boolean)
    );

    const staffSheetName = wb.SheetNames.find((n) => n.trim().toLowerCase() === 'сотрудники') || wb.SheetNames[0];
    if (staffSheetName && wb.Sheets[staffSheetName]) {
      const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[staffSheetName], { header: 1, defval: '' });
      if (rows.length > 0) {
        const headers = rows[0].map(normalizeExcelHeader);
        const fullNameIdx = findHeaderIndex(headers, ['фио сотрудника', 'фио', 'full_name', 'fullname', 'сотрудник'], 0);
        const loginIdx = findHeaderIndex(headers, ['логин', 'login'], 1);
        const deptIdx = findHeaderIndex(headers, ['кафедра', 'department'], 2);
        const stageIdx = findHeaderIndex(headers, ['звено', 'level', 'stage'], 3);
        const roleIdx = findHeaderIndex(headers, ['роль', 'role'], 4);
        const homeroomIdx = findHeaderIndex(headers, ['классное руководство', 'класс', 'homeroom_class', 'homeroom'], 5);
        const pinIdx = findHeaderIndex(headers, ['pin-код', 'pin', 'pin_code', 'пин-код', 'пин'], 6);
        const statusIdx = findHeaderIndex(headers, ['статус', 'status'], 7);

        for (let i = 1; i < rows.length; i++) {
          const r = rows[i];
          if (!Array.isArray(r)) continue;

          const fullName = String(r[fullNameIdx] || '').trim();
          if (!fullName) continue;

          let login = loginIdx !== -1 ? String(r[loginIdx] || '').trim() : '';
          if (!login) {
            login = generateLoginFromFullName(fullName, usedLogins);
          } else {
            usedLogins.add(login.toLowerCase());
          }

          const department = (deptIdx !== -1 ? String(r[deptIdx] || '').trim() : '') || 'Общая';
          const stage = (stageIdx !== -1 ? String(r[stageIdx] || '').trim() : '') || 'Оба звена';
          const role = normalizeImportedRole(roleIdx !== -1 ? r[roleIdx] : 'teacher');
          const homeroomClass = homeroomIdx !== -1 ? String(r[homeroomIdx] || '').trim() : '';

          let pin = pinIdx !== -1 ? String(r[pinIdx] ?? '').trim().replace(/\s+/g, '') : '';
          if (!/^\d{6}$/.test(pin)) {
            pin = /^\d+$/.test(pin) && pin.length > 0 && pin.length < 6
              ? pin.padStart(6, '0')
              : String(Math.floor(100000 + Math.random() * 900000));
          }

          const status = (statusIdx !== -1 ? String(r[statusIdx] || '').trim() : '') || 'Активен';

          parsedUsers.push({
            fullName,
            login,
            department,
            stage,
            role,
            homeroomClass,
            pin,
            status
          });
        }
      }
    }

    const parsedClasses = [];
    const classesSheetName = wb.SheetNames.find((n) => n.trim().toLowerCase() === 'классы');
    if (classesSheetName && wb.Sheets[classesSheetName]) {
      const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[classesSheetName], { header: 1, defval: '' });
      if (rows.length > 0) {
        const headers = rows[0].map(normalizeExcelHeader);
        const nameIdx = findHeaderIndex(headers, ['класс', 'название класса', 'class', 'name'], 0);
        const stageIdx = findHeaderIndex(headers, ['звено', 'level', 'stage'], 1);

        for (let i = 1; i < rows.length; i++) {
          const r = rows[i];
          if (!Array.isArray(r)) continue;
          const name = String(r[nameIdx] || '').trim();
          if (!name) continue;
          const rawStage = stageIdx !== -1 ? String(r[stageIdx] || '').trim() : '';
          const stage = resolveStageByClassNameOrGrade(name, rawStage || 'Младшая школа');
          if (stage === 'Младшая школа' || stage === 'Старшая школа') {
            parsedClasses.push({ name, stage });
          }
        }
      }
    }

    adminState.dirParsedUsers = parsedUsers;
    adminState.dirParsedClasses = parsedClasses;

    const bar = document.getElementById('directoryPreviewBar');
    const btn = document.getElementById('directoryUploadBtn');
    const total = parsedUsers.length + parsedClasses.length;

    if (bar) {
      bar.innerHTML = `
        <span>Готово к импорту:</span>
        <span class="badge badge-done">Сотрудников: ${parsedUsers.length}</span>
        <span class="badge badge-progress">Классов: ${parsedClasses.length}</span>
      `;
      bar.classList.remove('hidden');
    }
    if (btn) {
      btn.classList.toggle('hidden', total === 0);
      btn.disabled = total === 0;
    }
  } catch (err) {
    showToast('Ошибка чтения Excel: ' + err.message, 'error');
  }
}

async function handleDirectoryUpload() {
  const usersArr = adminState.dirParsedUsers;
  const classesArr = adminState.dirParsedClasses;
  if (usersArr.length === 0 && classesArr.length === 0) return;

  const btn = document.getElementById('directoryUploadBtn');
  if (btn) btn.disabled = true;

  try {
    let msgParts = [];
    if (usersArr.length > 0) {
      const uRes = await apiRequest('bulkCreateUsers', { usersArray: usersArr });
      usersArr.forEach((u) => {
        if (u.login && u.pin) saveKnownPin(u.login, u.pin);
      });
      msgParts.push(`сотрудников: ${uRes.data.count}`);
    }
    if (classesArr.length > 0) {
      const cRes = await apiRequest('bulkCreateClasses', { classesArray: classesArr });
      msgParts.push(`классов: ${cRes.data.count}`);
    }
    showToast(`Импортировано (${msgParts.join(', ')}).`, 'success');
    closeModal('excelDirectoryImportModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message || 'Ошибка импорта справочников.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function openDeptHeadsModal() {
  renderDeptHeadsList();
  openModal('deptHeadsModal');
  renderIcons();
}

function renderDeptHeadsList() {
  const container = document.getElementById('deptHeadsList');
  if (!container) return;

  const activeUsers = adminState.users
    .filter((u) => u.status === 'Active')
    .sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru'));

  container.innerHTML = FIXED_DEPARTMENTS.map((dept) => {
    const currentHead = activeUsers.find(
      (u) => String(u.department || '').trim().toLowerCase() === dept.toLowerCase()
        && Array.isArray(u.roles)
        && u.roles.includes('dept_head')
    );

    const deptUsers = activeUsers.filter(
      (u) => String(u.department || '').trim().toLowerCase() === dept.toLowerCase()
    );
    const otherUsers = activeUsers.filter(
      (u) => String(u.department || '').trim().toLowerCase() !== dept.toLowerCase()
    );

    const buildOption = (u) => {
      const selected = currentHead && currentHead.user_id === u.user_id ? 'selected' : '';
      const deptSuffix = u.department && u.department.toLowerCase() !== dept.toLowerCase()
        ? ` (${u.department})`
        : '';
      return `<option value="${escapeHtml(u.user_id)}" ${selected}>${escapeHtml(u.full_name)}${escapeHtml(deptSuffix)}</option>`;
    };

    return `
      <div class="dept-head-row">
        <div class="dept-head-info">
          <div class="dept-head-name">${escapeHtml(dept)}</div>
          <div class="dept-head-sub">
            ${currentHead ? `Текущий зав.: ${escapeHtml(currentHead.full_name)}` : 'Заведующий не назначен'}
          </div>
        </div>
        <select class="select dept-head-select" data-dept="${escapeHtml(dept)}" aria-label="Заведующий кафедрой ${escapeHtml(dept)}">
          <option value="">— Не назначен —</option>
          ${deptUsers.length > 0 ? `<optgroup label="Сотрудники кафедры">${deptUsers.map(buildOption).join('')}</optgroup>` : ''}
          ${otherUsers.length > 0 ? `<optgroup label="Другие сотрудники">${otherUsers.map(buildOption).join('')}</optgroup>` : ''}
        </select>
      </div>
    `;
  }).join('');
}

async function handleDeptHeadSelectChange(e) {
  const select = e.target.closest('.dept-head-select');
  if (!select) return;

  const department = select.getAttribute('data-dept') || '';
  const userId = select.value || '';
  select.disabled = true;

  try {
    await apiRequest('setDepartmentHead', { department, user_id: userId });
    showToast(
      userId
        ? `Заведующий кафедрой «${department}» назначен.`
        : `Заведующий кафедрой «${department}» снят.`,
      'success'
    );
    if (onRefreshAll) await onRefreshAll();
    renderDeptHeadsList();
  } catch (err) {
    showToast(err.message || 'Не удалось обновить заведующего кафедрой.', 'error');
  } finally {
    select.disabled = false;
  }
}

async function handleHomeroomSelectChange(e) {
  const select = e.target.closest('.homeroom-select');
  if (!select) return;

  const userId = select.getAttribute('data-user-id') || '';
  const className = select.value || '';
  if (!userId) return;

  select.disabled = true;
  try {
    await apiRequest('setHomeroomClass', { user_id: userId, class_name: className });
    if (className) {
      adminState.users.forEach((u) => {
        if (u.user_id !== userId && String(u.homeroom_class || u.homeroomClass || '').trim() === className) {
          u.homeroom_class = '';
        }
      });
    }
    const targetUser = adminState.users.find((u) => u.user_id === userId);
    if (targetUser) targetUser.homeroom_class = className;
    showToast(
      className ? `Классное руководство (${className}) сохранено.` : 'Классное руководство снято.',
      'success'
    );
    const savedY = window.scrollY;
    renderUsersListOnly();
    requestAnimationFrame(() => window.scrollTo(0, savedY));
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message || 'Не удалось обновить классное руководство.', 'error');
  } finally {
    select.disabled = false;
  }
}

let pinPopoverBound = false;
let pinPopoverFadeTimer = null;
let activePinPopoverEl = null;

function closePinViewerPopover(animate = false) {
  const popover = activePinPopoverEl || document.getElementById('pinViewerPopover');
  if (!popover) return;

  if (pinPopoverFadeTimer) {
    clearTimeout(pinPopoverFadeTimer);
    pinPopoverFadeTimer = null;
  }

  const removeNow = () => {
    if (popover.parentNode) popover.parentNode.removeChild(popover);
    if (activePinPopoverEl === popover) activePinPopoverEl = null;
  };

  if (animate) {
    if (popover.classList.contains('is-fading-out')) return;
    popover.classList.add('is-fading-out');
    pinPopoverFadeTimer = setTimeout(() => {
      removeNow();
      pinPopoverFadeTimer = null;
    }, 180);
  } else {
    removeNow();
  }
}

function openPinViewerPopover(userId, anchorBtn) {
  const user = adminState.users.find((u) => u.user_id === userId);
  if (!user) return;

  closePinViewerPopover(false);

  const popover = document.createElement('div');
  popover.id = 'pinViewerPopover';
  popover.className = 'pin-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'PIN-код сотрудника');
  popover.innerHTML = `
    <div class="pin-popover-header">
      <span id="pinPopoverName" class="pin-popover-title"></span>
      <button type="button" id="pinPopoverCloseBtn" class="btn btn-ghost btn-icon-sm" aria-label="Закрыть">
        <i data-lucide="x"></i>
      </button>
    </div>
    <div id="pinPopoverBody" class="pin-popover-body"></div>
  `;
  document.body.appendChild(popover);
  activePinPopoverEl = popover;

  const nameEl = popover.querySelector('#pinPopoverName');
  const bodyEl = popover.querySelector('#pinPopoverBody');
  popover.querySelector('#pinPopoverCloseBtn')?.addEventListener('click', () => closePinViewerPopover(false));

  if (!pinPopoverBound) {
    pinPopoverBound = true;
    const handlePinScrollFade = (ev) => {
      const cur = activePinPopoverEl;
      if (!cur) return;
      if (ev && ev.target && (ev.target === cur || cur.contains(ev.target))) return;
      closePinViewerPopover(true);
    };

    document.addEventListener('click', (ev) => {
      const cur = activePinPopoverEl;
      if (!cur) return;
      if (cur.contains(ev.target) || ev.target.closest('[data-action="view-user-pin"]')) return;
      closePinViewerPopover(true);
    });
    document.addEventListener('scroll', handlePinScrollFade, { capture: true, passive: true });
    window.addEventListener('wheel', handlePinScrollFade, { passive: true });
    window.addEventListener('touchmove', handlePinScrollFade, { passive: true });
  }

  nameEl.textContent = user.full_name || user.login || 'Сотрудник';
  const knownPin = getKnownPinForUser(user);

  const renderBody = (pinValue) => {
    if (pinValue) {
      const telegramText = `Логин: ${user.login || '—'}\nПароль: ${pinValue}`;
      bodyEl.innerHTML = `
        <div>Логин: <strong>${escapeHtml(user.login || '—')}</strong></div>
        <div class="pin-code-box">
          <span>${escapeHtml(pinValue)}</span>
          <button type="button" id="pinCopyBtn" class="btn btn-secondary btn-sm" style="min-height: 28px; padding: 2px 10px;">
            <i data-lucide="copy"></i>
            <span>Копировать</span>
          </button>
        </div>
        <button type="button" id="pinQuickResetBtn" class="btn btn-ghost btn-sm pin-reset-btn-full">
          <i data-lucide="refresh-cw"></i>
          <span>Сгенерировать новый PIN</span>
        </button>
      `;
      bodyEl.querySelector('#pinCopyBtn')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(telegramText);
          showToast('Данные для входа скопированы для Telegram.', 'success');
        } catch {
          showToast('Не удалось скопировать в буфер обмена.', 'error');
        }
      });
    } else {
      bodyEl.innerHTML = `
        <div>Логин: <strong>${escapeHtml(user.login || '—')}</strong></div>
        <div>У этой записи ещё нет сохранённого 6-значного PIN. Сгенерируйте новый пароль:</div>
        <button type="button" id="pinQuickResetBtn" class="btn btn-primary btn-sm pin-reset-btn-full">
          <i data-lucide="wand-2"></i>
          <span>Сгенерировать новый 6-значный PIN</span>
        </button>
      `;
    }

    bodyEl.querySelector('#pinQuickResetBtn')?.addEventListener('click', async () => {
      const newPin = String(Math.floor(100000 + Math.random() * 900000));
      try {
        await apiRequest('resetUserPin', { user_id: user.user_id, newPin });
        user.pin_plain = newPin;
        saveKnownPin(user.user_id, newPin);
        if (user.login) saveKnownPin(user.login, newPin);
        renderBody(newPin);
        showToast('Новый PIN сохранён', 'success');
      } catch (err) {
        showToast(err.message || 'Не удалось сбросить PIN.', 'error');
      }
    });

    renderIcons();
  };

  renderBody(knownPin);

  if (anchorBtn) {
    const rect = anchorBtn.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.right - popRect.width, window.innerWidth - popRect.width - 8));
    const top = rect.bottom + popRect.height + 8 > window.innerHeight
      ? Math.max(8, rect.top - popRect.height - 8)
      : rect.bottom + 8;
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  }
}

async function handleBulkUpgradeSixDigitPins() {
  const btn = document.getElementById('bulkUpgradePinsBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await apiRequest('bulkUpgradeSixDigitPins', {});
    const count = res.data ? Number(res.data.updated_count || 0) : 0;
    showToast(
      count > 0
        ? `Обновлены 6-значные PIN-коды для сотрудников: ${count}.`
        : 'У всех активных сотрудников уже заданы 6-значные PIN-коды.',
      'success'
    );
    if (count > 0 && onRefreshAll) {
      await onRefreshAll();
    }
  } catch (err) {
    showToast(err.message || 'Не удалось обновить PIN-коды.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}
