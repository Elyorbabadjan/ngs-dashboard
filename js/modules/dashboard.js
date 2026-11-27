/**
 * Модуль «Обзор и планы»:
 * - Для admin / monitor / director: 4 KPI-карточки, 3 карточки разделов, фильтры.
 * - Интерактивный календарь («Неделя» Пн–Сб и «Месяц» Пн–Вс) + переключатель «Таблица / Список».
 * - Модальное окно деталей мероприятия с быстрым переходом к загрузке фотоотчёта.
 * - Клиентское кэширование (SWR) мероприятий в sessionStorage по user_id.
 */

import { apiRequest } from './api.js';
import {
  escapeHtml,
  formatDateRu,
  isEventDone,
  isEventInProgress,
  isEventOverdue,
  getStatusBadgeInfo,
  compressImageToJpeg,
  renderIcons,
  showToast
} from './utils.js';

const DIVISIONS = ['Кафедры', 'Проектные работы', 'Администрация'];
const EVENTS_CACHE_PREFIX = 'ngs_cache_events_';
const WEEKDAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTH_NAMES_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
];
const MONTH_NAMES_GEN = [
  'янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.',
  'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'
];

/**
 * Возвращает кэшированный список мероприятий из sessionStorage для user_id.
 * @param {string} userId
 * @returns {Array<Object>|null}
 */
