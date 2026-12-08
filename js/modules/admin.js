/**
 * Административный модуль:
 * 1) «План таблицей» (для admin и org_admin):
 *    - Конструктор «Школьных мероприятий» (admin и org_admin) с охватом и ответственным.
 *    - Конструктор «Проектной работы» (только admin): краткосрочная (1 день) и долгосрочная (генератор дат по дням недели + ручные даты).
 * 2) «Сотрудники и доступы» (только admin): 4 роли, звено учителя, справочник классов.
 */

import { apiRequest, getLocalCache, setLocalCache } from './api.js';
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
  getStatusBadgeInfo,
  isEventOverdue,
  renderIcons,
  showToast
} from './utils.js';

const USERS_CACHE_PREFIX = 'ngs_cache_users_';
const CLASSES_CACHE_PREFIX = 'ngs_cache_classes_';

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
  excelValidPayloads: [] // проверенные строки Excel для bulkCreateEvents
};

let bound = false;
let onRefreshAll = null;

export function initAdminModule(refreshCallback) {
  onRefreshAll = refreshCallback;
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

  const usersTab = document.getElementById('tabAdminUsers');
  if (usersTab) {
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
      const toggleBtn = e.target.closest('[data-action="toggle-user-status"]');
      if (toggleBtn) {
        handleToggleUserStatus(
          toggleBtn.getAttribute('data-user-id'),
          toggleBtn.getAttribute('data-next-status')
        );
      }
      const resetBtn = e.target.closest('[data-action="open-reset-pin"]');
      if (resetBtn) {
        openResetPinModal(
          resetBtn.getAttribute('data-user-id'),
          resetBtn.getAttribute('data-user-name')
        );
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
  if (modal) modal.classList.remove('hidden');
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.add('hidden');
}

export function renderAdminPanels(events, users, classes = [], activeRole = 'admin') {
  adminState.events = Array.isArray(events) ? events : [];
  adminState.users = Array.isArray(users) ? users : [];
  adminState.classes = Array.isArray(classes) ? classes : [];
  adminState.activeRole = activeRole;

  if (activeRole === 'org_admin') {
    adminState.constructorMode = 'school';
  }

  renderAdminPlansTab();
  if (activeRole === 'admin') {
    renderAdminUsersTab();
  }
  populateModalUserSelects();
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
                      <button type="button" class="btn btn-ghost btn-sm" data-action="delete-event" data-event-id="${escapeHtml(ev.event_id)}">
                        <i data-lucide="trash-2"></i>
                      </button>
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
  }
}

function renderSchoolConstructorHtml() {
  return `
    <form id="schoolEventForm">
      <div class="form-grid-3">
        <div class="form-group">
          <label for="schTitle">Название школьного мероприятия</label>
          <input id="schTitle" name="short_title" type="text" class="input" placeholder="Например: День учителя" required />
        </div>
        <div class="form-group">
          <label for="schScope">Охват звена</label>
          <select id="schScope" name="scope" class="select" required>
            <option value="all">Вся школа</option>
            <option value="junior">Младшая школа</option>
            <option value="senior">Старшая школа</option>
          </select>
        </div>
        <div class="form-group">
          <label for="schResponsible">Ответственное лицо</label>
          <select id="schResponsible" name="responsible_id" class="select" required>
            ${getResponsibleOptionsHtml()}
          </select>
        </div>
        <div class="form-group">
          <label for="schStartDate">Дата начала</label>
          <input id="schStartDate" name="start_date" type="date" class="input" required />
        </div>
        <div class="form-group">
          <label for="schEndDate">Дата окончания (для 1 дня — та же)</label>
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
          <label for="prjTitle">Название проекта</label>
          <input id="prjTitle" name="short_title" type="text" class="input" placeholder="Например: Научная выставка" required />
        </div>
        <div class="form-group">
          <label for="prjClass">Класс (опционально)</label>
          <select id="prjClass" name="class_id" class="select">
            ${getClassOptionsHtml()}
          </select>
        </div>
        <div class="form-group">
          <label for="prjResponsible">Ответственный учитель</label>
          <select id="prjResponsible" name="responsible_id" class="select" required>
            ${getResponsibleOptionsHtml()}
          </select>
        </div>
        <div class="form-group">
          <label for="prjAssistant">Учитель-помощник (опционально)</label>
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
          <label for="prjShortDate">Дата проведения (1 свободный день)</label>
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
          <label for="prjStartDate">Дата начала периода</label>
          <input id="prjStartDate" name="start_date" type="date" class="input" required />
        </div>
        <div class="form-group">
          <label for="prjEndDate">Дата финальной сдачи</label>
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
      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Добавить сотрудника</h2>
            <p class="section-subtitle">4 роли доступа, звено учителя и серверное хеширование PIN-кода</p>
          </div>
        </div>

        <form id="addUserForm">
          <div class="form-grid-3">
            <div class="form-group">
              <label for="usrFullName">ФИО сотрудника</label>
              <input id="usrFullName" name="fullName" type="text" class="input" placeholder="Иванова Мария Петровна" required />
            </div>
            <div class="form-group">
              <label for="usrLogin">Логин</label>
              <input id="usrLogin" name="login" type="text" class="input" placeholder="m.ivanova" required />
            </div>
            <div class="form-group">
              <label for="usrDepartment">Кафедра</label>
              <input id="usrDepartment" name="department" type="text" class="input" placeholder="Филология" required />
            </div>
            <div class="form-group">
              <label for="usrStage">Звено</label>
              <select id="usrStage" name="stage" class="select" required>
                <option value="Младшая школа">Младшая школа</option>
                <option value="Старшая школа">Старшая школа</option>
                <option value="Оба звена">Оба звена</option>
              </select>
            </div>
            <div class="form-group">
              <label for="usrRole">Роль</label>
              <select id="usrRole" name="role" class="select" required>
                <option value="teacher">Учитель (teacher)</option>
                <option value="org_admin">Замдиректора по орг. части (org_admin)</option>
                <option value="director">Директор (director)</option>
                <option value="admin">Админ (admin)</option>
              </select>
            </div>
            <div class="form-group">
              <label for="usrPin">Временный PIN-код</label>
              <input id="usrPin" name="pin" type="password" inputmode="numeric" minlength="4" class="input" placeholder="От 4 цифр (6 для рук. ролей)" required />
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

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Сотрудник</th>
              <th>Логин</th>
              <th>Кафедра / Звено</th>
              <th>Роль</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            ${adminState.users.map((u) => {
              const isActive = u.status === 'Active';
              const nextStatus = isActive ? 'Blocked' : 'Active';
              const roleText = (u.roles || []).map(getRoleLabel).join(', ');
              return `
                <tr>
                  <td class="td-primary">
                    <div class="cell-title">${escapeHtml(u.full_name)}</div>
                    <div class="cell-sub">${escapeHtml(u.user_id)}</div>
                  </td>
                  <td data-label="Логин">${escapeHtml(u.login || '—')}</td>
                  <td data-label="Кафедра / Звено">
                    <div>${escapeHtml(u.department || '—')}</div>
                    <div class="cell-sub">${escapeHtml(u.stage || '—')}</div>
                  </td>
                  <td data-label="Роль">
                    <span class="badge badge-neutral">${escapeHtml(roleText)}</span>
                  </td>
                  <td data-label="Статус">
                    <span class="badge ${isActive ? 'badge-done' : 'badge-danger'}">
                      ${isActive ? 'Active' : 'Blocked'}
                    </span>
                  </td>
                  <td data-label="Действия">
                    <div class="row-actions">
                      <button type="button" class="btn btn-secondary btn-sm"
                        data-action="toggle-user-status"
                        data-user-id="${escapeHtml(u.user_id)}"
                        data-next-status="${escapeHtml(nextStatus)}">
                        <i data-lucide="${isActive ? 'lock' : 'unlock'}"></i>
                        <span>${isActive ? 'Заблокировать' : 'Активировать'}</span>
                      </button>
                      <button type="button" class="btn btn-secondary btn-sm"
                        data-action="open-reset-pin"
                        data-user-id="${escapeHtml(u.user_id)}"
                        data-user-name="${escapeHtml(u.full_name)}">
                        <i data-lucide="key-round"></i>
                        <span>Сбросить PIN</span>
                      </button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>

      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Справочник классов</h2>
            <p class="section-subtitle">Классы и звенья школы (без персональных данных учеников)</p>
          </div>
        </div>

        <form id="addClassForm">
          <div class="form-grid">
            <div class="form-group">
              <label for="clsName">Название класса</label>
              <input id="clsName" name="name" type="text" class="input" placeholder="Например: 5 «А»" required />
            </div>
            <div class="form-group">
              <label for="clsStage">Звено</label>
              <select id="clsStage" name="stage" class="select" required>
                <option value="Младшая школа">Младшая школа</option>
                <option value="Старшая школа">Старшая школа</option>
              </select>
            </div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary">
              <i data-lucide="plus"></i>
              <span>Добавить класс</span>
            </button>
          </div>
        </form>

        <div class="table-wrap" style="margin-top: 16px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Класс</th>
                <th>Звено</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              ${adminState.classes.length === 0 ? `
                <tr>
                  <td colspan="3" class="empty-state">Справочник классов пока пуст.</td>
                </tr>
              ` : adminState.classes.map((cls) => `
                <tr>
                  <td class="td-primary">
                    <div class="cell-title">${escapeHtml(cls.name)}</div>
                    <div class="cell-sub">${escapeHtml(cls.class_id)}</div>
                  </td>
                  <td data-label="Звено">
                    <span class="badge badge-neutral">${escapeHtml(cls.stage)}</span>
                  </td>
                  <td data-label="Действия">
                    <button type="button" class="btn btn-ghost btn-sm" data-action="delete-class" data-class-id="${escapeHtml(cls.class_id)}">
                      <i data-lucide="trash-2"></i>
                      <span>Удалить</span>
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// === Обработчики API ===

async function handleAddSchoolEvent(form) {
  const fd = new FormData(form);
  const startDate = String(fd.get('start_date') || '').trim();
  const endDate = String(fd.get('end_date') || startDate).trim();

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

  if (projectType === 'short') {
    const singleDate = String(fd.get('date') || '').trim();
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
  try {
    await apiRequest('addUser', {
      fullName: fd.get('fullName'),
      login: fd.get('login'),
      department: fd.get('department'),
      stage: fd.get('stage'),
      role: fd.get('role'),
      pin: fd.get('pin')
    });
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
  try {
    await apiRequest('resetUserPin', {
      user_id: fd.get('user_id'),
      newPin: fd.get('newPin')
    });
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
  if (!classId) return;
  if (!window.confirm(`Удалить класс ${classId} из справочника?`)) return;
  try {
    await apiRequest('deleteClass', { class_id: classId });
    showToast('Класс удалён.', 'success');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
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
