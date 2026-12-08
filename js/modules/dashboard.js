/**
 * Модуль «Обзор и календарь», «План таблицей» (для не-админов) и «Фотоотчёты».
 * Этап 2: 3 категории (school, class, project), охват по звеньям, блокировка дат,
 * напарники (Assistant_ID), долгосрочные проекты с этапами подготовки,
 * Optimistic UI и галерея фотоотчёта с прямым скачиванием.
 */

import { apiRequest, createEvent, getLocalCache, setLocalCache } from '../api.js';
import {
  CATEGORIES,
  normalizeCategory,
  getCategoryLabel,
  normalizeScope,
  getScopeLabel,
  findBlockingSchoolEvent,
  splitFullName,
  escapeHtml,
  formatDateRu,
  isEventDone,
  isEventOverdue,
  getStatusBadgeInfo,
  compressImagesParallel,
  ensureDefaultClasses,
  initCustomDropdowns,
  syncCustomDropdown,
  initCustomDatepickers,
  syncCustomDatepicker,
  initSearchableCombobox,
  syncSearchableCombobox,
  initSearchClearButtons,
  renderIcons,
  showToast
} from './utils.js';

const EVENTS_CACHE_PREFIX = 'ngs_cache_events_';
const HOLIDAYS_CACHE_PREFIX = 'ngs_cache_holidays_';
const WEEKDAY_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WEEKDAY_FULL = [
  'Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'
];
const MONTH_NAMES_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
];
const MONTH_NAMES_GEN = [
  'янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.',
  'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'
];
const MONTH_NAMES_FULL_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
];

export function getCachedEvents(userId) {
  if (!userId) return null;
  const parsed = getLocalCache(EVENTS_CACHE_PREFIX + userId);
  return Array.isArray(parsed) ? parsed : null;
}

export function saveCachedEvents(userId, events) {
  if (!userId || !Array.isArray(events)) return;
  setLocalCache(EVENTS_CACHE_PREFIX + userId, events);
}

export function getCachedHolidays(userId) {
  if (!userId) return null;
  const parsed = getLocalCache(HOLIDAYS_CACHE_PREFIX + userId);
  return Array.isArray(parsed) ? parsed : null;
}

export function saveCachedHolidays(userId, holidays) {
  if (!userId || !Array.isArray(holidays)) return;
  setLocalCache(HOLIDAYS_CACHE_PREFIX + userId, holidays);
}

let state = {
  events: [],
  usersMap: {},
  classes: [],
  holidays: [],
  activeRole: 'teacher',
  currentUser: null,
  activeNav: 'overview',
  anchorDate: new Date(),
  filters: {
    search: '',
    category: '', // '' | 'school' | 'class' | 'project'
    department: '',
    status: ''
  },
  detailEvent: null,
  uploadTargetEvent: null,
  uploadPrepDate: '',
  compressedPhotos: []
};

let eventsBound = false;
let onDataUpdated = null;

export function initDashboardModule(refreshCallback) {
  onDataUpdated = refreshCallback;
  if (eventsBound) return;
  eventsBound = true;

  const mainEl = document.querySelector('.app-main');
  if (mainEl) {
    mainEl.addEventListener('input', (e) => {
      if (e.target.id === 'filterSearch') {
        state.filters.search = e.target.value.trim().toLowerCase();
        renderActiveDashboardSection();
      }
    });

    mainEl.addEventListener('change', (e) => {
      if (e.target.id === 'filterCategory') {
        state.filters.category = e.target.value;
        syncDirectionPillsUi();
        renderActiveDashboardSection();
      } else if (e.target.id === 'filterDepartment') {
        state.filters.department = e.target.value;
        renderActiveDashboardSection();
      } else if (e.target.id === 'filterStatus') {
        state.filters.status = e.target.value;
        renderActiveDashboardSection();
      }
    });

    mainEl.addEventListener('click', (e) => {
      const pillBtn = e.target.closest('[data-direction-pill]');
      if (pillBtn) {
        const val = pillBtn.getAttribute('data-direction-pill');
        state.filters.category = state.filters.category === val ? '' : val;
        const catSelect = document.getElementById('filterCategory');
        if (catSelect) {
          catSelect.value = state.filters.category;
          syncCustomDropdown(catSelect);
        }
        syncDirectionPillsUi();
        renderActiveDashboardSection();
        return;
      }

      if (e.target.closest('[data-action="open-create-class-event"]')) {
        if (state.activeRole === 'admin') {
          openCreateClassEventModal();
        }
        return;
      }

      const quickCreateBtn = e.target.closest('[data-action="quick-create-event"]');
      if (quickCreateBtn) {
        e.stopPropagation();
        if (state.activeRole !== 'admin') return;
        const dateStr = quickCreateBtn.getAttribute('data-date') || '';
        const holiday = getHolidayByDate(dateStr);
        if (holiday) {
          showToast(`Дата ${dateStr} отмечена как выходной («${holiday.title}»).`, 'warning');
          return;
        }
        openCreateClassEventModal(dateStr);
        return;
      }

      const holidayBtn = e.target.closest('[data-action="open-holiday-modal"]');
      if (holidayBtn) {
        e.stopPropagation();
        openHolidayModal(holidayBtn.getAttribute('data-date') || '');
        return;
      }

      const prepBtn = e.target.closest('[data-action="complete-prep-step"]');
      if (prepBtn) {
        const evId = prepBtn.getAttribute('data-event-id');
        const prepDate = prepBtn.getAttribute('data-prep-date');
        handleCompletePrepStep(evId, prepDate, true);
        return;
      }

      const navBtn = e.target.closest('[data-cal-nav]');
      if (navBtn) {
        handleCalendarNavigation(navBtn.getAttribute('data-cal-nav'));
        return;
      }

      const uploadBtn = e.target.closest('[data-action="open-upload"]');
      if (uploadBtn) {
        const evId = uploadBtn.getAttribute('data-event-id');
        const prepDate = uploadBtn.getAttribute('data-prep-date') || '';
        openPhotoUploadModal(evId, prepDate);
        return;
      }

      const detailTrigger = e.target.closest('[data-action="open-event-details"]');
      if (detailTrigger) {
        openEventDetailsModal(detailTrigger.getAttribute('data-event-id'));
        return;
      }
    });
  }

  const mq = window.matchMedia('(max-width: 767px)');
  if (mq && typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', () => {
      if (state.activeNav === 'overview') {
        renderCalendarSection();
        renderIcons();
      }
    });
  }

  // Модалка деталей мероприятия
  const detailModal = document.getElementById('eventDetailsModal');
  if (detailModal) {
    detailModal.addEventListener('click', (e) => {
      const prepBtn = e.target.closest('[data-action="complete-prep-step"]');
      if (prepBtn) {
        const evId = prepBtn.getAttribute('data-event-id');
        const prepDate = prepBtn.getAttribute('data-prep-date');
        const doneAttr = prepBtn.getAttribute('data-done') !== 'false';
        handleCompletePrepStep(evId, prepDate, doneAttr);
        return;
      }
      const uploadPrepBtn = e.target.closest('[data-action="open-upload"]');
      if (uploadPrepBtn) {
        const evId = uploadPrepBtn.getAttribute('data-event-id');
        const prepDate = uploadPrepBtn.getAttribute('data-prep-date') || '';
        closeEventDetailsModal();
        openPhotoUploadModal(evId, prepDate);
        return;
      }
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
      openPhotoUploadModal(targetId, '');
    });
  }

  const detailDownloadAllBtn = document.getElementById('detailDownloadAllBtn');
  if (detailDownloadAllBtn) {
    detailDownloadAllBtn.addEventListener('click', () => {
      if (!state.detailEvent) return;
      const urls = getEventDownloadUrls(state.detailEvent);
      if (urls.length === 0) {
        showToast('Ссылки для скачивания появятся после синхронизации отчёта.', 'info');
        return;
      }
      urls.forEach((url, index) => {
        setTimeout(() => {
          const link = document.createElement('a');
          link.href = url;
          link.target = '_blank';
          link.rel = 'noopener';
          link.download = '';
          document.body.appendChild(link);
          link.click();
          link.remove();
        }, index * 250);
      });
    });
  }

  const detailDeleteReportBtn = document.getElementById('detailDeleteReportBtn');
  if (detailDeleteReportBtn) {
    detailDeleteReportBtn.addEventListener('click', async () => {
      if (!state.detailEvent || state.activeRole !== 'admin') return;
      const eventId = state.detailEvent.event_id;
      if (!window.confirm('Удалить фотоотчёт и вернуть мероприятие в статус «Запланировано»?')) {
        return;
      }
      try {
        await apiRequest('deletePhotoReport', { event_id: eventId });
        state.detailEvent.status = 'Pending';
        state.detailEvent.progress = 0;
        state.detailEvent.file_ids = [];
        state.detailEvent.file_urls = [];
        state.detailEvent.download_urls = [];
        if (state.currentUser?.user_id) {
          saveCachedEvents(state.currentUser.user_id, state.events);
        }
        closeEventDetailsModal();
        showToast('Фотоотчёт удалён, статус возвращён в «Запланировано».', 'success');
        if (typeof onDataUpdated === 'function') await onDataUpdated();
      } catch (err) {
        showToast(err.message || 'Не удалось удалить фотоотчёт.', 'error');
      }
    });
  }

  // Модалка «Добавить мероприятие с классом» (учитель)
  const clsModal = document.getElementById('createClassEventModal');
  if (clsModal) {
    clsModal.addEventListener('click', (e) => {
      if (e.target === clsModal || e.target.closest('[data-close-modal="createClassEventModal"]')) {
        clsModal.classList.add('hidden');
      }
    });
  }
  const toggleAsstBtn = document.getElementById('toggleAssistantBtn');
  if (toggleAsstBtn) {
    toggleAsstBtn.addEventListener('click', () => {
      document.getElementById('clsEvAssistantWrap')?.classList.toggle('hidden');
    });
  }
  const clsDateInput = document.getElementById('clsEvDate');
  const clsClassSelect = document.getElementById('clsEvClass');
  if (clsDateInput) clsDateInput.addEventListener('change', validateClassEventDateLock);
  if (clsClassSelect) clsClassSelect.addEventListener('change', validateClassEventDateLock);

  const clsForm = document.getElementById('createClassEventForm');
  if (clsForm) {
    clsForm.addEventListener('submit', handleCreateClassEventSubmit);
  }

  // Модалка загрузки фотоотчёта
  const photoModal = document.getElementById('photoUploadModal');
  if (photoModal) {
    photoModal.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-action="remove-photo"]');
      if (removeBtn) {
        removeCompressedPhotoAt(Number(removeBtn.getAttribute('data-photo-index')));
        return;
      }
      if (e.target === photoModal || e.target.closest('[data-close-modal="photoUploadModal"]')) {
        closePhotoUploadModal();
      }
    });
  }

  const photoInput = document.getElementById('photoFileInput');
  if (photoInput) photoInput.addEventListener('change', handlePhotoFilesSelected);

  const photoForm = document.getElementById('photoUploadForm');
  if (photoForm) photoForm.addEventListener('submit', handlePhotoUploadSubmit);

  // Модалка управления выходным днём (только для admin)
  const holidayModal = document.getElementById('holidayModal');
  if (holidayModal) {
    holidayModal.addEventListener('click', (e) => {
      if (e.target === holidayModal || e.target.closest('[data-close-modal="holidayModal"]')) {
        holidayModal.classList.add('hidden');
      }
    });
  }
  const holidayForm = document.getElementById('holidayForm');
  if (holidayForm) {
    holidayForm.addEventListener('submit', handleHolidaySave);
  }
  const holidayRemoveBtn = document.getElementById('holidayRemoveBtn');
  if (holidayRemoveBtn) {
    holidayRemoveBtn.addEventListener('click', handleHolidayRemove);
  }
}