export function getCachedEvents(userId) {
  if (!userId) return null;
  try {
    const raw = sessionStorage.getItem(EVENTS_CACHE_PREFIX + userId);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Сохраняет список мероприятий в sessionStorage с привязкой к user_id.
 * @param {string} userId
 * @param {Array<Object>} events
 */
export function saveCachedEvents(userId, events) {
  if (!userId || !Array.isArray(events)) return;
  try {
    sessionStorage.setItem(EVENTS_CACHE_PREFIX + userId, JSON.stringify(events));
  } catch {
    // Игнорируем переполнение квоты sessionStorage
  }
}

let state = {
  events: [],
  usersMap: {},
  activeRole: 'teacher',
  viewMode: 'calendar', // 'calendar' | 'list'
  calendarMode: 'week', // 'week' | 'month'
  anchorDate: new Date(),
  filters: {
    search: '',
    category: '',
    department: '',
    status: ''
  },
  detailEvent: null,
  uploadTargetEvent: null,
  compressedPhotos: []
};

let eventsBound = false;
let onDataUpdated = null;

/**
 * Инициализирует обработчики событий модуля обзора и календаря.
 * @param {Function} refreshCallback
 */
export function initDashboardModule(refreshCallback) {
  onDataUpdated = refreshCallback;
  if (eventsBound) return;
  eventsBound = true;

  const container = document.getElementById('tabOverview');
  if (container) {
    container.addEventListener('input', (e) => {
      if (e.target.id === 'filterSearch') {
        state.filters.search = e.target.value.trim().toLowerCase();
        renderPlanWorkspace();
      }
    });

    container.addEventListener('change', (e) => {
      if (e.target.id === 'filterCategory') {
        state.filters.category = e.target.value;
        renderPlanWorkspace();
      } else if (e.target.id === 'filterDepartment') {
        state.filters.department = e.target.value;
        renderPlanWorkspace();
      } else if (e.target.id === 'filterStatus') {
        state.filters.status = e.target.value;
        renderPlanWorkspace();
      }
    });

    container.addEventListener('click', (e) => {
      const viewBtn = e.target.closest('[data-view-mode]');
      if (viewBtn) {
        state.viewMode = viewBtn.getAttribute('data-view-mode');
        syncViewSwitcherUi();
        renderPlanWorkspace();
        return;
      }

      const calModeBtn = e.target.closest('[data-cal-mode]');
      if (calModeBtn) {
        state.calendarMode = calModeBtn.getAttribute('data-cal-mode');
        renderPlanWorkspace();
        return;
      }

      const navBtn = e.target.closest('[data-cal-nav]');
      if (navBtn) {
        handleCalendarNavigation(navBtn.getAttribute('data-cal-nav'));
        return;
      }

      const detailTrigger = e.target.closest('[data-action="open-event-details"]');
      if (detailTrigger) {
        openEventDetailsModal(detailTrigger.getAttribute('data-event-id'));
        return;
      }

      const uploadBtn = e.target.closest('[data-action="open-upload"]');
      if (uploadBtn) {
        openPhotoUploadModal(uploadBtn.getAttribute('data-event-id'));
      }
    });
  }

  // Модалка деталей мероприятия
  const detailModal = document.getElementById('eventDetailsModal');
  if (detailModal) {
    detailModal.addEventListener('click', (e) => {
      if (e.target === detailModal || e.target.closest('[data-close-modal="eventDetailsModal"]')) {
        closeEventDetailsModal();
      }
    });
  }

  const detailUploadBtn = document.getElementById('detailUploadBtn');
  if (detailUploadBtn) {
    detailUploadBtn.addEventListener('click', () => {
      if (!state.detailEvent) return;
      const targetId = state.detailEvent.event_id;
      closeEventDetailsModal();
      openPhotoUploadModal(targetId);
    });
  }

  const detailViewReportBtn = document.getElementById('detailViewReportBtn');
  if (detailViewReportBtn) {
    detailViewReportBtn.addEventListener('click', () => {
      if (!state.detailEvent) return;
      const urls = Array.isArray(state.detailEvent.file_urls) ? state.detailEvent.file_urls : [];
      if (urls.length > 0) {
        window.open(urls[0], '_blank', 'noopener');
      } else {
        showToast('Фотоотчёт сохранён в Google Drive (реестр Photo_Reports).', 'info');
      }
    });
  }

  // Модалка загрузки фотоотчёта
  const photoModal = document.getElementById('photoUploadModal');
  if (photoModal) {
    photoModal.addEventListener('click', (e) => {
      if (e.target === photoModal || e.target.closest('[data-close-modal="photoUploadModal"]')) {
        closePhotoUploadModal();
      }
    });
  }

  const photoInput = document.getElementById('photoFileInput');
  if (photoInput) {
    photoInput.addEventListener('change', handlePhotoFilesSelected);
  }

  const photoForm = document.getElementById('photoUploadForm');
  if (photoForm) {
    photoForm.addEventListener('submit', handlePhotoUploadSubmit);
  }
}

/**
 * Обновляет данные и перерисовывает вкладку «Обзор и планы».
 * @param {Array<Object>} events
 * @param {string} activeRole
 * @param {Object<string, Object>} [usersMap={}]
 */
export function renderDashboard(events, activeRole, usersMap = {}) {
  state.events = Array.isArray(events) ? events : [];
  state.activeRole = activeRole;
  state.usersMap = usersMap;

  const container = document.getElementById('tabOverview');
  if (!container) return;

  const isManager = isManagerRole(activeRole);
  const departments = Array.from(
    new Set(state.events.map((ev) => String(ev.department || '').trim()).filter(Boolean))
  ).sort();
  const categories = Array.from(
    new Set(DIVISIONS.concat(state.events.map((ev) => String(ev.category || '').trim()).filter(Boolean)))
  );
  const statuses = Array.from(
    new Set(state.events.map((ev) => String(ev.status || 'Pending').trim()).filter(Boolean))
  );

  container.innerHTML = `
    ${isManager ? renderKpiAndDivisions(state.events) : ''}

    <div class="section-header">
      <div>
        <h2 class="section-title">${isManager ? 'Единый план мероприятий' : `Мои мероприятия (${state.events.length})`}</h2>
        <p class="section-subtitle">${isManager ? 'Расписание по дням, фильтрация по разделам, кафедрам и статусам' : 'Назначенные вам задачи и загрузка фотоотчётов'}</p>
      </div>

      <div class="segmented-control" role="tablist" aria-label="Режим отображения">
        <button type="button" class="seg-btn ${state.viewMode === 'calendar' ? 'active' : ''}" data-view-mode="calendar">
          <i data-lucide="calendar-days"></i>
          <span>Календарь</span>
        </button>
        <button type="button" class="seg-btn ${state.viewMode === 'list' ? 'active' : ''}" data-view-mode="list">
          <i data-lucide="list"></i>
          <span>Таблица / Список</span>
        </button>
      </div>
    </div>

    <div class="filters-bar">
      <div class="input-icon-wrap">
        <i data-lucide="search"></i>
        <input id="filterSearch" type="text" class="input" placeholder="Поиск по названию или ответственному..." value="${escapeHtml(state.filters.search)}" />
      </div>
      <select id="filterCategory" class="select">
        <option value="">Все разделы</option>
        ${categories.map((c) => `<option value="${escapeHtml(c)}" ${state.filters.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
      </select>
      <select id="filterDepartment" class="select">
        <option value="">Все кафедры</option>
        ${departments.map((d) => `<option value="${escapeHtml(d)}" ${state.filters.department === d ? 'selected' : ''}>${escapeHtml(d)}</option>`).join('')}
      </select>
      <select id="filterStatus" class="select">
        <option value="">Все статусы</option>
        ${statuses.map((s) => `<option value="${escapeHtml(s)}" ${state.filters.status === s ? 'selected' : ''}>${escapeHtml(getStatusBadgeInfo(s).label)}</option>`).join('')}
      </select>
    </div>

    <div id="overviewPlanWorkspace"></div>
  `;

  renderPlanWorkspace();
}

function isManagerRole(role) {
  return ['admin', 'monitor', 'monitoring', 'director'].includes(role);
}

/**
 * Рендерит 4 KPI-карточки и 3 карточки разделов для admin / monitor / director.
 * @param {Array<Object>} events
 * @returns {string}
 */
function renderKpiAndDivisions(events) {
  const total = events.length;
  const doneCount = events.filter((ev) => isEventDone(ev.status)).length;
  const inProgressCount = events.filter((ev) => isEventInProgress(ev.status)).length;
  const overdueCount = events.filter((ev) => isEventOverdue(ev)).length;
  const donePercent = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top">
          <span>Всего мероприятий</span>
          <i data-lucide="layers"></i>
        </div>
        <div class="kpi-value">${total}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top">
          <span>Выполнено</span>
          <i data-lucide="check-circle-2"></i>
        </div>
        <div class="kpi-value accent-done">${donePercent}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top">
          <span>В работе / На проверке</span>
          <i data-lucide="clock"></i>
        </div>
        <div class="kpi-value">${inProgressCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top">
          <span>Просрочено</span>
          <i data-lucide="alert-triangle"></i>
        </div>
        <div class="kpi-value ${overdueCount > 0 ? 'accent-crimson' : ''}">${overdueCount}</div>
      </div>
    </div>

    <div class="sections-grid">
      ${DIVISIONS.map((divName) => renderDivisionCard(divName, events)).join('')}
    </div>
  `;
}

function renderDivisionCard(divName, events) {
  const items = events.filter((ev) => String(ev.category || '').trim() === divName);
  const total = items.length;
  const done = items.filter((ev) => isEventDone(ev.status)).length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  return `
    <div class="division-card">
      <div class="division-head">
        <span class="division-name">${escapeHtml(divName)}</span>
        <span class="division-pct">${pct}%</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width: ${pct}%"></div>
      </div>
      <div class="division-meta">Выполнено ${done} из ${total}</div>
    </div>
  `;
}

function syncViewSwitcherUi() {
  document.querySelectorAll('#tabOverview [data-view-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-view-mode') === state.viewMode);
  });
}

