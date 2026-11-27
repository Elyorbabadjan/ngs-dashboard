/**
 * Модуль «Обзор и планы»:
 * - Для admin / monitor / director: 4 KPI-карточки, 3 карточки разделов, поиск и фильтры.
 * - Для teacher: персональный список задач и загрузка фотоотчёта со сжатием через <canvas>.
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
  filters: {
    search: '',
    category: '',
    department: '',
    status: ''
  },
  uploadTargetEvent: null,
  compressedPhotos: []
};

let eventsBound = false;
let onDataUpdated = null;

/**
 * Инициализирует обработчики событий модуля обзора.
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
        renderEventsList();
      }
    });

    container.addEventListener('change', (e) => {
      if (e.target.id === 'filterCategory') {
        state.filters.category = e.target.value;
        renderEventsList();
      } else if (e.target.id === 'filterDepartment') {
        state.filters.department = e.target.value;
        renderEventsList();
      } else if (e.target.id === 'filterStatus') {
        state.filters.status = e.target.value;
        renderEventsList();
      }
    });

    container.addEventListener('click', (e) => {
      const uploadBtn = e.target.closest('[data-action="open-upload"]');
      if (uploadBtn) {
        const eventId = uploadBtn.getAttribute('data-event-id');
        openPhotoUploadModal(eventId);
      }
    });
  }

  // Модалка загрузки фотоотчёта учителем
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

  const isManager = ['admin', 'monitor', 'monitoring', 'director'].includes(activeRole);
  if (isManager) {
    renderManagerOverview(container);
  } else {
    renderTeacherOverview(container);
  }
  renderIcons();
}

/**
 * Отрисовка управленческого дашборда (admin / monitor / director).
 * @param {HTMLElement} container
 */
function renderManagerOverview(container) {
  const events = state.events;
  const total = events.length;
  const doneCount = events.filter((ev) => isEventDone(ev.status)).length;
  const inProgressCount = events.filter((ev) => isEventInProgress(ev.status)).length;
  const overdueCount = events.filter((ev) => isEventOverdue(ev)).length;
  const donePercent = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  const departments = Array.from(
    new Set(events.map((ev) => String(ev.department || '').trim()).filter(Boolean))
  ).sort();

  const categories = Array.from(
    new Set(DIVISIONS.concat(events.map((ev) => String(ev.category || '').trim()).filter(Boolean)))
  );

  const statuses = Array.from(
    new Set(events.map((ev) => String(ev.status || 'Pending').trim()).filter(Boolean))
  );

  container.innerHTML = `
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

    <div class="section-header">
      <div>
        <h2 class="section-title">Единый план мероприятий</h2>
        <p class="section-subtitle">Поиск и фильтрация по разделам, кафедрам и статусам</p>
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

    <div id="overviewEventsContainer"></div>
  `;

  renderEventsList();
}

/**
 * Карточка одного из 3 разделов с прогресс-баром.
 * @param {string} divName
 * @param {Array<Object>} events
 * @returns {string}
 */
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

/**
 * Отрисовка отфильтрованной таблицы/карточек мероприятий для менеджеров.
 */
function renderEventsList() {
  const target = document.getElementById('overviewEventsContainer');
  if (!target) return;

  const filtered = state.events.filter((ev) => {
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

  if (filtered.length === 0) {
    target.innerHTML = `
      <div class="card empty-state">
        <i data-lucide="calendar-off"></i>
        <p>Мероприятия по заданным фильтрам не найдены.</p>
      </div>
    `;
    renderIcons();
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
              <tr>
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
  renderIcons();
}

/**
 * Персональный кабинет учителя: только назначенные ему мероприятия и загрузка фотоотчёта.
 * @param {HTMLElement} container
 */
function renderTeacherOverview(container) {
  const events = state.events;

  if (events.length === 0) {
    container.innerHTML = `
      <div class="section-header">
        <div>
          <h2 class="section-title">Мои мероприятия</h2>
          <p class="section-subtitle">Назначенные вам задачи из единого плана школы</p>
        </div>
      </div>
      <div class="card empty-state">
        <i data-lucide="inbox"></i>
        <p>На данный момент у вас нет назначенных мероприятий.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="section-header">
      <div>
        <h2 class="section-title">Мои мероприятия (${events.length})</h2>
        <p class="section-subtitle">Загрузите фотоотчёт по выполненному пункту плана</p>
      </div>
    </div>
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

/**
 * Открывает модалку выбора и сжатия фотоотчёта для учителя.
 * @param {string} eventId
 */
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

/**
 * Сжимает выбранные учителем изображения через <canvas> до JPEG 1600px.
 * @param {Event} e
 */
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

/**
 * Отправка массива сжатых фотографий на сервер (action: 'uploadPhotoReport')
 * с защитой от двойного клика.
 * @param {SubmitEvent} e
 */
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