export function applyExternalFilters(patch) {
  if (patch.search !== undefined) {
    state.filters.search = String(patch.search || '').trim().toLowerCase();
  }
  if (patch.department !== undefined) {
    state.filters.department = String(patch.department || '');
  }
  renderDashboard(state.events, state.activeRole, state.usersMap, state.currentUser, state.activeNav, state.classes, state.holidays);
}

export function getActiveDepartmentFilter() {
  return state.filters.department;
}

export function renderDashboard(events, activeRole, usersMap = {}, currentUser = null, activeNav = 'overview', classes = [], holidays = []) {
  state.events = Array.isArray(events) ? events : [];
  state.activeRole = activeRole;
  state.usersMap = usersMap;
  state.currentUser = currentUser;
  state.activeNav = activeNav;
  state.classes = ensureDefaultClasses(classes);
  state.holidays = Array.isArray(holidays) ? holidays : [];

  if (activeNav === 'overview') {
    renderOverviewTab();
  } else if (activeNav === 'table' && !canEditPlansRole(activeRole)) {
    renderTableTab();
  } else if (activeNav === 'reports') {
    renderReportsTab();
  }
  initCustomDropdowns(document);
  initCustomDatepickers(document);
  initSearchClearButtons(document);
  renderIcons();
}

function renderActiveDashboardSection() {
  if (state.activeNav === 'overview') {
    renderCalendarSection();
  } else if (state.activeNav === 'table' && !canEditPlansRole(state.activeRole)) {
    renderTableBody();
  } else if (state.activeNav === 'reports') {
    renderReportsTab();
  }
  renderIcons();
}

function canEditPlansRole(role) {
  return role === 'admin';
}

function isManagerRole(role) {
  return ['admin', 'director', 'org_admin', 'monitor', 'monitoring'].includes(role);
}

function canUserUploadForEvent(ev) {
  const userId = String(state.currentUser?.user_id || '').trim();
  const cat = normalizeCategory(ev.category);
  const isOwner = String(ev.responsible_id || '').trim() === userId;
  const isAssistant = String(ev.assistant_id || '').trim() === userId;

  if (isAssistant && !isOwner) return false;
  if (state.activeRole === 'admin') return true;
  if (cat === 'school' && state.activeRole === 'org_admin') return true;
  return isOwner;
}

function isUserAssistantForEvent(ev) {
  const userId = String(state.currentUser?.user_id || '').trim();
  return Boolean(userId) &&
    String(ev.assistant_id || '').trim() === userId &&
    String(ev.responsible_id || '').trim() !== userId;
}

// === Вкладка 1: «Обзор и календарь» ===