/**
 * Применяет текущие фильтры к списку мероприятий.
 * @returns {Array<Object>}
 */
function getFilteredEvents() {
  return state.events.filter((ev) => {
    if (state.filters.category && String(ev.category || '').trim() !== state.filters.category) {
      return false;
    }
    if (state.filters.department && String(ev.department || '').trim() !== state.filters.department) {
      return false;
    }
    if (state.filters.status && String(ev.status || 'Pending').trim() !== state.filters.status) {
      return false;
    }
    if (state.filters.search) {
      const respName = resolveResponsibleName(ev.responsible_id);
      const haystack = [
        ev.event_id,
        ev.short_title,
        ev.department,
        ev.category,
        respName
      ].join(' ').toLowerCase();
      if (!haystack.includes(state.filters.search)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Рендерит либо календарь, либо таблицу/карточки в зависимости от state.viewMode.
 */
function renderPlanWorkspace() {
  const target = document.getElementById('overviewPlanWorkspace');
  if (!target) return;

  const filtered = getFilteredEvents();
  if (state.viewMode === 'calendar') {
    renderCalendarView(target, filtered);
  } else if (isManagerRole(state.activeRole)) {
    renderManagerTable(target, filtered);
  } else {
    renderTeacherCards(target, filtered);
  }
  renderIcons();
}

// === Логика и рендер календаря («Неделя» и «Месяц») ===

function handleCalendarNavigation(direction) {
  const current = new Date(state.anchorDate.getTime());
  if (direction === 'today') {
    state.anchorDate = new Date();
  } else if (state.calendarMode === 'week') {
    const delta = direction === 'prev' ? -7 : 7;
    current.setDate(current.getDate() + delta);
    state.anchorDate = current;
  } else {
    const delta = direction === 'prev' ? -1 : 1;
    current.setMonth(current.getMonth() + delta);
    state.anchorDate = current;
  }
  renderPlanWorkspace();
}

function renderCalendarView(target, filteredEvents) {
  const eventsByDate = groupEventsByDate(filteredEvents);
  const todayIso = toIsoDate(new Date());
  const periodTitle = state.calendarMode === 'week'
    ? getWeekPeriodLabel(state.anchorDate)
    : `${MONTH_NAMES_NOM[state.anchorDate.getMonth()]} ${state.anchorDate.getFullYear()}`;

  const prevLabel = state.calendarMode === 'week' ? 'Пред. неделя' : 'Пред. месяц';
  const nextLabel = state.calendarMode === 'week' ? 'След. неделя' : 'След. месяц';

  const bodyHtml = state.calendarMode === 'week'
    ? renderWeekGrid(eventsByDate, todayIso)
    : renderMonthGrid(eventsByDate, todayIso);

  target.innerHTML = `
    <div class="calendar-shell">
      <div class="calendar-toolbar">
        <div class="calendar-nav">
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="prev">
            <i data-lucide="chevron-left"></i>
            <span>${prevLabel}</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="today">Сегодня</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="next">
            <span>${nextLabel}</span>
            <i data-lucide="chevron-right"></i>
          </button>
          <span class="calendar-period-title">${escapeHtml(periodTitle)}</span>
        </div>

        <div class="segmented-control">
          <button type="button" class="seg-btn ${state.calendarMode === 'week' ? 'active' : ''}" data-cal-mode="week">Неделя</button>
          <button type="button" class="seg-btn ${state.calendarMode === 'month' ? 'active' : ''}" data-cal-mode="month">Месяц</button>
        </div>
      </div>

      ${bodyHtml}
    </div>
  `;
}

function renderWeekGrid(eventsByDate, todayIso) {
  const monday = getMonday(state.anchorDate);
  const colsHtml = [];

  for (let i = 0; i < 6; i++) {
    const dayDate = new Date(monday.getTime());
    dayDate.setDate(monday.getDate() + i);
    const iso = toIsoDate(dayDate);
    const dayEvents = eventsByDate[iso] || [];
    const isToday = iso === todayIso;

    colsHtml.push(`
      <div class="cal-day-col ${isToday ? 'is-today' : ''}">
        <div class="cal-day-head">
          <span class="cal-day-name">${WEEKDAY_SHORT[i]}</span>
          <span class="cal-day-num">${dayDate.getDate()} ${MONTH_NAMES_GEN[dayDate.getMonth()]}</span>
        </div>
        <div class="cal-day-body">
          ${dayEvents.length === 0
            ? '<div class="cal-day-empty">Нет мероприятий</div>'
            : dayEvents.map((ev) => renderCalendarEventCard(ev)).join('')}
        </div>
      </div>
    `);
  }

  return `<div class="calendar-week-grid">${colsHtml.join('')}</div>`;
}

function renderMonthGrid(eventsByDate, todayIso) {
  const year = state.anchorDate.getFullYear();
  const month = state.anchorDate.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const lastOfMonth = new Date(year, month + 1, 0);

  const gridStart = getMonday(firstOfMonth);
  const cellsHtml = [];

  // 6 недель максимум (42 дня), выходим раньше если месяц закончился на границе недели
  const cursor = new Date(gridStart.getTime());
  for (let i = 0; i < 42; i++) {
    if (i >= 28 && cursor > lastOfMonth && cursor.getDay() === 1) {
      break;
    }
    const iso = toIsoDate(cursor);
    const isOutside = cursor.getMonth() !== month;
    const isToday = iso === todayIso;
    const dayEvents = eventsByDate[iso] || [];

    cellsHtml.push(`
      <div class="cal-month-cell ${isOutside ? 'is-outside' : ''} ${isToday ? 'is-today' : ''}">
        <div class="cal-month-date">${cursor.getDate()}</div>
        ${dayEvents.map((ev) => renderCalendarEventCard(ev)).join('')}
      </div>
    `);
    cursor.setDate(cursor.getDate() + 1);
  }

  return `
    <div class="calendar-month-weekdays">
      ${WEEKDAY_SHORT.map((d) => `<div class="calendar-month-weekday">${d}</div>`).join('')}
    </div>
    <div class="calendar-month-grid">${cellsHtml.join('')}</div>
  `;
}

function renderCalendarEventCard(ev) {
  const statusKind = getStatusKind(ev);
  const showResp = isManagerRole(state.activeRole);
  const metaParts = [ev.department || ev.category];
  if (showResp && ev.responsible_id) {
    metaParts.push(resolveResponsibleName(ev.responsible_id));
  }

  return `
    <button type="button" class="cal-event-card status-${statusKind}" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
      <div class="cal-event-top">
        <span class="cal-event-title">${escapeHtml(ev.short_title)}</span>
        <span class="cal-status-dot status-${statusKind}" title="${escapeHtml(getStatusBadgeInfo(ev.status, isEventOverdue(ev)).label)}"></span>
      </div>
      <div class="cal-event-meta">${escapeHtml(metaParts.filter(Boolean).join(' • '))}</div>
    </button>
  `;
}

function getStatusKind(ev) {
  const low = String(ev.status || 'Pending').trim().toLowerCase();
  if (low === 'выполнено' || low === 'done' || low === 'approved') return 'done';
  if (low === 'в работе') return 'progress';
  if (low === 'на проверке' || low === 'перенесено') return 'warning';
  if (low === 'отклонено' || low === 'rejected' || isEventOverdue(ev)) return 'danger';
  return 'neutral';
}

function groupEventsByDate(events) {
  const map = {};
  events.forEach((ev) => {
    const d = String(ev.date || '').trim();
    if (!d) return;
    if (!map[d]) map[d] = [];
    map[d].push(ev);
  });
  return map;
}

function getMonday(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function toIsoDate(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}

function getWeekPeriodLabel(anchor) {
  const mon = getMonday(anchor);
  const sat = new Date(mon.getTime());
  sat.setDate(mon.getDate() + 5);
  return `${mon.getDate()} ${MONTH_NAMES_GEN[mon.getMonth()]} — ${sat.getDate()} ${MONTH_NAMES_GEN[sat.getMonth()]} ${sat.getFullYear()}`;
}

// === Таблица (для менеджеров) и карточки (для учителей) в режиме «Таблица / Список» ===

function renderManagerTable(target, filtered) {
  if (filtered.length === 0) {
    target.innerHTML = `
      <div class="card empty-state">
        <i data-lucide="calendar-off"></i>
        <p>Мероприятия по заданным фильтрам не найдены.</p>
      </div>
    `;
    return;
  }

  target.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>Мероприятие</th>
            <th>Раздел / Кафедра</th>
            <th>Ответственный</th>
            <th>Срок</th>
            <th>Статус</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map((ev) => {
            const overdue = isEventOverdue(ev);
            const badge = getStatusBadgeInfo(ev.status, overdue);
            const respName = resolveResponsibleName(ev.responsible_id);
            return `
              <tr data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}" style="cursor: pointer;">
                <td class="td-primary">
                  <div class="cell-title">${escapeHtml(ev.short_title)}</div>
                  <div class="cell-sub">${escapeHtml(ev.event_id)}</div>
                </td>
                <td data-label="Раздел / Кафедра">
                  <div>${escapeHtml(ev.category || '—')}</div>
                  <div class="cell-sub">${escapeHtml(ev.department || '—')}</div>
                </td>
                <td data-label="Ответственный">${escapeHtml(respName)}</td>
                <td data-label="Срок">${escapeHtml(formatDateRu(ev.date))}</td>
                <td data-label="Статус">
                  <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderTeacherCards(target, events) {
  if (events.length === 0) {
    target.innerHTML = `
      <div class="card empty-state">
        <i data-lucide="inbox"></i>
        <p>Мероприятия по заданным фильтрам не найдены.</p>
      </div>
    `;
    return;
  }

  target.innerHTML = `
    <div class="teacher-cards">
      ${events.map((ev) => {
        const overdue = isEventOverdue(ev);
        const badge = getStatusBadgeInfo(ev.status, overdue);
        const isDone = isEventDone(ev.status);
        const isRejected = String(ev.status || '').toLowerCase() === 'отклонено';

        return `
          <div class="task-card">
            <div class="task-card-head">
              <div class="task-card-title">${escapeHtml(ev.short_title)}</div>
              <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
            </div>
            <div class="task-card-meta">
              <span><i data-lucide="calendar"></i>${escapeHtml(formatDateRu(ev.date))}</span>
              <span><i data-lucide="folder"></i>${escapeHtml(ev.category || 'План')}</span>
              <span><i data-lucide="building-2"></i>${escapeHtml(ev.department || '—')}</span>
            </div>
            ${ev.full_description ? `<p class="section-subtitle">${escapeHtml(ev.full_description)}</p>` : ''}
            ${isRejected && ev.admin_comment ? `
              <div class="task-comment-box">
                <strong>Комментарий администратора:</strong> ${escapeHtml(ev.admin_comment)}
              </div>
            ` : ''}
            ${!isDone ? `
              <button type="button" class="btn btn-primary btn-lg" data-action="open-upload" data-event-id="${escapeHtml(ev.event_id)}">
                <i data-lucide="camera"></i>
                <span>Загрузить фотоотчёт</span>
              </button>
            ` : ''}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// === Модальное окно деталей мероприятия ===

function openEventDetailsModal(eventId) {
  const ev = state.events.find((item) => item.event_id === eventId);
  if (!ev) return;

  state.detailEvent = ev;
  const badge = getStatusBadgeInfo(ev.status, isEventOverdue(ev));
  const isDone = isEventDone(ev.status);
  const statusLow = String(ev.status || '').trim().toLowerCase();
  const hasReport = statusLow === 'на проверке' || isDone;

  document.getElementById('detailEventTitle').textContent = ev.short_title || 'Мероприятие';
  document.getElementById('detailEventId').textContent = ev.event_id || '';

  const bodyEl = document.getElementById('detailEventBody');
  bodyEl.innerHTML = `
    <div class="detail-list">
      <div class="detail-row">
        <span class="detail-label">Статус</span>
        <span class="detail-value"><span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span></span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Раздел</span>
        <span class="detail-value">${escapeHtml(ev.category || '—')}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Кафедра</span>
        <span class="detail-value">${escapeHtml(ev.department || '—')}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Срок</span>
        <span class="detail-value">${escapeHtml(formatDateRu(ev.date))}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Ответственный</span>
        <span class="detail-value">${escapeHtml(resolveResponsibleName(ev.responsible_id))}</span>
      </div>
      ${ev.full_description ? `
        <div class="detail-row">
          <span class="detail-label">Описание</span>
          <span class="detail-value">${escapeHtml(ev.full_description)}</span>
        </div>
      ` : ''}
    </div>

    ${ev.admin_comment ? `
      <div class="task-comment-box" style="margin-bottom: 14px;">
        <strong>Комментарий администратора:</strong> ${escapeHtml(ev.admin_comment)}
      </div>
    ` : ''}

    ${hasReport ? `
      <div class="detail-report-box">
        <span>Фотоотчёт загружен (статус: ${escapeHtml(badge.label)}).</span>
      </div>
    ` : ''}
  `;

  const uploadBtn = document.getElementById('detailUploadBtn');
  if (uploadBtn) {
    uploadBtn.classList.toggle('hidden', isDone);
  }

  const viewReportBtn = document.getElementById('detailViewReportBtn');
  if (viewReportBtn) {
    viewReportBtn.classList.toggle('hidden', !hasReport);
  }

  document.getElementById('eventDetailsModal').classList.remove('hidden');
  renderIcons();
}

function closeEventDetailsModal() {
  const modal = document.getElementById('eventDetailsModal');
  if (modal) modal.classList.add('hidden');
  state.detailEvent = null;
}

// === Модальное окно загрузки фотоотчёта ===

function openPhotoUploadModal(eventId) {
  const ev = state.events.find((item) => item.event_id === eventId);
  if (!ev) return;

  state.uploadTargetEvent = ev;
  state.compressedPhotos = [];

  const titleEl = document.getElementById('photoUploadEventTitle');
  const previewEl = document.getElementById('photoPreviewInfo');
  const noteEl = document.getElementById('photoTeacherNote');
  const inputEl = document.getElementById('photoFileInput');
  const modal = document.getElementById('photoUploadModal');

  if (titleEl) titleEl.textContent = ev.short_title;
  if (previewEl) previewEl.textContent = 'Выберите до 10 фотографий (с камеры или из галереи).';
  if (noteEl) noteEl.value = '';
  if (inputEl) inputEl.value = '';
  if (modal) modal.classList.remove('hidden');
}

function closePhotoUploadModal() {
  const modal = document.getElementById('photoUploadModal');
  if (modal) modal.classList.add('hidden');
  state.uploadTargetEvent = null;
  state.compressedPhotos = [];
}

async function handlePhotoFilesSelected(e) {
  const files = Array.from(e.target.files || []).slice(0, 10);
  const previewEl = document.getElementById('photoPreviewInfo');
  if (!files.length) {
    state.compressedPhotos = [];
    if (previewEl) previewEl.textContent = 'Файлы не выбраны.';
    return;
  }

  if (previewEl) previewEl.textContent = `Сжатие ${files.length} фото...`;
  try {
    const compressed = [];
    for (const file of files) {
      const item = await compressImageToJpeg(file, 1600, 0.8);
      compressed.push(item);
    }
    state.compressedPhotos = compressed;
    const totalKb = compressed.reduce((sum, p) => sum + p.sizeKb, 0);
    if (previewEl) {
      previewEl.textContent = `Готово к отправке: ${compressed.length} фото (~${totalKb} КБ после сжатия JPEG).`;
    }
  } catch (err) {
    state.compressedPhotos = [];
    if (previewEl) previewEl.textContent = err.message;
    showToast(err.message, 'error');
  }
}

async function handlePhotoUploadSubmit(e) {
  e.preventDefault();
  if (!state.uploadTargetEvent || state.compressedPhotos.length === 0) {
    showToast('Выберите хотя бы одну фотографию.', 'warn');
    return;
  }

  const submitBtn = document.getElementById('photoSubmitBtn');
  const note = document.getElementById('photoTeacherNote')?.value.trim() || '';
  const total = state.compressedPhotos.length;
  const eventId = state.uploadTargetEvent.event_id;

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner"></span><span>Отправка (${total} фото)...</span>`;
  }

  try {
    const photosPayload = state.compressedPhotos.map((photo, index) => ({
      base64: photo.base64,
      mimeType: photo.mimeType,
      fileName: `${eventId}_photo_${index + 1}.jpg`
    }));

    await apiRequest('uploadPhotoReport', {
      event_id: eventId,
      note,
      photos: photosPayload
    });

    showToast('Фотоотчёт успешно отправлен на проверку.', 'success');
    closePhotoUploadModal();
    if (typeof onDataUpdated === 'function') {
      await onDataUpdated();
    }
  } catch (err) {
    showToast(err.message || 'Не удалось загрузить фотоотчёт.', 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i data-lucide="upload"></i><span>Отправить фотоотчёт</span>';
      renderIcons();
    }
  }
}

function resolveResponsibleName(userId) {
  const id = String(userId || '').trim();
  if (!id) return 'Не назначен';
  const user = state.usersMap[id];
  return user ? user.full_name : id;
}
