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
  return s === 'выполнено' || s === 'done' || s === 'approved';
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

  if (low === 'выполнено' || low === 'done' || low === 'approved') {
    return { cls: 'badge-done', label: 'Выполнено' };
  }
  if (low === 'в работе') {
    return { cls: 'badge-progress', label: 'В работе' };
  }
  if (low === 'на проверке' || low === 'перенесено') {
    return { cls: 'badge-warning', label: raw };
  }
  if (low === 'отклонено' || low === 'rejected') {
    return { cls: 'badge-danger', label: 'Отклонено' };
  }
  if (overdue) {
    return { cls: 'badge-danger', label: 'Просрочено' };
  }
  if (low === 'pending' || low === 'в плане') {
    return { cls: 'badge-neutral', label: 'В плане' };
  }
  return { cls: 'badge-neutral', label: raw };
}

/**
 * Возвращает человекочитаемое название роли.
 * @param {string} role
 * @returns {string}
 */
export const DIRECTIONS = [
  'Школьные мероприятия',
  'Мероприятия с классом',
  'Проектная работа'
];

export function getRoleLabel(role) {
  const map = {
    admin: 'Админ',
    director: 'Директор',
    org_admin: 'Замдиректора (орг.)',
    teacher: 'Учитель',
    monitor: 'Мониторинг',
    monitoring: 'Мониторинг',
    zavuch: 'Завуч',
    accountant: 'Бухгалтер'
  };
  return map[String(role || '').toLowerCase()] || String(role || 'Пользователь');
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