function renderOverviewTab() {
  const container = document.getElementById('tabOverview');
  if (!container) return;

  const events = state.events;
  const total = events.length;
  const doneCount = events.filter((ev) => isEventDone(ev.status)).length;
  const plannedCount = total - doneCount;
  const overdueCount = events.filter((ev) => isEventOverdue(ev)).length;
  const donePercent = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  const { lastName, firstMiddle } = splitFullName(state.currentUser?.full_name || '');
  const greetingText = `Здравствуйте! ${firstMiddle || lastName}`;
  const departments = Array.from(
    new Set(events.map((ev) => String(ev.department || '').trim()).filter(Boolean))
  ).sort();
  const statuses = Array.from(
    new Set(events.map((ev) => String(ev.status || 'Pending').trim()).filter(Boolean))
  ).filter((s) => s.toLowerCase() !== 'на проверке');

  const isTeacher = state.activeRole === 'teacher';

  container.innerHTML = `
    <div class="dashboard-greeting-bar">
      <div>
        <h1 class="greeting-title">${escapeHtml(greetingText)}</h1>
      </div>
      ${state.activeRole === 'admin' ? `
        <button type="button" class="btn btn-primary" data-action="open-create-class-event">
          <i data-lucide="plus"></i>
          <span>Добавить мероприятие с классом</span>
        </button>
      ` : ''}
    </div>

    <div class="direction-pills" role="tablist" aria-label="Направления">
      <button type="button" class="direction-pill ${state.filters.category === '' ? 'active' : ''}" data-direction-pill="">
        Все направления
      </button>
      ${CATEGORIES.map((cat) => `
        <button type="button" class="direction-pill ${state.filters.category === cat.key ? 'active' : ''}" data-direction-pill="${cat.key}">
          ${escapeHtml(cat.label)}
        </button>
      `).join('')}
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top">
          <div class="kpi-top-left">
            <i data-lucide="layers"></i>
            <span>Всего мероприятий</span>
          </div>
          <svg class="kpi-spark" viewBox="0 0 48 20" fill="none">
            <path d="M2 16L14 11L24 13L35 6L46 8" stroke="#111827" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="kpi-bottom">
          <div class="kpi-value">${total}</div>
          <span class="badge badge-neutral">2026–2027</span>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-top">
          <div class="kpi-top-left">
            <i data-lucide="calendar-clock"></i>
            <span>Запланировано</span>
          </div>
          <svg class="kpi-spark" viewBox="0 0 48 20" fill="none">
            <path d="M2 14L12 14L22 9L34 11L46 5" stroke="#2563EB" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="kpi-bottom">
          <div class="kpi-value">${plannedCount}</div>
          <span class="badge badge-progress">Ожидают</span>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-top">
          <div class="kpi-top-left">
            <i data-lucide="check-circle-2"></i>
            <span>Выполнено</span>
          </div>
          <svg class="kpi-spark" viewBox="0 0 48 20" fill="none">
            <path d="M2 16L14 13L26 9L36 7L46 3" stroke="#15803D" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="kpi-bottom">
          <div class="kpi-value">${doneCount}</div>
          <span class="badge badge-done">Закрыто</span>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-top">
          <div class="kpi-top-left">
            <i data-lucide="trending-up"></i>
            <span>Процент выполнения</span>
          </div>
          ${renderProgressArcSvg(donePercent)}
        </div>
        <div class="kpi-bottom">
          <div class="kpi-value">${donePercent}%</div>
          <span class="badge ${overdueCount > 0 ? 'badge-danger' : 'badge-progress'}">
            ${overdueCount > 0 ? `Просрочено: ${overdueCount}` : 'В графике'}
          </span>
        </div>
      </div>
    </div>

    ${renderAttentionBlock(events)}

    <div class="filters-bar">
      <div class="input-icon-wrap">
        <i data-lucide="search"></i>
        <input id="filterSearch" type="text" class="input" placeholder="Поиск по названию, классу или учителю..." value="${escapeHtml(state.filters.search)}" />
      </div>
      <select id="filterCategory" class="select">
        <option value="">Все направления</option>
        ${CATEGORIES.map((c) => `<option value="${c.key}" ${state.filters.category === c.key ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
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

    <div id="calendarWorkspace"></div>
  `;

  renderCalendarSection();
}

function syncDirectionPillsUi() {
  document.querySelectorAll('[data-direction-pill]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-direction-pill') === state.filters.category);
  });
}

function buildGreetingInfo(totalTasks) {
  const now = new Date();
  const weekday = WEEKDAY_FULL[now.getDay()].toUpperCase();
  const day = now.getDate();
  const month = MONTH_NAMES_FULL_GEN[now.getMonth()].toUpperCase();

  const hour = now.getHours();
  let timeGreeting = 'Добрый вечер';
  if (hour >= 5 && hour < 12) timeGreeting = 'Доброе утро';
  else if (hour >= 12 && hour < 18) timeGreeting = 'Добрый день';

  const fullName = state.currentUser && state.currentUser.full_name
    ? state.currentUser.full_name.split(' ')[0]
    : 'коллега';

  return {
    overline: `${weekday}, ${day} ${month} • ЗАДАЧ В ПЛАНЕ: ${totalTasks}`,
    greeting: `${timeGreeting}, ${fullName}`
  };
}

function renderProgressArcSvg(percent) {
  const r = 8;
  const c = 2 * Math.PI * r;
  const offset = c - (Math.min(100, Math.max(0, percent)) / 100) * c;
  return `
    <svg width="22" height="22" viewBox="0 0 22 22" style="transform: rotate(-90deg);">
      <circle cx="11" cy="11" r="${r}" stroke="#E5E7EB" stroke-width="2.5" fill="none"/>
      <circle cx="11" cy="11" r="${r}" stroke="#2563EB" stroke-width="2.5" fill="none"
        stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" stroke-linecap="round"/>
    </svg>
  `;
}

function renderAttentionBlock(events) {
  const todayIso = toIsoDate(new Date());

  const urgentItems = events.filter((ev) => {
    if (isEventDone(ev.status)) return false;
    const statusLow = String(ev.status || '').trim().toLowerCase();
    if (statusLow === 'отклонено' || ev.date === todayIso || ev.end_date === todayIso) return true;
    return isEventOverdue(ev);
  });

  if (urgentItems.length === 0) return '';

  const shown = urgentItems.slice(0, 6);
  return `
    <div class="attention-card">
      <div class="attention-head">
        <div class="attention-title-wrap">
          <i data-lucide="bell-ring"></i>
          <span class="attention-overline">ТРЕБУЮТ ВНИМАНИЯ / БЛИЖАЙШИЕ ДЕДЛАЙНЫ (${urgentItems.length})</span>
        </div>
        <span class="badge badge-deadline">Срочно</span>
      </div>
      <div class="attention-items">
        ${shown.map((ev) => `
          <button type="button" class="attention-pill" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
            <span>${escapeHtml(ev.short_title)}</span>
            <span class="attention-pill-date">${escapeHtml(formatDateRu(ev.end_date || ev.date))}</span>
          </button>
        `).join('')}
      </div>
    </div>
  `;
}

// === Разворачивание долгосрочных проектов в календарные вхождения по дням ===

function expandEventsForCalendar(events) {
  const occurrencesByDate = {};
  const addOcc = (dateStr, item) => {
    if (!dateStr) return;
    if (!occurrencesByDate[dateStr]) occurrencesByDate[dateStr] = [];
    occurrencesByDate[dateStr].push(item);
  };

  events.forEach((ev) => {
    const cat = normalizeCategory(ev.category);
    if (cat === 'project' && ev.project_type === 'long') {
      const steps = Array.isArray(ev.prep_dates) ? ev.prep_dates : [];
      steps.forEach((step) => {
        if (step.date) {
          addOcc(step.date, { event: ev, occType: 'prep', prepStep: step });
        }
      });
      const finalDate = ev.end_date || ev.date;
      if (finalDate) {
        addOcc(finalDate, { event: ev, occType: 'final', prepStep: null });
      }
    } else {
      const d = ev.date || ev.start_date;
      if (d) {
        addOcc(d, { event: ev, occType: 'single', prepStep: null });
      }
    }
  });

  return occurrencesByDate;
}

function renderCalendarSection() {
  const target = document.getElementById('calendarWorkspace');
  if (!target) return;

  const filteredEvents = getFilteredEvents();
  const isMobile = window.matchMedia('(max-width: 767px)').matches;

  if (isMobile) {
    renderMobileFeed(target, filteredEvents);
    return;
  }

  const occByDate = expandEventsForCalendar(filteredEvents);
  const todayIso = toIsoDate(new Date());
  const periodTitle = `${MONTH_NAMES_NOM[state.anchorDate.getMonth()]} ${state.anchorDate.getFullYear()}`;
  const bodyHtml = renderMonthGrid(occByDate, todayIso);

  target.innerHTML = `
    <div class="calendar-shell">
      <div class="calendar-toolbar">
        <div class="calendar-nav">
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="prev">
            <i data-lucide="chevron-left"></i>
            <span>Пред. месяц</span>
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="today">Сегодня</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cal-nav="next">
            <span>След. месяц</span>
            <i data-lucide="chevron-right"></i>
          </button>
          <span class="calendar-period-title">${escapeHtml(periodTitle)}</span>
        </div>
      </div>

      ${bodyHtml}
    </div>
  `;
}

function renderMobileFeed(target, filteredEvents) {
  if (filteredEvents.length === 0) {
    target.innerHTML = `
      <div class="card empty-state">
        <i data-lucide="calendar-off"></i>
        <p>Мероприятия по выбранным фильтрам не найдены.</p>
      </div>
    `;
    return;
  }

  const occByDate = expandEventsForCalendar(filteredEvents);
  const sortedDates = Object.keys(occByDate).sort();

  const groupsHtml = sortedDates.map((dateKey) => {
    const cardsHtml = occByDate[dateKey].map((occ) => renderMobileOccCard(occ, dateKey)).join('');
    return `
      <div class="mobile-feed-group">
        <div class="mobile-feed-date">${escapeHtml(formatDateRu(dateKey))}</div>
        ${cardsHtml}
      </div>
    `;
  }).join('');

  target.innerHTML = `<div class="mobile-feed-list">${groupsHtml}</div>`;
}

function renderMobileOccCard(occ, dateKey) {
  const ev = occ.event;
  const cat = normalizeCategory(ev.category);
  const isDone = isEventDone(ev.status);
  const badge = getStatusBadgeInfo(ev.status, isEventOverdue(ev));
  const statusKind = getStatusKind(ev);
  const canUpload = canUserUploadForEvent(ev);
  const isAssistant = isUserAssistantForEvent(ev);
  const hasReport = isDone || (Array.isArray(ev.file_ids) && ev.file_ids.length > 0);

  const metaParts = [getCategoryLabel(cat)];
  if (ev.class_name) metaParts.push(ev.class_name);
  else if (cat === 'school') metaParts.push(getScopeLabel(ev.scope || 'all'));
  if (ev.responsible_id) metaParts.push(resolveResponsibleName(ev.responsible_id));

  let actionBtnHtml = '';
  if (occ.occType === 'prep') {
    const stepDone = Boolean(occ.prepStep && occ.prepStep.done);
    if (canUpload && !isDone && !stepDone) {
      actionBtnHtml = `
        <button type="button" class="btn btn-primary" style="width: 100%;"
          data-action="complete-prep-step" data-event-id="${escapeHtml(ev.event_id)}" data-prep-date="${escapeHtml(dateKey)}">
          <i data-lucide="check"></i>
          <span>Подготовка выполнена</span>
        </button>
      `;
    } else {
      actionBtnHtml = `
        <button type="button" class="btn btn-secondary" style="width: 100%;" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
          <i data-lucide="list-checks"></i>
          <span>${stepDone ? 'Этап выполнен • Детали' : 'Открыть проект'}</span>
        </button>
      `;
    }
  } else if (hasReport) {
    actionBtnHtml = `
      <button type="button" class="btn btn-secondary" style="width: 100%;" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
        <i data-lucide="images"></i>
        <span>Смотреть и скачать фото</span>
      </button>
    `;
  } else if (canUpload && !isDone) {
    const label = occ.occType === 'final' ? 'Загрузить финальный фотоотчёт и сдать проект' : 'Загрузить фотоотчёт';
    actionBtnHtml = `
      <button type="button" class="btn btn-primary" style="width: 100%;" data-action="open-upload" data-event-id="${escapeHtml(ev.event_id)}">
        <i data-lucide="camera"></i>
        <span>${label}</span>
      </button>
    `;
  } else {
    actionBtnHtml = `
      <button type="button" class="btn btn-secondary" style="width: 100%;" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
        <i data-lucide="eye"></i>
        <span>Подробнее</span>
      </button>
    `;
  }

  return `
    <div class="mobile-feed-card status-${statusKind}">
      <div class="mobile-feed-head">
        <div class="mobile-feed-title">${escapeHtml(ev.short_title)}</div>
        <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px;">
        ${cat === 'school' ? '<span class="badge badge-priority">Приоритет • Общешкольное</span>' : ''}
        ${isAssistant ? '<span class="badge badge-assistant">Помощник</span>' : ''}
        ${occ.occType === 'prep' ? '<span class="badge badge-progress">Этап подготовки</span>' : ''}
        ${occ.occType === 'final' ? '<span class="badge badge-deadline">Финальная сдача</span>' : ''}
      </div>
      <div class="mobile-feed-meta">${escapeHtml(metaParts.filter(Boolean).join(' • '))}</div>
      ${cat === 'project' && ev.project_type === 'long' ? renderProjectProgressHtml(ev) : ''}
      ${actionBtnHtml}
    </div>
  `;
}

function renderProjectProgressHtml(ev) {
  const steps = Array.isArray(ev.prep_dates) ? ev.prep_dates : [];
  const doneCount = steps.filter((s) => Boolean(s.done)).length;
  const pct = isEventDone(ev.status) ? 100 : (Number(ev.progress) || 0);
  const text = steps.length > 0 ? `${doneCount}/${steps.length} этапов • ${pct}%` : `${pct}%`;

  return `
    <div class="project-progress-wrap">
      <div class="project-progress-bar">
        <div class="project-progress-fill ${pct >= 100 ? 'is-done' : ''}" style="width: ${pct}%"></div>
      </div>
      <div class="project-progress-text">${escapeHtml(text)}</div>
    </div>
  `;
}

// === Вкладка 2: «План таблицей» (для director / teacher) ===

function renderTableTab() {
  const container = document.getElementById('tabTable');
  if (!container) return;

  const departments = Array.from(
    new Set(state.events.map((ev) => String(ev.department || '').trim()).filter(Boolean))
  ).sort();
  const statuses = Array.from(
    new Set(state.events.map((ev) => String(ev.status || 'Pending').trim()).filter(Boolean))
  );

  container.innerHTML = `
      <div class="section-header">
      <div>
        <h1 class="greeting-title">План таблицей</h1>
        <p class="section-subtitle">Полный список мероприятий с фильтрацией по направлениям и статусам</p>
      </div>
      ${state.activeRole === 'admin' ? `
        <button type="button" class="btn btn-primary" data-action="open-create-class-event">
          <i data-lucide="plus"></i>
          <span>Добавить мероприятие с классом</span>
        </button>
      ` : ''}
    </div>

    <div class="filters-bar">
      <div class="input-icon-wrap">
        <i data-lucide="search"></i>
        <input id="filterSearch" type="text" class="input" placeholder="Поиск по названию или ответственному..." value="${escapeHtml(state.filters.search)}" />
      </div>
      <select id="filterCategory" class="select">
        <option value="">Все направления</option>
        ${CATEGORIES.map((c) => `<option value="${c.key}" ${state.filters.category === c.key ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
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

    <div id="tableTabWorkspace"></div>
  `;

  renderTableBody();
}

function renderTableBody() {
  const target = document.getElementById('tableTabWorkspace');
  if (!target) return;

  const filtered = getFilteredEvents();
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
            <th>Направление / Класс</th>
            <th>Ответственный</th>
            <th>Срок</th>
            <th>Статус</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map((ev) => {
            const badge = getStatusBadgeInfo(ev.status, isEventOverdue(ev));
            const respName = resolveResponsibleName(ev.responsible_id);
            const cat = normalizeCategory(ev.category);
            const period = ev.project_type === 'long' && ev.start_date && ev.end_date
              ? `${formatDateRu(ev.start_date)} — ${formatDateRu(ev.end_date)}`
              : formatDateRu(ev.date);
            const evDateKey = String(ev.date || ev.start_date || '').trim();
            const isHolOrSun = isSundayIso(evDateKey) || Boolean(getHolidayByDate(evDateKey));

            return `
              <tr data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}" style="cursor: pointer;">
                <td class="td-primary">
                  <div class="cell-title">${escapeHtml(ev.short_title)}</div>
                  <div class="cell-sub">${escapeHtml(ev.event_id)}</div>
                </td>
                <td data-label="Направление / Класс">
                  <div>${escapeHtml(getCategoryLabel(cat))}</div>
                  <div class="cell-sub">${escapeHtml(ev.class_name || (cat === 'school' ? getScopeLabel(ev.scope) : ev.department) || '—')}</div>
                </td>
                <td data-label="Ответственный">
                  <div>${escapeHtml(respName)}</div>
                  ${ev.assistant_id ? `<div class="cell-sub">Помощник: ${escapeHtml(resolveResponsibleName(ev.assistant_id))}</div>` : ''}
                </td>
                <td data-label="Срок">
                  <span class="${isHolOrSun ? 'holiday-date-pill' : ''}">${escapeHtml(period)}</span>
                </td>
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

// === Вкладка 3: «Фотоотчёты» ===

function renderReportsTab() {
  const container = document.getElementById('tabReports');
  if (!container) return;

  const isManager = isManagerRole(state.activeRole);
  const filtered = getFilteredEvents();
  const relevant = isManager
    ? filtered.filter((ev) => isEventDone(ev.status) || (Array.isArray(ev.file_ids) && ev.file_ids.length > 0))
    : filtered;

  container.innerHTML = `
    <div class="section-header">
      <div>
        <h1 class="greeting-title">Фотоотчёты</h1>
        <p class="section-subtitle">${isManager ? 'Просмотр и скачивание загруженных фотоотчётов' : 'Загрузка и скачивание фотоотчётов'}</p>
      </div>
    </div>

    ${relevant.length === 0 ? `
      <div class="card empty-state">
        <i data-lucide="images"></i>
        <p>${isManager ? 'Отправленных фотоотчётов пока нет.' : 'У вас пока нет мероприятий для фотоотчёта.'}</p>
      </div>
    ` : `
      <div class="teacher-cards">
        ${relevant.map((ev) => {
          const badge = getStatusBadgeInfo(ev.status, isEventOverdue(ev));
          const isDone = isEventDone(ev.status);
          const canUpload = canUserUploadForEvent(ev);
          const hasReport = isDone || (Array.isArray(ev.file_ids) && ev.file_ids.length > 0);

          return `
            <div class="task-card">
              <div class="task-card-head">
                <div class="task-card-title">${escapeHtml(ev.short_title)}</div>
                <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
              </div>
              <div class="task-card-meta">
                <span><i data-lucide="calendar"></i>${escapeHtml(formatDateRu(ev.end_date || ev.date))}</span>
                <span><i data-lucide="folder"></i>${escapeHtml(getCategoryLabel(ev.category))}</span>
                <span><i data-lucide="user"></i>${escapeHtml(resolveResponsibleName(ev.responsible_id))}</span>
              </div>
              <div class="row-actions">
                ${hasReport ? `
                  <button type="button" class="btn btn-secondary btn-sm" style="flex: 1;" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
                    <i data-lucide="images"></i>
                    <span>Смотреть и скачать фото</span>
                  </button>
                ` : ''}
                ${canUpload && !isDone ? `
                  <button type="button" class="btn btn-primary btn-sm" style="flex: 1;" data-action="open-upload" data-event-id="${escapeHtml(ev.event_id)}">
                    <i data-lucide="camera"></i>
                    <span>Загрузить фото</span>
                  </button>
                ` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;
}

// === Хелперы фильтрации и календарной сетки ===

function getFilteredEvents() {
  return state.events.filter((ev) => {
    if (state.filters.category && normalizeCategory(ev.category) !== state.filters.category) {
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
      const asstName = ev.assistant_id ? resolveResponsibleName(ev.assistant_id) : '';
      const haystack = [
        ev.event_id,
        ev.short_title,
        ev.department,
        ev.class_name,
        getCategoryLabel(ev.category),
        respName,
        asstName
      ].join(' ').toLowerCase();
      if (!haystack.includes(state.filters.search)) {
        return false;
      }
    }
    return true;
  });
}

function handleCalendarNavigation(direction) {
  const current = new Date(state.anchorDate.getTime());
  if (direction === 'today') {
    state.anchorDate = new Date();
  } else {
    current.setMonth(current.getMonth() + (direction === 'prev' ? -1 : 1));
    state.anchorDate = current;
  }
  renderCalendarSection();
  renderIcons();
}

function getHolidayByDate(iso) {
  if (!iso || !Array.isArray(state.holidays)) return null;
  return state.holidays.find((h) => String(h.date || '').trim() === iso) || null;
}

function renderCellHoverAction(iso, isSunday, holiday) {
  if (isSunday || state.activeRole !== 'admin') {
    return '';
  }
  const titleText = holiday ? 'Снять выходной' : 'Назначить выходной';
  return `
    <div class="cal-cell-actions-group">
      ${!holiday ? `
        <button type="button" class="cal-cell-action cal-cell-action-add"
          data-action="quick-create-event" data-date="${escapeHtml(iso)}"
          title="Добавить мероприятие на ${escapeHtml(formatDateRu(iso))}" aria-label="Добавить мероприятие">
          <i data-lucide="plus"></i>
        </button>
      ` : ''}
      <button type="button" class="cal-cell-action cal-cell-action-holiday ${holiday ? 'is-active' : ''}"
        data-action="open-holiday-modal" data-date="${escapeHtml(iso)}"
        title="${titleText}" aria-label="${titleText}">
        <i data-lucide="flag"></i>
      </button>
    </div>
  `;
}

function renderMonthGrid(occByDate, todayIso) {
  const year = state.anchorDate.getFullYear();
  const month = state.anchorDate.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const lastOfMonth = new Date(year, month + 1, 0);

  const cursor = getMonday(firstOfMonth);
  const cellsHtml = [];

  for (let i = 0; i < 42; i++) {
    if (i >= 28 && cursor > lastOfMonth && cursor.getDay() === 1) {
      break;
    }
    const iso = toIsoDate(cursor);
    const isOutside = cursor.getMonth() !== month;
    const isToday = iso === todayIso;
    const isSunday = cursor.getDay() === 0;
    const holiday = getHolidayByDate(iso);
    const dayOccs = occByDate[iso] || [];

    cellsHtml.push(`
      <div class="cal-month-cell ${isOutside ? 'is-outside' : ''} ${isToday ? 'is-today' : ''} ${isSunday ? 'is-sunday' : ''} ${holiday ? 'is-holiday' : ''}">
        <div class="cal-month-head">
          <div class="cal-month-date">${cursor.getDate()}</div>
          ${!isOutside ? renderCellHoverAction(iso, isSunday, holiday) : ''}
        </div>
        ${holiday ? `
          <div class="cal-holiday-card">
            <div class="cal-holiday-label">Выходной</div>
            <div class="cal-holiday-title">${escapeHtml(holiday.title)}</div>
          </div>
        ` : ''}
        ${dayOccs.map((occ) => renderCalendarOccCard(occ)).join('')}
      </div>
    `);
    cursor.setDate(cursor.getDate() + 1);
  }

  return `
    <div class="calendar-month-weekdays">
      ${WEEKDAY_SHORT.map((d, idx) => `<div class="calendar-month-weekday ${idx === 6 ? 'is-sunday' : ''}">${d}</div>`).join('')}
    </div>
    <div class="calendar-month-grid">${cellsHtml.join('')}</div>
  `;
}

function renderCalendarOccCard(occ) {
  const ev = occ.event;
  const cat = normalizeCategory(ev.category);
  const done = isEventDone(ev.status);
  const statusText = done ? 'Выполнено' : 'Запланировано';
  const badgeText = ev.class_name ? ev.class_name : getCategoryLabel(cat);
  const teacherName = ev.responsible_id ? resolveResponsibleName(ev.responsible_id) : '';

  return `
    <div role="button" tabindex="0" class="cal-event-card cat-${escapeHtml(cat)}" data-action="open-event-details" data-event-id="${escapeHtml(ev.event_id)}">
      <div class="cal-event-top">
        <span class="cal-class-badge">${escapeHtml(badgeText)}</span>
        <span class="cal-mini-status ${done ? 'is-done' : 'is-planned'}">${statusText}</span>
      </div>
      <div class="cal-event-title">${escapeHtml(ev.short_title)}</div>
      ${teacherName ? `<div class="cal-event-meta">${escapeHtml(teacherName)}</div>` : ''}
    </div>
  `;
}

function getStatusKind(ev) {
  const low = String(ev.status || 'Pending').trim().toLowerCase();
  if (low === 'completed' || low === 'выполнено' || low === 'done' || low === 'approved') return 'done';
  if (low === 'в работе') return 'progress';
  if (low === 'на проверке' || low === 'перенесено') return 'warning';
  if (low === 'отклонено' || low === 'rejected' || isEventOverdue(ev)) return 'danger';
  return 'neutral';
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

// === Создание классного мероприятия учителем (с проверкой блокировки дат) ===

function openCreateClassEventModal(presetDate = '') {
  if (state.activeRole !== 'admin') return;
  const modal = document.getElementById('createClassEventModal');
  if (!modal) return;

  const user = state.currentUser || {};
  const userScope = normalizeScope(user.stage);

  const availableClasses = state.classes.slice().sort((a, b) => {
    const ma = String(a.name || '').match(/^(\d+)/);
    const mb = String(b.name || '').match(/^(\d+)/);
    if (ma && mb && ma[1] !== mb[1]) return parseInt(ma[1], 10) - parseInt(mb[1], 10);
    return String(a.name || '').localeCompare(String(b.name || ''), 'ru');
  });

  const classSelect = document.getElementById('clsEvClass');
  if (classSelect) {
    classSelect.innerHTML = availableClasses.length > 0
      ? [
          '<option value="">Выберите класс...</option>',
          ...availableClasses.map((c) => `<option value="${escapeHtml(c.class_id)}" data-name="${escapeHtml(c.name)}" data-stage="${escapeHtml(c.stage)}" data-badge="${escapeHtml(c.stage)}">${escapeHtml(c.name)}</option>`)
        ].join('')
      : '<option value="">Нет классов в справочнике</option>';
  }

  const activeEmployees = Object.values(state.usersMap)
    .filter((u) => u.status === 'Active')
    .sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || ''), 'ru'));

  const respSelect = document.getElementById('clsEvResponsible');
  if (respSelect) {
    respSelect.innerHTML = [
      '<option value="">Выберите ответственного...</option>',
      ...activeEmployees.map((u) => `<option value="${escapeHtml(u.user_id)}" data-badge="${escapeHtml(u.department || 'Учитель')}">${escapeHtml(u.full_name)}</option>`)
    ].join('');
    respSelect.value = user.user_id || '';
  }

  const asstSelect = document.getElementById('clsEvAssistant');
  if (asstSelect) {
    asstSelect.innerHTML = [
      '<option value="">Без помощника</option>',
      ...activeEmployees.map((u) => `<option value="${escapeHtml(u.user_id)}" data-badge="${escapeHtml(u.department || 'Учитель')}">${escapeHtml(u.full_name)}</option>`)
    ].join('');
    asstSelect.value = '';
  }

  document.getElementById('clsEvAssistantWrap')?.classList.add('hidden');
  document.getElementById('clsEvTitle').value = '';
  const clsDateInput = document.getElementById('clsEvDate');
  if (clsDateInput) {
    clsDateInput.value = presetDate || toIsoDate(new Date());
  }
  validateClassEventDateLock();

  modal.classList.remove('hidden');
  initCustomDropdowns(modal);
  initCustomDatepickers(modal);
  if (clsDateInput) syncCustomDatepicker(clsDateInput);
  if (classSelect) {
    initSearchableCombobox(classSelect, {
      emptyLabel: 'Выберите класс...',
      placeholder: 'Поиск класса по цифре или букве...',
      allowEmpty: false
    });
  }
  if (respSelect) {
    initSearchableCombobox(respSelect, {
      emptyLabel: 'Выберите ответственного...',
      placeholder: 'Начните вводить ФИО или кафедру...',
      allowEmpty: false,
      getExcludedValues: () => (asstSelect && asstSelect.value ? [asstSelect.value] : [])
    });
    if (!respSelect._pairSyncBound) {
      respSelect._pairSyncBound = true;
      respSelect.addEventListener('change', () => {
        if (asstSelect && respSelect.value && asstSelect.value === respSelect.value) {
          asstSelect.value = '';
          syncSearchableCombobox(asstSelect);
        }
      });
    }
  }
  if (asstSelect) {
    initSearchableCombobox(asstSelect, {
      emptyLabel: 'Без помощника',
      placeholder: 'Начните вводить ФИО или кафедру...',
      allowEmpty: true,
      getExcludedValues: () => (respSelect && respSelect.value ? [respSelect.value] : [])
    });
    if (!asstSelect._pairSyncBound) {
      asstSelect._pairSyncBound = true;
      asstSelect.addEventListener('change', () => {
        if (respSelect && asstSelect.value && asstSelect.value === respSelect.value) {
          asstSelect.value = '';
          syncSearchableCombobox(asstSelect);
          showToast('Ответственный и учитель-помощник не могут быть одним и тем же сотрудником.', 'warn');
        }
      });
    }
  }
  renderIcons();
}

function isSundayIso(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
  const parts = iso.split('-').map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]).getDay() === 0;
}

function validateClassEventDateLock() {
  const dateVal = document.getElementById('clsEvDate')?.value || '';
  const classSelect = document.getElementById('clsEvClass');
  const selectedOption = classSelect?.selectedOptions?.[0];
  const classStage = selectedOption ? selectedOption.getAttribute('data-stage') : state.currentUser?.stage;
  const targetScope = normalizeScope(classStage);

  const isSunday = isSundayIso(dateVal);
  const holiday = getHolidayByDate(dateVal);
  const conflict = findBlockingSchoolEvent(state.events, dateVal, targetScope);
  const warnBox = document.getElementById('clsEvDateWarning');
  const submitBtn = document.getElementById('clsEvSubmitBtn');

  if (isSunday) {
    if (warnBox) {
      warnBox.querySelector('span').textContent = 'Воскресенье — выходной день. Создание мероприятий на эту дату заблокировано.';
      warnBox.classList.remove('hidden');
    }
    if (submitBtn) submitBtn.disabled = true;
  } else if (holiday) {
    if (warnBox) {
      warnBox.querySelector('span').textContent = `Дата ${dateVal} отмечена как выходной («${holiday.title}»). Создание мероприятий заблокировано.`;
      warnBox.classList.remove('hidden');
    }
    if (submitBtn) submitBtn.disabled = true;
  } else if (conflict) {
    if (warnBox) {
      warnBox.querySelector('span').textContent = `Эта дата занята общешкольным мероприятием «${conflict.short_title}». Выберите другую дату.`;
      warnBox.classList.remove('hidden');
    }
    if (submitBtn) submitBtn.disabled = true;
  } else {
    if (warnBox) warnBox.classList.add('hidden');
    if (submitBtn) submitBtn.disabled = false;
  }
}

function openHolidayModal(dateIso) {
  const modal = document.getElementById('holidayModal');
  if (!modal || !dateIso) return;
  const existing = getHolidayByDate(dateIso);

  document.getElementById('holidayDateInput').value = dateIso;
  document.getElementById('holidayModalDateLabel').textContent = formatDateRu(dateIso);
  document.getElementById('holidayTitleInput').value = existing ? existing.title : '';
  document.getElementById('holidayModalTitle').textContent = existing ? 'Выходной день' : 'Назначить выходной день';

  const saveBtn = document.getElementById('holidaySaveBtn');
  if (saveBtn) {
    const spanEl = saveBtn.querySelector('span');
    if (spanEl) spanEl.textContent = existing ? 'Сохранить изменения' : 'Назначить выходным';
  }
  const removeBtn = document.getElementById('holidayRemoveBtn');
  if (removeBtn) {
    removeBtn.classList.toggle('hidden', !existing);
  }

  modal.classList.remove('hidden');
  initCustomDropdowns(modal);
  renderIcons();
}

async function handleHolidaySave(e) {
  e.preventDefault();
  const dateIso = document.getElementById('holidayDateInput')?.value || '';
  const title = document.getElementById('holidayTitleInput')?.value.trim() || '';
  if (!dateIso || !title) return;

  try {
    await apiRequest('setHoliday', { date: dateIso, title });
    document.getElementById('holidayModal')?.classList.add('hidden');
    showToast(`Выходной день ${formatDateRu(dateIso)} сохранён.`, 'success');
    if (onDataUpdated) await onDataUpdated();
  } catch (err) {
    showToast(err.message || 'Не удалось сохранить выходной день.', 'error');
  }
}

async function handleHolidayRemove() {
  const dateIso = document.getElementById('holidayDateInput')?.value || '';
  if (!dateIso) return;

  try {
    await apiRequest('removeHoliday', { date: dateIso });
    document.getElementById('holidayModal')?.classList.add('hidden');
    showToast(`Выходной день ${formatDateRu(dateIso)} отменён.`, 'success');
    if (onDataUpdated) await onDataUpdated();
  } catch (err) {
    showToast(err.message || 'Не удалось отменить выходной день.', 'error');
  }
}

async function handleCreateClassEventSubmit(e) {
  e.preventDefault();
  const dateVal = document.getElementById('clsEvDate').value;
  const titleVal = document.getElementById('clsEvTitle').value.trim();
  const classSelect = document.getElementById('clsEvClass');
  const selectedOpt = classSelect?.selectedOptions?.[0];
  const classId = classSelect?.value || '';
  const className = selectedOpt ? selectedOpt.getAttribute('data-name') : '';
  const classStage = selectedOpt ? selectedOpt.getAttribute('data-stage') : (state.currentUser?.stage || 'Общешкольная');
  const responsibleId = document.getElementById('clsEvResponsible')?.value || state.currentUser?.user_id || '';
  const assistantId = document.getElementById('clsEvAssistant')?.value || '';
  const respUser = state.usersMap[responsibleId];

  if (!classId || !responsibleId) {
    showToast('Выберите класс и ответственного сотрудника.', 'warn');
    return;
  }
  if (assistantId && assistantId === responsibleId) {
    showToast('Ответственный и учитель-помощник не могут быть одним и тем же сотрудником.', 'warn');
    return;
  }

  try {
    await createEvent({
      category: 'class',
      date: dateVal,
      class_id: classId,
      class_name: className,
      stage: classStage,
      department: (respUser && respUser.department) || state.currentUser?.department || '',
      short_title: titleVal,
      responsible_id: responsibleId,
      assistant_id: assistantId
    });
    document.getElementById('createClassEventModal').classList.add('hidden');
    showToast('Мероприятие с классом создано.', 'success');
    if (typeof onDataUpdated === 'function') await onDataUpdated();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// === Этапы долгосрочного проекта ===

async function handleCompletePrepStep(eventId, prepDate, doneVal) {
  const ev = state.events.find((item) => item.event_id === eventId);
  if (!ev) return;

  try {
    const res = await apiRequest('completePrepStep', {
      event_id: eventId,
      prep_date: prepDate,
      done: doneVal
    });
    if (res.data) {
      ev.prep_dates = res.data.prep_dates;
      ev.progress = res.data.progress;
      if (state.currentUser?.user_id) {
        saveCachedEvents(state.currentUser.user_id, state.events);
      }
    }
    showToast(`Этап подготовки отмечен (${res.data.progress}%).`, 'success');
    renderDashboard(state.events, state.activeRole, state.usersMap, state.currentUser, state.activeNav, state.classes);
    if (state.detailEvent && state.detailEvent.event_id === eventId) {
      openEventDetailsModal(eventId);
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// === Модальное окно деталей и галереи с прямым скачиванием фото ===

function getEventDownloadUrls(ev) {
  if (Array.isArray(ev.download_urls) && ev.download_urls.length > 0) {
    return ev.download_urls;
  }
  if (Array.isArray(ev.file_ids) && ev.file_ids.length > 0) {
    return ev.file_ids.map((id) => `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`);
  }
  return [];
}

function openEventDetailsModal(eventId) {
  const ev = state.events.find((item) => item.event_id === eventId);
  if (!ev) return;

  state.detailEvent = ev;
  const cat = normalizeCategory(ev.category);
  const badge = getStatusBadgeInfo(ev.status, isEventOverdue(ev));
  const isDone = isEventDone(ev.status);
  const canUpload = canUserUploadForEvent(ev);
  const isAssistant = isUserAssistantForEvent(ev);
  const fileIds = Array.isArray(ev.file_ids) ? ev.file_ids : [];
  const hasReport = isDone || fileIds.length > 0;

  document.getElementById('detailEventTitle').textContent = ev.short_title || 'Мероприятие';
  document.getElementById('detailEventId').textContent = ev.event_id || '';

  const prepSteps = Array.isArray(ev.prep_dates) ? ev.prep_dates : [];
  const prepStepsHtml = cat === 'project' && ev.project_type === 'long' && prepSteps.length > 0
    ? `
      <div style="margin-bottom: 16px;">
        ${renderProjectProgressHtml(ev)}
        <div class="prep-steps-list">
          ${prepSteps.map((step) => `
            <div class="prep-step-row">
              <div>
                <strong>${escapeHtml(formatDateRu(step.date))}</strong>
                <span class="badge ${step.done ? 'badge-done' : 'badge-neutral'}" style="margin-left: 8px;">
                  ${step.done ? 'Выполнено' : 'В плане'}
                </span>
              </div>
              ${canUpload && !isDone ? `
                <div class="row-actions">
                  ${!step.done ? `
                    <button type="button" class="btn btn-primary btn-sm" data-action="complete-prep-step" data-event-id="${escapeHtml(ev.event_id)}" data-prep-date="${escapeHtml(step.date)}" data-done="true">
                      <i data-lucide="check"></i>
                      <span>Подготовка выполнена</span>
                    </button>
                  ` : ''}
                  <button type="button" class="btn btn-secondary btn-sm" data-action="open-upload" data-event-id="${escapeHtml(ev.event_id)}" data-prep-date="${escapeHtml(step.date)}">
                    <i data-lucide="camera"></i>
                    <span>Фото</span>
                  </button>
                </div>
              ` : ''}
            </div>
          `).join('')}
        </div>
      </div>
    `
    : '';

  const galleryHtml = fileIds.length > 0
    ? `
      <div class="report-gallery">
        ${fileIds.map((fileId, idx) => {
          const thumbUrl = `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=w400`;
          const fullUrl = `https://lh3.googleusercontent.com/d/${encodeURIComponent(fileId)}=w1200`;
          const downloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
          return `
            <div class="report-photo-card">
              <a href="${fullUrl}" target="_blank" rel="noopener" title="Открыть крупно">
                <img src="${thumbUrl}" alt="Фотоотчёт ${idx + 1}" class="report-photo-thumb" loading="lazy" />
              </a>
              <a href="${downloadUrl}" target="_blank" rel="noopener" download class="report-download-link">
                <i data-lucide="download"></i>
                <span>Скачать фото</span>
              </a>
            </div>
          `;
        }).join('')}
      </div>
    `
    : (hasReport
      ? '<div class="detail-report-box">Фотоотчёт загружен (статус: ' + escapeHtml(badge.label) + ').</div>'
      : '');

  const dateText = ev.project_type === 'long' && ev.start_date && ev.end_date
    ? `${formatDateRu(ev.start_date)} — ${formatDateRu(ev.end_date)}`
    : formatDateRu(ev.date);

  const bodyEl = document.getElementById('detailEventBody');
  bodyEl.innerHTML = `
    <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px;">
      ${cat === 'school' ? '<span class="badge badge-priority">Приоритет • Общешкольное</span>' : ''}
      ${isAssistant ? '<span class="badge badge-assistant">Вы назначены помощником</span>' : ''}
    </div>

    <div class="detail-list">
      <div class="detail-row">
        <span class="detail-label">Статус</span>
        <span class="detail-value"><span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span></span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Направление</span>
        <span class="detail-value">${escapeHtml(getCategoryLabel(cat))}</span>
      </div>
      ${cat === 'school' ? `
        <div class="detail-row">
          <span class="detail-label">Охват</span>
          <span class="detail-value">${escapeHtml(getScopeLabel(ev.scope || 'all'))}</span>
        </div>
      ` : ''}
      ${ev.class_name ? `
        <div class="detail-row">
          <span class="detail-label">Класс</span>
          <span class="detail-value">${escapeHtml(ev.class_name)}</span>
        </div>
      ` : ''}
      <div class="detail-row">
        <span class="detail-label">Дата / Период</span>
        <span class="detail-value">${escapeHtml(dateText)}</span>
      </div>
      <div class="detail-row">
        <span class="detail-label">Ответственный</span>
        <span class="detail-value">${escapeHtml(resolveResponsibleName(ev.responsible_id))}</span>
      </div>
      ${ev.assistant_id ? `
        <div class="detail-row">
          <span class="detail-label">Помощник</span>
          <span class="detail-value">${escapeHtml(resolveResponsibleName(ev.assistant_id))}</span>
        </div>
      ` : ''}
      ${ev.report_note ? `
        <div class="detail-row">
          <span class="detail-label">Комментарий</span>
          <span class="detail-value">${escapeHtml(ev.report_note)}</span>
        </div>
      ` : ''}
    </div>

    ${prepStepsHtml}
    ${galleryHtml}
  `;

  const uploadBtn = document.getElementById('detailUploadBtn');
  if (uploadBtn) {
    const showUpload = canUpload && !isDone;
    uploadBtn.classList.toggle('hidden', !showUpload);
    const labelEl = uploadBtn.querySelector('span');
    if (labelEl) {
      labelEl.textContent = (cat === 'project' && ev.project_type === 'long')
        ? 'Загрузить финальный фотоотчёт и сдать проект'
        : 'Загрузить фотоотчёт';
    }
  }

  const downloadAllBtn = document.getElementById('detailDownloadAllBtn');
  if (downloadAllBtn) downloadAllBtn.classList.toggle('hidden', fileIds.length === 0);

  const deleteReportBtn = document.getElementById('detailDeleteReportBtn');
  if (deleteReportBtn) {
    deleteReportBtn.classList.toggle('hidden', state.activeRole !== 'admin' || !hasReport);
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

function openPhotoUploadModal(eventId, prepDate = '') {
  const ev = state.events.find((item) => item.event_id === eventId);
  if (!ev) return;

  state.uploadTargetEvent = ev;
  state.uploadPrepDate = prepDate;
  state.compressedPhotos = [];

  const titleEl = document.getElementById('photoUploadEventTitle');
  const noteEl = document.getElementById('photoTeacherNote');
  const inputEl = document.getElementById('photoFileInput');
  const modal = document.getElementById('photoUploadModal');

  if (titleEl) {
    titleEl.textContent = prepDate
      ? `${ev.short_title} (этап ${formatDateRu(prepDate)})`
      : ev.short_title;
  }
  if (noteEl) noteEl.value = '';
  if (inputEl) inputEl.value = '';
  renderPhotoPreviews();
  if (modal) modal.classList.remove('hidden');
  renderIcons();
}

function closePhotoUploadModal() {
  const modal = document.getElementById('photoUploadModal');
  if (modal) modal.classList.add('hidden');
  state.uploadTargetEvent = null;
  state.uploadPrepDate = '';
  state.compressedPhotos = [];
}

function removeCompressedPhotoAt(index) {
  if (isNaN(index) || index < 0 || index >= state.compressedPhotos.length) return;
  state.compressedPhotos.splice(index, 1);
  renderPhotoPreviews();
  renderIcons();
}

function renderPhotoPreviews() {
  const previewEl = document.getElementById('photoPreviewInfo');
  const gridEl = document.getElementById('photoPreviewGrid');
  const photos = state.compressedPhotos;

  if (photos.length === 0) {
    if (previewEl) previewEl.textContent = 'Снимки ещё не выбраны (до 10 фото).';
    if (gridEl) gridEl.innerHTML = '';
    return;
  }

  const totalKb = photos.reduce((sum, p) => sum + p.sizeKb, 0);
  if (previewEl) {
    previewEl.textContent = `Выбрано: ${photos.length} фото (~${totalKb} КБ после сжатия JPEG 900px).`;
  }
  if (gridEl) {
    gridEl.innerHTML = photos.map((p, idx) => `
      <div class="photo-preview-item">
        <img src="${p.dataUrl}" alt="Фото ${idx + 1}" />
        <button type="button" class="photo-remove-btn" data-action="remove-photo" data-photo-index="${idx}" aria-label="Удалить фото">
          <i data-lucide="x"></i>
        </button>
      </div>
    `).join('');
  }
}

async function handlePhotoFilesSelected(e) {
  const newlySelected = Array.from(e.target.files || []);
  const previewEl = document.getElementById('photoPreviewInfo');
  if (!newlySelected.length) return;

  const availableSlots = Math.max(0, 10 - state.compressedPhotos.length);
  const filesToProcess = newlySelected.slice(0, availableSlots);
  if (filesToProcess.length === 0) {
    showToast('Максимум 10 фотографий в одном отчёте.', 'warn');
    return;
  }

  if (previewEl) previewEl.textContent = `Быстрое сжатие ${filesToProcess.length} фото...`;
  try {
    const compressed = await compressImagesParallel(filesToProcess, 900, 0.65);
    state.compressedPhotos = state.compressedPhotos.concat(compressed);
    e.target.value = '';
    renderPhotoPreviews();
    renderIcons();
  } catch (err) {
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

  const targetEvent = state.uploadTargetEvent;
  const eventId = targetEvent.event_id;
  const prepDate = state.uploadPrepDate;
  const previousStatus = targetEvent.status;
  const previousProgress = targetEvent.progress;
  const note = document.getElementById('photoTeacherNote')?.value.trim() || '';
  const photosPayload = state.compressedPhotos.map((photo, index) => ({
    base64: photo.base64,
    mimeType: photo.mimeType,
    fileName: `${eventId}_photo_${index + 1}.jpg`
  }));

  // Optimistic UI: авто-выполнение в статус completed (100%) без модерации
  closePhotoUploadModal();
  if (!prepDate) {
    targetEvent.status = 'completed';
    targetEvent.progress = 100;
  }
  if (state.currentUser?.user_id) {
    saveCachedEvents(state.currentUser.user_id, state.events);
  }
  renderDashboard(state.events, state.activeRole, state.usersMap, state.currentUser, state.activeNav, state.classes);

  const bgIndicator = document.getElementById('bgUploadIndicator');
  const bgText = document.getElementById('bgUploadText');
  if (bgText) bgText.textContent = `Фоновая отправка (${photosPayload.length} фото)...`;
  if (bgIndicator) bgIndicator.classList.remove('hidden');

  try {
    const res = await apiRequest(
      'uploadPhotoReport',
      { event_id: eventId, prep_date: prepDate, note, photos: photosPayload },
      { silentLoader: true }
    );
    if (res.data) {
      if (Array.isArray(res.data.file_ids)) {
        targetEvent.file_ids = res.data.file_ids;
        targetEvent.file_urls = res.data.file_urls || [];
        targetEvent.download_urls = res.data.download_urls || [];
      }
      targetEvent.status = res.data.status || 'completed';
      targetEvent.progress = res.data.progress !== undefined ? res.data.progress : 100;
      targetEvent.report_note = note;
    }
    showToast('Фотоотчёт доставлен. Статус обновлён на «Выполнено».', 'success');
    if (typeof onDataUpdated === 'function') {
      await onDataUpdated();
    }
  } catch (err) {
    targetEvent.status = previousStatus;
    targetEvent.progress = previousProgress;
    if (state.currentUser?.user_id) {
      saveCachedEvents(state.currentUser.user_id, state.events);
    }
    renderDashboard(state.events, state.activeRole, state.usersMap, state.currentUser, state.activeNav, state.classes);
    showToast(err.message || 'Не удалось загрузить фотоотчёт.', 'error');
  } finally {
    if (bgIndicator) bgIndicator.classList.add('hidden');
  }
}

function resolveResponsibleName(userId) {
  const id = String(userId || '').trim();
  if (!id) return 'Не назначен';
  const user = state.usersMap[id];
  return user ? user.full_name : id;
}
