/**
 * Вспомогательные утилиты фронтенда: защита от XSS, форматирование,
 * клиентское сжатие фото через <canvas>, уведомления и иконки Lucide.
 */

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/**
 * Безопасное экранирование HTML для предотвращения XSS.
 * @param {*} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Инициализирует/обновляет SVG-иконки Lucide в DOM.
 */
export function renderIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

/**
 * Показывает всплывающее уведомление (Toast).
 * @param {string} message
 * @param {'info'|'success'|'error'|'warn'} [type='info']
 */
export function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const iconName = type === 'success'
    ? 'check-circle-2'
    : type === 'error'
      ? 'alert-circle'
      : type === 'warn'
        ? 'alert-triangle'
        : 'info';

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `<i data-lucide="${iconName}"></i><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  renderIcons();

  setTimeout(() => {
    toast.remove();
  }, 4000);
}

/**
 * Форматирует дату YYYY-MM-DD в читаемый формат ДД.ММ.ГГГГ.
 * @param {string} dateStr
 * @returns {string}
 */
export function formatDateRu(dateStr) {
  const clean = String(dateStr || '').trim();
  if (!clean) return '—';
  const parts = clean.split('-');
  if (parts.length === 3) {
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }
  return clean;
}

/**
 * Определяет статус «Выполнено».
 * @param {string} status
 * @returns {boolean}
 */
export function isEventDone(status) {
  const s = String(status || '').trim().toLowerCase();
  return s === 'completed' || s === 'выполнено' || s === 'done' || s === 'approved';
}

/**
 * Определяет статус «В работе / На проверке».
 * @param {string} status
 * @returns {boolean}
 */
export function isEventInProgress(status) {
  const s = String(status || '').trim().toLowerCase();
  return s === 'в работе' || s === 'на проверке' || s === 'in_progress' || s === 'on_review';
}

/**
 * Проверяет, просрочено ли мероприятие (дата < сегодня и статус не «Выполнено»).
 * @param {Object} ev
 * @returns {boolean}
 */
export function isEventOverdue(ev) {
  if (isEventDone(ev.status)) return false;
  const dateStr = String(ev.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const today = new Date();
  const todayIso = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, '0'),
    String(today.getDate()).padStart(2, '0')
  ].join('-');
  return dateStr < todayIso;
}

/**
 * Возвращает класс и подпись для бейджа статуса мероприятия.
 * @param {string} status
 * @param {boolean} [overdue=false]
 * @returns {{cls: string, label: string}}
 */
export function getStatusBadgeInfo(status, overdue = false) {
  const raw = String(status || 'Pending').trim();
  const low = raw.toLowerCase();

  if (low === 'completed' || low === 'выполнено' || low === 'done' || low === 'approved') {
    return { cls: 'badge-done', label: 'Выполнено' };
  }
  if (low === 'в работе') {
    return { cls: 'badge-progress', label: 'В работе' };
  }
  if (low === 'перенесено') {
    return { cls: 'badge-warning', label: 'Перенесено' };
  }
  if (low === 'отклонено' || low === 'rejected') {
    return { cls: 'badge-danger', label: 'Отклонено' };
  }
  if (overdue) {
    return { cls: 'badge-danger', label: 'Просрочено' };
  }
  if (low === 'pending' || low === 'в плане' || low === 'запланировано') {
    return { cls: 'badge-neutral', label: 'Запланировано' };
  }
  return { cls: 'badge-neutral', label: raw };
}

/**
 * Возвращает человекочитаемое название роли.
 * @param {string} role
 * @returns {string}
 */
export const CATEGORIES = [
  { key: 'school', label: 'Школьные мероприятия' },
  { key: 'class', label: 'Мероприятия с классом' },
  { key: 'project', label: 'Проектная работа' }
];

export const DIRECTIONS = CATEGORIES.map((c) => c.label);

export function normalizeCategory(cat) {
  const low = String(cat || '').trim().toLowerCase();
  if (low === 'school' || low === 'школьные мероприятия' || low === 'администрация') return 'school';
  if (low === 'class' || low === 'мероприятия с классом' || low === 'кафедры') return 'class';
  if (low === 'project' || low === 'проектная работа' || low === 'проектные работы') return 'project';
  return 'class';
}

export function getCategoryLabel(cat) {
  const key = normalizeCategory(cat);
  const found = CATEGORIES.find((c) => c.key === key);
  return found ? found.label : String(cat || '');
}

export function normalizeScope(scopeOrStage) {
  const low = String(scopeOrStage || '').trim().toLowerCase();
  if (low === 'junior' || low === 'младшая школа' || low === 'начальная') return 'junior';
  if (low === 'senior' || low === 'старшая школа' || low === 'средняя' || low === 'старшая') return 'senior';
  return 'all';
}

export function getScopeLabel(scope) {
  const key = normalizeScope(scope);
  if (key === 'junior') return 'Младшая школа';
  if (key === 'senior') return 'Старшая школа';
  return 'Вся школа';
}

/**
 * Проверяет, занята ли дата общешкольным мероприятием для указанного звена.
 * @param {Array<Object>} events
 * @param {string} targetDate YYYY-MM-DD
 * @param {string} targetScope 'junior' | 'senior' | 'all'
 * @returns {Object|null}
 */
export function findBlockingSchoolEvent(events, targetDate, targetScope) {
  if (!targetDate || !Array.isArray(events)) return null;
  for (const ev of events) {
    if (normalizeCategory(ev.category) !== 'school') continue;
    const start = ev.start_date || ev.date;
    const end = ev.end_date || ev.date || start;
    if (!start) continue;
    if (targetDate >= start && targetDate <= end) {
      const evScope = normalizeScope(ev.scope || 'all');
      if (evScope === 'all' || targetScope === 'all' || evScope === targetScope) {
        return ev;
      }
    }
  }
  return null;
}

/**
 * Генерирует список дат YYYY-MM-DD внутри периода [startDate..endDate] по выбранным дням недели (1=Пн..6=Сб).
 * @param {string} startDate
 * @param {string} endDate
 * @param {Array<number>} weekdays
 * @returns {Array<string>}
 */
export function generateDatesByWeekdays(startDate, endDate, weekdays) {
  if (!startDate || !endDate || !Array.isArray(weekdays) || weekdays.length === 0) return [];
  const start = new Date(startDate + 'T00:00:00');
  const end = new Date(endDate + 'T00:00:00');
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) return [];

  const result = [];
  const cursor = new Date(start.getTime());
  let guard = 0;
  while (cursor <= end && guard < 200) {
    guard += 1;
    const jsDay = cursor.getDay(); // 0=Вс, 1=Пн..6=Сб
    if (weekdays.includes(jsDay)) {
      result.push([
        cursor.getFullYear(),
        String(cursor.getMonth() + 1).padStart(2, '0'),
        String(cursor.getDate()).padStart(2, '0')
      ].join('-'));
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return result;
}

export function getRoleLabel(role) {
  const map = {
    admin: 'Админ',
    director: 'Директор',
    org_admin: 'Зам. директора по организационной работе',
    dept_head: 'Заведующий кафедрой',
    teacher: 'Учитель',
    monitor: 'Мониторинг',
    monitoring: 'Мониторинг',
    zavuch: 'Завуч',
    accountant: 'Бухгалтер'
  };
  return map[String(role || '').toLowerCase()] || String(role || 'Пользователь');
}

export function getRoleBadgeMeta(role) {
  const key = String(role || '').trim().toLowerCase();
  const map = {
    admin: { label: 'Админ', icon: 'shield-check', cls: 'role-badge-admin' },
    director: { label: 'Директор', icon: 'award', cls: 'role-badge-director' },
    org_admin: { label: 'Зам. директора по организационной работе', icon: 'briefcase', cls: 'role-badge-org' },
    dept_head: { label: 'Заведующий кафедрой', icon: 'users', cls: 'role-badge-org' },
    teacher: { label: 'Учитель', icon: 'graduation-cap', cls: 'role-badge-teacher' }
  };
  return map[key] || { label: getRoleLabel(key), icon: 'user', cls: 'role-badge-admin' };
}

export function getUserStatusLabel(status) {
  const low = String(status || '').trim().toLowerCase();
  if (low === 'active') return 'Активен';
  if (low === 'blocked') return 'Заблокирован';
  if (low === 'archived') return 'Архив';
  return String(status || '—');
}

/**
 * Разбивает ФИО по первому пробелу на { lastName, firstMiddle }.
 * @param {string} fullName
 * @returns {{lastName: string, firstMiddle: string}}
 */
export function splitFullName(fullName) {
  const clean = String(fullName || '').trim().replace(/\s+/g, ' ');
  if (!clean) return { lastName: 'Пользователь', firstMiddle: '' };
  const idx = clean.indexOf(' ');
  if (idx === -1) return { lastName: clean, firstMiddle: '' };
  return {
    lastName: clean.slice(0, idx),
    firstMiddle: clean.slice(idx + 1).trim()
  };
}

/**
 * Сжимает изображение через HTML5 <canvas> и конвертирует в JPEG (max 900px, quality 0.65).
 * Итоговый размер файла ~60-90 КБ вместо 5-8 МБ с камеры телефона.
 * @param {File} file
 * @param {number} [maxSide=900]
 * @param {number} [quality=0.65]
 * @returns {Promise<{base64: string, mimeType: string, sizeKb: number, dataUrl: string}>}
 */
export function compressImageToJpeg(file, maxSide = 900, quality = 0.65) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать файл изображения.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Формат изображения не поддерживается браузером.'));
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.split(',')[1] || '';
        const sizeKb = Math.round((base64.length * 3) / 4 / 1024);

        resolve({
          base64,
          mimeType: 'image/jpeg',
          sizeKb,
          dataUrl
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Параллельно сжимает массив изображений через Promise.all.
 * @param {Array<File>} files
 * @param {number} [maxSide=900]
 * @param {number} [quality=0.65]
 * @returns {Promise<Array<{base64: string, mimeType: string, sizeKb: number, dataUrl: string}>>}
 */
export function compressImagesParallel(files, maxSide = 900, quality = 0.65) {
  return Promise.all(files.map((file) => compressImageToJpeg(file, maxSide, quality)));
}

/**
 * Гарантирует присутствие базового нулевого класса 0 «А» в справочнике классов.
 * @param {Array<Object>} classes
 * @returns {Array<Object>}
 */
export function ensureDefaultClasses(classes) {
  const list = Array.isArray(classes) ? classes.slice() : [];
  const hasZeroA = list.some((c) => {
    const norm = String(c && c.name ? c.name : '').toLowerCase().replace(/[^0-9а-яa-z]/g, '');
    return norm === '0а' || norm === '0a';
  });
  if (!hasZeroA) {
    list.unshift({
      class_id: 'CLS-DEFAULT-0A',
      name: '0 «А»',
      stage: 'Младшая школа',
      is_default: true
    });
  }
  return list;
}

// === Кастомные выпадающие списки (Custom Dropdowns) ===

let activePortalMenu = null;
let activePortalSelect = null;
let activePortalTrigger = null;
let dropdownGlobalEventsBound = false;

function closeActiveCustomDropdown() {
  if (activePortalMenu && activePortalMenu.parentNode) {
    activePortalMenu.parentNode.removeChild(activePortalMenu);
  }
  if (activePortalTrigger) {
    activePortalTrigger.classList.remove('is-open');
    activePortalTrigger.setAttribute('aria-expanded', 'false');
  }
  activePortalMenu = null;
  activePortalSelect = null;
  activePortalTrigger = null;
}

function bindGlobalDropdownListeners() {
  if (dropdownGlobalEventsBound) return;
  dropdownGlobalEventsBound = true;

  document.addEventListener('click', (e) => {
    if (!activePortalMenu) return;
    if (activePortalMenu.contains(e.target)) return;
    if (activePortalTrigger && activePortalTrigger.contains(e.target)) return;
    closeActiveCustomDropdown();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activePortalMenu) {
      closeActiveCustomDropdown();
    }
  });

  window.addEventListener('resize', () => {
    if (activePortalMenu) closeActiveCustomDropdown();
  });

  document.addEventListener('scroll', (e) => {
    if (!activePortalMenu) return;
    if (e.target === activePortalMenu || activePortalMenu.contains(e.target)) return;
    closeActiveCustomDropdown();
  }, true);
}

function getSelectedOptionLabel(selectEl) {
  const opt = selectEl.selectedOptions && selectEl.selectedOptions[0]
    ? selectEl.selectedOptions[0]
    : selectEl.options[selectEl.selectedIndex];
  return opt ? opt.textContent.trim() : 'Выберите...';
}

export function syncCustomDropdown(selectEl) {
  if (!selectEl || !selectEl._customWrapper) return;
  const wrapper = selectEl._customWrapper;
  const trigger = wrapper.querySelector('.custom-dropdown-trigger');
  const labelEl = wrapper.querySelector('.custom-dropdown-label');

  wrapper.classList.toggle('hidden', selectEl.classList.contains('hidden'));
  if (trigger) {
    trigger.disabled = Boolean(selectEl.disabled);
    trigger.classList.toggle('is-disabled', Boolean(selectEl.disabled));
  }
  if (labelEl) {
    labelEl.textContent = getSelectedOptionLabel(selectEl);
  }
}

function openCustomDropdownMenu(selectEl, triggerBtn) {
  if (selectEl.disabled) return;
  if (activePortalSelect === selectEl) {
    closeActiveCustomDropdown();
    return;
  }

  closeActiveCustomDropdown();

  const menu = document.createElement('div');
  menu.className = 'custom-dropdown-menu';
  menu.setAttribute('role', 'listbox');

  const buildOptionBtn = (opt) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'custom-dropdown-item';
    const isSelected = opt.value === selectEl.value;
    if (opt.hidden) return null;
    if (isSelected) item.classList.add('is-selected');
    if (opt.disabled) item.disabled = true;

    const textSpan = document.createElement('span');
    textSpan.className = 'custom-dropdown-item-text';
    textSpan.textContent = opt.textContent.trim();
    item.appendChild(textSpan);

    if (isSelected) {
      const checkSpan = document.createElement('span');
      checkSpan.className = 'custom-dropdown-check';
      checkSpan.textContent = '✓';
      item.appendChild(checkSpan);
    }

    item.addEventListener('click', (e) => {
      e.stopPropagation();
      if (opt.disabled) return;
      const changed = selectEl.value !== opt.value;
      selectEl.value = opt.value;
      syncCustomDropdown(selectEl);
      closeActiveCustomDropdown();
      if (changed) {
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    return item;
  };

  Array.from(selectEl.children).forEach((child) => {
    if (child.tagName === 'OPTGROUP') {
      const groupLabel = document.createElement('div');
      groupLabel.className = 'custom-dropdown-group-label';
      groupLabel.textContent = child.label || '';
      menu.appendChild(groupLabel);
      Array.from(child.children).forEach((opt) => {
        if (opt.tagName === 'OPTION') {
          const btn = buildOptionBtn(opt);
          if (btn) menu.appendChild(btn);
        }
      });
    } else if (child.tagName === 'OPTION') {
      const btn = buildOptionBtn(child);
      if (btn) menu.appendChild(btn);
    }
  });

  document.body.appendChild(menu);

  const rect = triggerBtn.getBoundingClientRect();
  const menuWidth = Math.min(Math.max(rect.width, 190), window.innerWidth - 16);
  menu.style.width = `${menuWidth}px`;

  const menuRect = menu.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom - 8;
  const spaceAbove = rect.top - 8;
  const openUpward = spaceBelow < Math.min(menuRect.height, 240) && spaceAbove > spaceBelow;

  let left = rect.left;
  if (left + menuWidth > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuWidth - 8);
  }
  const top = openUpward
    ? Math.max(8, rect.top - Math.min(menuRect.height, 240) - 6)
    : Math.min(window.innerHeight - 16, rect.bottom + 6);

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  triggerBtn.classList.add('is-open');
  triggerBtn.setAttribute('aria-expanded', 'true');

  const selectedEl = menu.querySelector('.custom-dropdown-item.is-selected');
  if (selectedEl) {
    selectedEl.scrollIntoView({ block: 'nearest' });
  }

  activePortalMenu = menu;
  activePortalSelect = selectEl;
  activePortalTrigger = triggerBtn;
}

/**
 * Превращает все нативные <select> внутри root в кастомные SaaS-дропдауны,
 * сохраняя полную совместимость с FormData, .value и событием change.
 * @param {ParentNode} [root=document]
 */
export function initCustomDropdowns(root = document) {
  bindGlobalDropdownListeners();
  if (!root || typeof root.querySelectorAll !== 'function') return;

  const selects = root.querySelectorAll('select:not([data-native="true"])');
  selects.forEach((selectEl) => {
    if (selectEl._customWrapper && selectEl._customWrapper.isConnected) {
      syncCustomDropdown(selectEl);
      return;
    }

    selectEl.classList.add('custom-select-native');
    selectEl.setAttribute('tabindex', '-1');
    selectEl.setAttribute('aria-hidden', 'true');

    const wrapper = document.createElement('div');
    wrapper.className = 'custom-dropdown';
    if (selectEl.classList.contains('select-sm')) wrapper.classList.add('custom-dropdown-sm');
    if (selectEl.classList.contains('select-xs')) wrapper.classList.add('custom-dropdown-xs');
    if (selectEl.classList.contains('homeroom-select')) wrapper.classList.add('custom-dropdown-homeroom');
    if (selectEl.classList.contains('dept-head-select')) wrapper.classList.add('custom-dropdown-dept-head');
    if (selectEl.classList.contains('hidden')) wrapper.classList.add('hidden');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'custom-dropdown-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    }

    const labelSpan = document.createElement('span');
    labelSpan.className = 'custom-dropdown-label';
    labelSpan.textContent = getSelectedOptionLabel(selectEl);

    const arrowSpan = document.createElement('span');
    arrowSpan.className = 'custom-dropdown-arrow';
    arrowSpan.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';

    trigger.appendChild(labelSpan);
    trigger.appendChild(arrowSpan);
    wrapper.appendChild(trigger);

    if (selectEl.parentNode) {
      selectEl.parentNode.insertBefore(wrapper, selectEl.nextSibling);
    }

    selectEl._customWrapper = wrapper;

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCustomDropdownMenu(selectEl, trigger);
    });

    selectEl.addEventListener('change', () => syncCustomDropdown(selectEl));

    if (typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => syncCustomDropdown(selectEl));
      obs.observe(selectEl, { attributes: true, attributeFilter: ['class', 'disabled'], childList: true });
    }
  });
}

/**
 * Запускает короткий пружинный отклик (tactile-pop) на элементе.
 * @param {HTMLElement|null} el
 */
export function triggerTactilePop() {}

export function triggerHeadShake() {}

/**
 * Добавляет универсальную кнопку быстрого сброса («×») во все строки поиска (.input-icon-wrap).
 * @param {ParentNode} [root=document]
 */
export function initSearchClearButtons(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;

  root.querySelectorAll('.input-icon-wrap').forEach((wrap) => {
    const input = wrap.querySelector('input[type="text"], input[type="search"]');
    if (!input) return;
    if (input.id === 'loginInput' || input.id === 'pinInput' || input.classList.contains('custom-combobox-input')) {
      return;
    }

    wrap.classList.add('has-search-clear');
    let clearBtn = wrap.querySelector('.search-clear-btn');
    if (!clearBtn) {
      clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'search-clear-btn';
      clearBtn.setAttribute('aria-label', 'Очистить поиск');
      clearBtn.setAttribute('title', 'Очистить поиск');
      clearBtn.textContent = '×';
      wrap.appendChild(clearBtn);

      const syncVisibility = () => {
        clearBtn.classList.toggle('is-visible', Boolean(input.value));
      };

      input.addEventListener('input', syncVisibility);
      clearBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        input.value = '';
        syncVisibility();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
    }

    clearBtn.classList.toggle('is-visible', Boolean(input.value));
  });
}

// === Кастомный Datepicker (замена нативного input[type="date"]) ===

const DP_MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
];
const DP_WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

let dpHolidaysProvider = () => [];
let activeDpMenu = null;
let activeDpInput = null;
let activeDpTrigger = null;
let dpGlobalBound = false;

export function setCustomDatepickerHolidaysProvider(fn) {
  if (typeof fn === 'function') {
    dpHolidaysProvider = fn;
  }
}

function dpToIso(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}

function dpFormatDisplay(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return 'Выберите дату';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

function dpGetHolidayTitle(iso) {
  const list = dpHolidaysProvider() || [];
  const found = list.find((h) => String(h.date || '').trim() === iso);
  return found ? String(found.title || 'Выходной') : '';
}

function dpIsSunday(date) {
  return date.getDay() === 0;
}

function closeActiveDatepicker() {
  if (activeDpMenu && activeDpMenu.parentNode) {
    activeDpMenu.parentNode.removeChild(activeDpMenu);
  }
  if (activeDpTrigger) {
    activeDpTrigger.classList.remove('is-open');
  }
  activeDpMenu = null;
  activeDpInput = null;
  activeDpTrigger = null;
}

function bindGlobalDatepickerEvents() {
  if (dpGlobalBound) return;
  dpGlobalBound = true;

  document.addEventListener('click', (e) => {
    if (!activeDpMenu) return;
    if (activeDpMenu.contains(e.target)) return;
    if (activeDpTrigger && activeDpTrigger.contains(e.target)) return;
    closeActiveDatepicker();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeDpMenu) {
      closeActiveDatepicker();
    }
  });

  window.addEventListener('resize', () => {
    if (activeDpMenu) closeActiveDatepicker();
  });

  document.addEventListener('scroll', (e) => {
    if (!activeDpMenu) return;
    if (e.target === activeDpMenu || activeDpMenu.contains(e.target)) return;
    closeActiveDatepicker();
  }, { capture: true, passive: true });
}

export function syncCustomDatepicker(inputEl) {
  if (!inputEl || !inputEl._dpWrapper) return;
  const labelEl = inputEl._dpWrapper.querySelector('.custom-dp-label');
  const trigger = inputEl._dpWrapper.querySelector('.custom-dp-trigger');
  if (labelEl) {
    const val = String(inputEl.value || '').trim();
    labelEl.textContent = dpFormatDisplay(val);
    labelEl.classList.toggle('is-placeholder', !val);
  }
  if (trigger) {
    trigger.disabled = Boolean(inputEl.disabled);
  }
}

function openDatepickerMenu(inputEl, triggerBtn) {
  if (inputEl.disabled) return;
  if (activeDpInput === inputEl) {
    closeActiveDatepicker();
    return;
  }
  closeActiveDatepicker();

  const initialIso = /^\d{4}-\d{2}-\d{2}$/.test(inputEl.value) ? inputEl.value : dpToIso(new Date());
  const parts = initialIso.split('-').map(Number);
  let viewYear = parts[0];
  let viewMonth = parts[1] - 1;

  const menu = document.createElement('div');
  menu.className = 'custom-datepicker-menu';
  document.body.appendChild(menu);

  const selectDateValue = (iso, btnEl) => {
    const p = iso.split('-').map(Number);
    const dt = new Date(p[0], p[1] - 1, p[2]);
    const holTitle = dpGetHolidayTitle(iso);
    if (dpIsSunday(dt) || holTitle) {
      triggerHeadShake(btnEl || menu);
      showToast(
        holTitle ? `Выходной («${holTitle}»). Выбор даты заблокирован.` : 'Воскресенье — выходной день. Выбор даты заблокирован.',
        'warn'
      );
      return;
    }
    const changed = inputEl.value !== iso;
    inputEl.value = iso;
    syncCustomDatepicker(inputEl);
    closeActiveDatepicker();
    if (changed) {
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  const renderCalendarBody = () => {
    const first = new Date(viewYear, viewMonth, 1);
    const last = new Date(viewYear, viewMonth + 1, 0);
    const startDay = first.getDay() === 0 ? 6 : first.getDay() - 1;
    const todayIso = dpToIso(new Date());
    const selectedIso = String(inputEl.value || '').trim();

    let daysHtml = '';
    for (let b = 0; b < startDay; b++) {
      daysHtml += '<span class="dp-day-blank"></span>';
    }
    for (let d = 1; d <= last.getDate(); d++) {
      const dt = new Date(viewYear, viewMonth, d);
      const iso = dpToIso(dt);
      const isSun = dpIsSunday(dt);
      const hol = dpGetHolidayTitle(iso);
      const isDisabled = isSun || Boolean(hol);
      const isSelected = iso === selectedIso;
      const isToday = iso === todayIso;
      daysHtml += `
        <button type="button"
          class="dp-day-btn ${isSelected ? 'is-selected' : ''} ${isToday ? 'is-today' : ''} ${isDisabled ? 'is-disabled' : ''}"
          data-dp-iso="${iso}"
          ${hol ? `title="${escapeHtml(hol)}"` : (isSun ? 'title="Воскресенье — выходной"' : '')}>
          ${d}
        </button>
      `;
    }

    const tomorrowDate = new Date();
    tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    const tomorrowIso = dpToIso(tomorrowDate);

    menu.innerHTML = `
      <div class="dp-header">
        <button type="button" class="dp-nav-btn" data-dp-nav="-1" aria-label="Предыдущий месяц">‹</button>
        <span class="dp-month-title">${DP_MONTHS_NOM[viewMonth]} ${viewYear}</span>
        <button type="button" class="dp-nav-btn" data-dp-nav="1" aria-label="Следующий месяц">›</button>
      </div>
      <div class="dp-weekdays">
        ${DP_WEEKDAYS.map((w, idx) => `<span class="${idx === 6 ? 'is-sunday' : ''}">${w}</span>`).join('')}
      </div>
      <div class="dp-days-grid">${daysHtml}</div>
      <div class="dp-footer">
        <button type="button" class="dp-quick-btn" data-dp-quick="${todayIso}">Сегодня</button>
        <button type="button" class="dp-quick-btn" data-dp-quick="${tomorrowIso}">Завтра</button>
      </div>
    `;
  };

  renderCalendarBody();

  menu.addEventListener('click', (e) => {
    e.stopPropagation();
    const navBtn = e.target.closest('[data-dp-nav]');
    if (navBtn) {
      const delta = Number(navBtn.getAttribute('data-dp-nav'));
      viewMonth += delta;
      if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
      if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
      renderCalendarBody();
      return;
    }
    const dayBtn = e.target.closest('[data-dp-iso]');
    if (dayBtn) {
      selectDateValue(dayBtn.getAttribute('data-dp-iso'), dayBtn);
      return;
    }
    const quickBtn = e.target.closest('[data-dp-quick]');
    if (quickBtn) {
      selectDateValue(quickBtn.getAttribute('data-dp-quick'), quickBtn);
    }
  });

  const rect = triggerBtn.getBoundingClientRect();
  const menuW = 286;
  const menuH = 310;
  let left = rect.left;
  if (left + menuW > window.innerWidth - 8) {
    left = Math.max(8, window.innerWidth - menuW - 8);
  }
  const spaceBelow = window.innerHeight - rect.bottom - 8;
  const top = spaceBelow < menuH && rect.top > menuH
    ? Math.max(8, rect.top - menuH - 6)
    : Math.min(window.innerHeight - menuH - 8, rect.bottom + 6);

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  triggerBtn.classList.add('is-open');
  activeDpMenu = menu;
  activeDpInput = inputEl;
  activeDpTrigger = triggerBtn;
}

export function initCustomDatepickers(root = document) {
  bindGlobalDatepickerEvents();
  if (!root || typeof root.querySelectorAll !== 'function') return;

  root.querySelectorAll('input[type="date"]:not([data-native="true"])').forEach((inputEl) => {
    if (inputEl._dpWrapper && inputEl._dpWrapper.isConnected) {
      syncCustomDatepicker(inputEl);
      return;
    }

    inputEl.classList.add('custom-select-native');
    inputEl.setAttribute('tabindex', '-1');
    inputEl.setAttribute('aria-hidden', 'true');

    const wrapper = document.createElement('div');
    wrapper.className = 'custom-datepicker';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'custom-dp-trigger';

    const iconSpan = document.createElement('span');
    iconSpan.className = 'custom-dp-icon';
    iconSpan.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>';

    const labelSpan = document.createElement('span');
    labelSpan.className = 'custom-dp-label';

    trigger.appendChild(iconSpan);
    trigger.appendChild(labelSpan);
    wrapper.appendChild(trigger);

    if (inputEl.parentNode) {
      inputEl.parentNode.insertBefore(wrapper, inputEl.nextSibling);
    }

    inputEl._dpWrapper = wrapper;
    syncCustomDatepicker(inputEl);

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDatepickerMenu(inputEl, trigger);
    });

    inputEl.addEventListener('change', () => syncCustomDatepicker(inputEl));
  });
}

// === Умный поиск сотрудника / класса (Combobox с автодополнением) ===

export function syncSearchableCombobox(selectEl) {
  if (!selectEl || !selectEl._applyCbVisual) return;
  selectEl._applyCbVisual();
}

export function initSearchableCombobox(selectEl, config = {}) {
  if (!selectEl) return;
  const optsCfg = typeof config === 'string'
    ? { emptyLabel: config }
    : (config || {});
  selectEl._cbConfig = {
    emptyLabel: optsCfg.emptyLabel !== undefined ? optsCfg.emptyLabel : 'Без помощника',
    placeholder: optsCfg.placeholder || 'Начните вводить ФИО или кафедру...',
    allowEmpty: optsCfg.allowEmpty !== false,
    getExcludedValues: typeof optsCfg.getExcludedValues === 'function' ? optsCfg.getExcludedValues : null
  };

  selectEl.setAttribute('data-native', 'true');
  selectEl.classList.add('custom-select-native');
  selectEl.setAttribute('tabindex', '-1');

  const getOptionsData = () => {
    const cfg = selectEl._cbConfig || {};
    const excluded = typeof cfg.getExcludedValues === 'function'
      ? (cfg.getExcludedValues() || []).map((v) => String(v || '').trim()).filter(Boolean)
      : [];
    return Array.from(selectEl.options)
      .filter((opt) => !opt.value || !excluded.includes(String(opt.value).trim()))
      .map((opt) => ({
        value: opt.value,
        label: opt.textContent.trim(),
        badge: opt.getAttribute('data-badge') || ''
      }));
  };

  const applySelectedVisual = (wrapperEl) => {
    const inputEl = wrapperEl.querySelector('.custom-combobox-input');
    const clearBtn = wrapperEl.querySelector('.custom-combobox-clear');
    const badgeEl = wrapperEl.querySelector('.custom-combobox-badge');
    const selectedOpt = selectEl.selectedOptions && selectEl.selectedOptions[0];
    const val = String(selectEl.value || '').trim();

    if (inputEl) {
      inputEl.value = val && selectedOpt ? selectedOpt.textContent.trim() : '';
    }
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !val);
    }
    const badgeText = val && selectedOpt ? (selectedOpt.getAttribute('data-badge') || '') : '';
    if (badgeEl) {
      badgeEl.textContent = badgeText;
      badgeEl.classList.toggle('hidden', !badgeText);
    }
    wrapperEl.classList.toggle('is-selected-item', Boolean(val));
  };

  let wrapper = selectEl._comboboxWrapper;
  if (!wrapper || !wrapper.isConnected) {
    const initCfg = selectEl._cbConfig || {};
    wrapper = document.createElement('div');
    wrapper.className = 'custom-combobox';
    wrapper.innerHTML = `
      <div class="custom-combobox-field">
        <input type="text" class="input custom-combobox-input" placeholder="${escapeHtml(initCfg.placeholder || 'Начните вводить ФИО или кафедру...')}" autocomplete="off" />
        <span class="custom-combobox-badge hidden"></span>
        <button type="button" class="custom-combobox-clear hidden" aria-label="Сбросить выбор" title="Сбросить">×</button>
      </div>
      <div class="custom-combobox-menu hidden" role="listbox"></div>
    `;
    if (selectEl.parentNode) {
      selectEl.parentNode.insertBefore(wrapper, selectEl.nextSibling);
    }
    selectEl._comboboxWrapper = wrapper;

    const inputEl = wrapper.querySelector('.custom-combobox-input');
    const clearBtn = wrapper.querySelector('.custom-combobox-clear');
    const menuEl = wrapper.querySelector('.custom-combobox-menu');

    const highlightMatch = (text, query) => {
      if (!query) return escapeHtml(text);
      const lowText = text.toLowerCase();
      const idx = lowText.indexOf(query.toLowerCase());
      if (idx === -1) return escapeHtml(text);
      const before = text.slice(0, idx);
      const match = text.slice(idx, idx + query.length);
      const after = text.slice(idx + query.length);
      return `${escapeHtml(before)}<mark class="combobox-highlight">${escapeHtml(match)}</mark>${escapeHtml(after)}`;
    };

    const renderList = (query = '') => {
      const cfg = selectEl._cbConfig || {};
      const cbAllowEmpty = cfg.allowEmpty !== false;
      const cbEmptyLabel = cfg.emptyLabel !== undefined ? cfg.emptyLabel : 'Без помощника';
      const q = String(query || '').trim().toLowerCase();
      const opts = getOptionsData();
      const filtered = q
        ? opts.filter((o) => {
            if (!o.value) return false;
            return o.label.toLowerCase().includes(q) || o.badge.toLowerCase().includes(q);
          })
        : opts.filter((o) => cbAllowEmpty || Boolean(o.value));

      if (filtered.length === 0) {
        menuEl.innerHTML = '<div class="combobox-empty">Ничего не найдено</div>';
      } else {
        menuEl.innerHTML = filtered.map((o) => {
          const isSelected = o.value === selectEl.value && Boolean(o.value || cbAllowEmpty);
          const displayLabel = !o.value ? cbEmptyLabel : o.label;
          return `
            <button type="button" class="custom-dropdown-item ${isSelected ? 'is-selected' : ''}" data-cb-val="${escapeHtml(o.value)}">
              <span class="custom-dropdown-item-text">${highlightMatch(displayLabel, q)}</span>
              ${o.badge ? `<span class="combobox-opt-badge">${highlightMatch(o.badge, q)}</span>` : ''}
              ${isSelected ? '<span class="custom-dropdown-check">✓</span>' : ''}
            </button>
          `;
        }).join('');
      }
      menuEl.classList.remove('hidden');
    };

    inputEl.addEventListener('focus', () => renderList(''));
    inputEl.addEventListener('input', () => {
      wrapper.classList.remove('is-selected-item');
      wrapper.querySelector('.custom-combobox-badge')?.classList.add('hidden');
      clearBtn.classList.toggle('hidden', !inputEl.value);
      renderList(inputEl.value);
    });

    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectEl.value = '';
      applySelectedVisual(wrapper);
      menuEl.classList.add('hidden');
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    });

    menuEl.addEventListener('click', (e) => {
      const item = e.target.closest('[data-cb-val]');
      if (!item) return;
      const val = item.getAttribute('data-cb-val') || '';
      selectEl.value = val;
      applySelectedVisual(wrapper);
      menuEl.classList.add('hidden');
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    });

    document.addEventListener('click', (e) => {
      if (!wrapper.contains(e.target)) {
        menuEl.classList.add('hidden');
        applySelectedVisual(wrapper);
      }
    });
  }

  selectEl._applyCbVisual = () => applySelectedVisual(wrapper);
  applySelectedVisual(wrapper);
  wrapper.querySelector('.custom-combobox-menu')?.classList.add('hidden');
}
