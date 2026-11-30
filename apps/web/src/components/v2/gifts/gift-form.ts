/** Чиста логіка форми подарунка — без React, щоб перевіряти тестами. */

export interface GiftFormValues {
  channelId: string;
  name: string;
  description: string;
  contentUrl: string;
  contentText: string;
  buttonText: string;
  consentText: string;
}

export const DEFAULT_GIFT_BUTTON = 'Отримати подарунок';
export const DEFAULT_GIFT_CONSENT =
  'Отримуючи матеріал, ви погоджуєтесь отримувати повідомлення від цього бота. Відписатися можна будь-коли командою /stop.';

/** Повертає текст першої помилки або null, якщо все гаразд. `hasFile` — вибрано або вже завантажено файл. */
export function validateGiftForm(v: GiftFormValues, hasFile = false): string | null {
  if (!v.channelId) return 'Оберіть канал';
  if (v.name.trim().length < 2) return 'Напишіть назву подарунка';
  const url = v.contentUrl.trim();
  if (!url && !v.contentText.trim() && !hasFile) return 'Додайте посилання, текст або файл матеріалу';
  if (url && !/^https?:\/\/\S+\.\S+/i.test(url)) return 'Посилання має починатися з https://';
  if (!v.buttonText.trim()) return 'Напишіть напис на кнопці';
  if (v.consentText.trim().length < 10) return 'Текст перед видачею — щонайменше 10 символів';
  return null;
}

export function formatRate(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

/** Готовий текст поста: назва й опис подарунка. */
export function defaultPostText(gift: { name: string; description: string | null }): string {
  return [`🎁 ${gift.name}`, gift.description?.trim()].filter(Boolean).join('\n\n');
}

/* ─── S4-03: файл подарунка ────────────────────────────────────────────
 * Ці перевірки — лише щоб людина не чекала завантаження даремно.
 * Остаточно перевіряє API (lead-magnet-content.ts).
 */

export const MAX_GIFT_FILE_BYTES = 20 * 1024 * 1024;
const BLOCKED_EXTENSIONS = new Set(['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'vbs', 'js', 'jse', 'ps1', 'sh', 'jar', 'dll', 'lnk', 'reg', 'hta']);

export function validateGiftFile(file: { name: string; size: number }): string | null {
  if (file.size <= 0) return 'Файл порожній';
  if (file.size > MAX_GIFT_FILE_BYTES) return 'Файл завеликий — до 20 МБ. Великі відео краще дати посиланням.';
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  if (BLOCKED_EXTENSIONS.has(ext)) return 'Програми й скрипти не можна видавати як подарунок';
  return null;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.0', '')} МБ`;
}

/** base64 без переповнення стеку на великих частинах. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
