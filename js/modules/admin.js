/**
 * Административный модуль:
 * 1) «План таблицей» (для admin и org_admin): добавление (одиночное и массовое), редактирование, удаление.
 * 2) «Сотрудники и доступы» (только admin): 4 роли, звено учителя, блокировка, сброс PIN + справочник классов.
 */

import { apiRequest, getLocalCache, setLocalCache } from './api.js';
import {
  DIRECTIONS,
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
  activeRole: 'admin'
};

let bound = false;
let onRefreshAll = null;

export function initAdminModule(refreshCallback) {
  onRefreshAll = refreshCallback;
  if (bound) return;
  bound = true;

  // Вкладка «План таблицей» (admin и org_admin)
  const plansTab = document.getElementById('tabTable');
  if (plansTab) {
    plansTab.addEventListener('submit', async (e) => {
      if (e.target.id === 'singleEventForm') {
        e.preventDefault();
        await handleAddSingleEvent(e.target);
      }
    });

    plansTab.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="open-bulk-modal"]')) {
        openModal('bulkEventsModal');
      }
      const editBtn = e.target.closest('[data-action="edit-event"]');
      if (editBtn) {
        openEditEventModal(editBtn.getAttribute('data-event-id'));
      }
      const delBtn = e.target.closest('[data-action="delete-event"]');
      if (delBtn) {
        handleDeleteEvent(delBtn.getAttribute('data-event-id'));
      }
    });
  }

  // Вкладка «Сотрудники и доступы» + «Справочник классов» (только admin)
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

/**
 * Отрисовывает панели администратора и замдиректора по орг. части.
 */
export function renderAdminPanels(events, users, classes = [], activeRole = 'admin') {
  adminState.events = Array.isArray(events) ? events : [];
  adminState.users = Array.isArray(users) ? users : [];
  adminState.classes = Array.isArray(classes) ? classes : [];
  adminState.activeRole = activeRole;

  renderAdminPlansTab();
  if (activeRole === 'admin') {
    renderAdminUsersTab();
  }
  populateModalUserSelects();
  renderIcons();
}

function getResponsibleOptionsHtml(selectedId = '') {
  const activeUsers = adminState.users.filter((u) => u.status === 'Active');
  return [
    '<option value="">Выберите ответственного...</option>',
    ...activeUsers.map((u) => {
      const sel = u.user_id === selectedId ? 'selected' : '';
      return `<option value="${escapeHtml(u.user_id)}" ${sel}>${escapeHtml(u.full_name)} (${escapeHtml(u.department || 'Общая')})</option>`;
    })
  ].join('');
}

function getClassOrStageOptionsHtml(selectedStage = 'Общешкольная') {
  const fixed = ['Общешкольная', 'Младшая школа', 'Старшая школа'];
  const classNames = adminState.classes.map((c) => c.name);
  const allOptions = Array.from(new Set(fixed.concat(classNames)));
  return allOptions.map((opt) => {
    const sel = opt === selectedStage ? 'selected' : '';
    return `<option value="${escapeHtml(opt)}" ${sel}>${escapeHtml(opt)}</option>`;
  }).join('');
}

function populateModalUserSelects() {
  const bulkSelect = document.getElementById('bulkResponsibleSelect');
  if (bulkSelect) {
    bulkSelect.innerHTML = getResponsibleOptionsHtml();
  }
  const editSelect = document.getElementById('editEventResponsible');
  if (editSelect) {
    editSelect.innerHTML = getResponsibleOptionsHtml();
  }
}

