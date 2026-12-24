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

/* ─── S4-02: через якого бота видавати ─────────────────────────────── */

export interface GiftBot {
  id: string;
  botUsername: string;
  isActive: boolean;
}

/** '' у формі — спільний бот ClearTG. */
export const SHARED_GIFT_BOT = '';

/**
 * Варіанти вибору: спершу боти клієнта (основний спосіб), спільний — останнім.
 * Відключений бот показуємо лише тоді, коли подарунок досі на ньому.
 */
export function giftBotOptions(bots: GiftBot[], currentId: string | null = null) {
  const options = bots
    .filter((b) => b.isActive || b.id === currentId)
    .map((b) => ({ value: b.id, label: `@${b.botUsername}${b.isActive ? ' — ваш бот' : ' — відключено'}` }));
  options.push({ value: SHARED_GIFT_BOT, label: 'Спільний бот ClearTG' });
  return options;
}

/** Новий подарунок — бот клієнта, якщо підключений. Редагування — той, що вже стоїть. */
export function initialGiftBotId(bots: GiftBot[], current: string | null | undefined, isEdit: boolean): string {
  if (isEdit) return current ?? SHARED_GIFT_BOT;
  return bots.find((b) => b.isActive)?.id ?? SHARED_GIFT_BOT;
}

/** Пояснення під вибором бота. */
export function giftBotHint(botId: string, bots: GiftBot[]): { tone: 'info' | 'warn'; text: string } {
  const bot = bots.find((b) => b.id === botId);
  if (bot && !bot.isActive) {
    return { tone: 'warn', text: `Бот @${bot.botUsername} відключений — кнопка не працює. Оберіть іншого бота або підключіть цього знову в «Канали».` };
  }
  if (bot) {
    return { tone: 'info', text: `Підписник отримає подарунок у вашому боті @${bot.botUsername} і залишиться в ньому. Права адміна каналу цьому боту не потрібні.` };
  }
  if (bots.some((b) => b.isActive)) {
    return { tone: 'warn', text: 'Подарунок видаватиме бот ClearTG, а не ваш — підписник залишиться в чужому боті.' };
  }
  return { tone: 'info', text: 'Подарунок видає бот ClearTG. Щоб підписник залишався у вашому боті, підключіть свій бот у «Канали» → «Ваш бот».' };
}

/* ─── S4-05: серія після подарунка ─────────────────────────────────── */

export type DelayUnit = 'minutes' | 'hours' | 'days';
const UNIT_MINUTES: Record<DelayUnit, number> = { minutes: 1, hours: 60, days: 60 * 24 };
export const DELAY_UNIT_LABELS: Record<DelayUnit, string> = { minutes: 'хв', hours: 'год', days: 'дн' };
export const SERIES_MAX_STEPS = 10;
export const SERIES_MAX_TEXT = 3800;

export function delayToMinutes(value: number, unit: DelayUnit): number {
  return Math.round(value * UNIT_MINUTES[unit]);
}

/** Найкрупніша одиниця, у якій затримка ціла: 2880 хв → 2 дн. */
export function minutesToDelay(minutes: number): { value: number; unit: DelayUnit } {
  if (minutes > 0 && minutes % UNIT_MINUTES.days === 0) return { value: minutes / UNIT_MINUTES.days, unit: 'days' };
  if (minutes > 0 && minutes % UNIT_MINUTES.hours === 0) return { value: minutes / UNIT_MINUTES.hours, unit: 'hours' };
  return { value: minutes, unit: 'minutes' };
}

export function formatSeriesDelay(minutes: number): string {
  const { value, unit } = minutesToDelay(minutes);
  return `через ${value} ${DELAY_UNIT_LABELS[unit]}`;
}

export function validateSeriesStep(value: number, unit: DelayUnit, content: string): string | null {
  const minutes = delayToMinutes(value, unit);
  if (!Number.isFinite(value) || minutes < 1) return 'Затримка — щонайменше 1 хвилина';
  if (minutes > 60 * 24 * 60) return 'Затримка — не більше 60 днів';
  const text = content.trim();
  if (!text) return 'Напишіть текст повідомлення';
  if (text.length > SERIES_MAX_TEXT) return `Текст задовгий — до ${SERIES_MAX_TEXT} символів`;
  return null;
}