function renderAdminPlansTab() {
  const container = document.getElementById('tabTable');
  if (!container) return;

  const usersMap = {};
  adminState.users.forEach((u) => {
    usersMap[u.user_id] = u;
  });

  const defaultDir = adminState.activeRole === 'org_admin' ? 'Школьные мероприятия' : DIRECTIONS[0];

  container.innerHTML = `
    <div class="admin-stack">
      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Добавить мероприятие</h2>
            <p class="section-subtitle">Создание новой задачи в едином плане школы</p>
          </div>
          <button type="button" class="btn btn-secondary" data-action="open-bulk-modal">
            <i data-lucide="list-plus"></i>
            <span>Массовое добавление списком</span>
          </button>
        </div>

        <form id="singleEventForm">
          <div class="form-grid-3">
            <div class="form-group">
              <label for="evCategory">Направление</label>
              <select id="evCategory" name="category" class="select" required>
                ${DIRECTIONS.map((d) => `<option value="${escapeHtml(d)}" ${d === defaultDir ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label for="evDepartment">Кафедра / Отдел</label>
              <input id="evDepartment" name="department" type="text" class="input" placeholder="Например: Филология" required />
            </div>
            <div class="form-group">
              <label for="evResponsible">Ответственный</label>
              <select id="evResponsible" name="responsible_id" class="select" required>
                ${getResponsibleOptionsHtml()}
              </select>
            </div>
            <div class="form-group">
              <label for="evTitle">Тема / Название мероприятия</label>
              <input id="evTitle" name="short_title" type="text" class="input" placeholder="Открытый урок или мероприятие" required />
            </div>
            <div class="form-group">
              <label for="evDate">Срок (Дата)</label>
              <input id="evDate" name="date" type="date" class="input" required />
            </div>
            <div class="form-group">
              <label for="evStage">Класс / Звено</label>
              <select id="evStage" name="stage" class="select">
                ${getClassOrStageOptionsHtml('Общешкольная')}
              </select>
            </div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary">
              <i data-lucide="plus"></i>
              <span>Добавить в план</span>
            </button>
          </div>
        </form>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Мероприятие</th>
              <th>Направление / Кафедра</th>
              <th>Ответственный</th>
              <th>Срок</th>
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
              return `
                <tr>
                  <td class="td-primary">
                    <div class="cell-title">${escapeHtml(ev.short_title)}</div>
                    <div class="cell-sub">${escapeHtml(ev.event_id)}${ev.stage ? ' • ' + escapeHtml(ev.stage) : ''}</div>
                  </td>
                  <td data-label="Направление / Кафедра">
                    <div>${escapeHtml(ev.category || '—')}</div>
                    <div class="cell-sub">${escapeHtml(ev.department || '—')}</div>
                  </td>
                  <td data-label="Ответственный">${escapeHtml(respName)}</td>
                  <td data-label="Срок">${escapeHtml(formatDateRu(ev.date))}</td>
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
                  <td data-label="Логин">${escapeHtml(u.login)}</td>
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

      <!-- Справочник классов и звеньев (без списка учеников) -->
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

async function handleAddSingleEvent(form) {
  const fd = new FormData(form);
  const payload = {
    category: fd.get('category'),
    department: fd.get('department'),
    responsible_id: fd.get('responsible_id'),
    short_title: fd.get('short_title'),
    date: fd.get('date'),
    stage: fd.get('stage')
  };

  try {
    await apiRequest('addEvent', payload);
    showToast('Мероприятие добавлено в план.', 'success');
    form.reset();
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleBulkAddEvents(form) {
  const fd = new FormData(form);
  const rawText = String(fd.get('topics') || '');
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    showToast('Введите хотя бы одну тему (по одной в строке).', 'warn');
    return;
  }

  const category = String(fd.get('category') || '');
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
  document.getElementById('editEventCategory').value = ev.category || DIRECTIONS[0];
  document.getElementById('editEventDepartment').value = ev.department || '';
  document.getElementById('editEventResponsible').innerHTML = getResponsibleOptionsHtml(ev.responsible_id);
  document.getElementById('editEventDate').value = ev.date || '';
  document.getElementById('editEventStatus').value = ev.status || 'Pending';

  openModal('editEventModal');
}

async function handleUpdateEvent(form) {
  const fd = new FormData(form);
  const payload = {
    event_id: fd.get('event_id'),
    short_title: fd.get('short_title'),
    category: fd.get('category'),
    department: fd.get('department'),
    responsible_id: fd.get('responsible_id'),
    date: fd.get('date'),
    status: fd.get('status')
  };

  try {
    await apiRequest('updateEvent', payload);
    showToast('Мероприятие обновлено.', 'success');
    closeModal('editEventModal');
    if (onRefreshAll) await onRefreshAll();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleDeleteEvent(eventId) {
  if (!eventId) return;
  if (!window.confirm(`Удалить мероприятие ${eventId}? Это действие нельзя отменить.`)) {
    return;
  }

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
  const payload = {
    fullName: fd.get('fullName'),
    login: fd.get('login'),
    department: fd.get('department'),
    stage: fd.get('stage'),
    role: fd.get('role'),
    pin: fd.get('pin')
  };

  try {
    await apiRequest('addUser', payload);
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
