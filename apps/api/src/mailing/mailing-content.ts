/**
 * Чиста логіка розсилок (S4-07…S4-10): аудиторія, текст, швидкість і помилки
 * Telegram. Без мережі й БД — щоб перевіряти тестами.
 */

/** Telegram приймає до 4096 символів; лишаємо місце під рядок відписки. */
export const MAILING_MAX_TEXT = 3800;

/**
 * S4-09: власний ліміт швидкості. Telegram дозволяє боту ~30 повідомлень на
 * секунду різним людям; ідемо вдвічі повільніше, щоб не впиратися в ліміт.
 */
export const MAILING_SEND_INTERVAL_MS = 70;

/** Як часто процес перевіряє, чи розсилку не скасували. */
export const MAILING_CANCEL_CHECK_EVERY = 20;

/** S4-10: рядок відписки — клієнт додає його за бажанням; /stop працює завжди. */
export const MAILING_FOOTER = 'Відписатися від розсилок: /stop';

export type MailingAudience =
  | { kind: 'all' }
  | { kind: 'link'; id: string }
  | { kind: 'campaign'; id: string }
  | { kind: 'gift'; id: string };

/** Розбирає аудиторію з форми; null — неправильна. */
export function parseAudience(input: unknown): MailingAudience | null {
  if (!input || typeof input !== 'object') return null;
  const { kind, id } = input as { kind?: unknown; id?: unknown };
  if (kind === 'all') return { kind };
  if (kind === 'link' || kind === 'campaign' || kind === 'gift') {
    return typeof id === 'string' && /^[a-z0-9]{8,40}$/i.test(id) ? { kind, id } : null;
  }
  return null;
}

export function buildMailingText(content: string, withUnsubscribe = false): string {
  const text = content.trim();
  return withUnsubscribe ? `${text}\n\n${MAILING_FOOTER}` : text;
}

export function validateMailingText(content: string): string | null {
  const text = content.trim();
  if (!text) return 'Напишіть текст розсилки';
  if (text.length > MAILING_MAX_TEXT) return `Текст задовгий — до ${MAILING_MAX_TEXT} символів`;
  return null;
}

/** Що робити з помилкою Telegram для одного отримувача. */
export type SendOutcome =
  | { kind: 'blocked'; error: string }
  | { kind: 'retry'; afterSec: number }
  | { kind: 'failed'; error: string };

export function classifySendError(err: unknown): SendOutcome {
  const e = err as { error_code?: number; description?: string; parameters?: { retry_after?: number }; message?: string };
  const description = e?.description ?? e?.message ?? String(err);
  if (e?.error_code === 429) {
    return { kind: 'retry', afterSec: Math.max(1, Math.min(300, e.parameters?.retry_after ?? 5)) };
  }
  const d = description.toLowerCase();
  if (e?.error_code === 403 || d.includes('bot was blocked') || d.includes('user is deactivated')) {
    return { kind: 'blocked', error: description.slice(0, 300) };
  }
  return { kind: 'failed', error: description.slice(0, 300) };
}

/** Скільки часу займе розсилка — щоб клієнт знав заздалегідь. */
export function estimateMailingSeconds(recipients: number): number {
  return Math.ceil((recipients * MAILING_SEND_INTERVAL_MS) / 1000);
}

/* ─── Багатші розсилки: розмітка, кнопка, картинка/файл, розклад ─────── */

/** Підпис під картинкою чи файлом у Telegram — до 1024 символів; довший текст іде окремим повідомленням. */
export const MAILING_CAPTION_MAX = 1024;
export const MAILING_BUTTON_TEXT_MAX = 64;
export const MAILING_MEDIA_MAX_BYTES = 20 * 1024 * 1024;
/** Картинку Telegram показує як фото лише до 10 МБ; більшу шлемо файлом. */
export const MAILING_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const MAILING_MEDIA_CHUNK_BYTES = 512 * 1024;
export const MAILING_SCHEDULE_MAX_DAYS = 30;

const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeHtml(s).replace(/"/g, '&quot;');

/**
 * Проста розмітка клієнта → HTML Telegram: **жирний**, __курсив__,
 * [текст](https://…). Усе інше екранується, тож теги з тексту не спрацюють.
 */
export function renderMailingHtml(content: string): string {
  let html = escapeHtml(content);
  html = html.replace(/\[([^\]\n]{1,200})\]\(((?:https?:\/\/|tg:\/\/)[^\s)]{1,2000})\)/g,
    (_m, text: string, url: string) => `<a href="${escapeAttr(url.replace(/&amp;/g, '&'))}">${text}</a>`);
  html = html.replace(/\*\*([^*\n](?:[^*\n]|\*(?!\*))*?)\*\*/g, '<b>$1</b>');
  html = html.replace(/__([^_\n](?:[^_\n]|_(?!_))*?)__/g, '<i>$1</i>');
  return html;
}

/** Текст, який побачить людина (без розмітки) — щоб рахувати ліміт підпису. */
export function visibleMailingText(content: string): string {
  return content
    .replace(/\[([^\]\n]{1,200})\]\(((?:https?:\/\/|tg:\/\/)[^\s)]{1,2000})\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/__/g, '');
}

export function validateMailingButton(text?: string | null, url?: string | null): string | null {
  const t = (text ?? '').trim();
  const u = (url ?? '').trim();
  if (!t && !u) return null;
  if (!t) return 'Напишіть текст кнопки';
  if (t.length > MAILING_BUTTON_TEXT_MAX) return `Текст кнопки — до ${MAILING_BUTTON_TEXT_MAX} символів`;
  if (!u) return 'Вкажіть посилання для кнопки';
  if (!/^(https?:\/\/[^\s]+\.[^\s]+|tg:\/\/[^\s]+)$/i.test(u) || u.length > 2000) {
    return 'Посилання кнопки має починатися з https:// (наприклад, https://t.me/…)';
  }
  return null;
}

export type MailingMediaKind = 'photo' | 'document';

export function mailingMediaKind(mimeType: string, sizeBytes: number): MailingMediaKind {
  return PHOTO_TYPES.has(mimeType.toLowerCase()) && sizeBytes <= MAILING_PHOTO_MAX_BYTES ? 'photo' : 'document';
}

export function validateMailingMediaMeta(meta: { fileName: string; sizeBytes: number }): string | null {
  if (!meta.fileName.trim()) return 'У файла немає назви';
  if (!Number.isInteger(meta.sizeBytes) || meta.sizeBytes <= 0) return 'Файл порожній';
  if (meta.sizeBytes > MAILING_MEDIA_MAX_BYTES) return 'Файл завеликий — до 20 МБ';
  return null;
}

export function mailingMediaChunkCount(sizeBytes: number): number {
  return Math.ceil(sizeBytes / MAILING_MEDIA_CHUNK_BYTES);
}

/** Розклад: не раніше ніж за хвилину і не пізніше ніж за 30 днів. null — дата правильна. */
export function validateMailingSchedule(at: Date, now: Date): string | null {
  if (Number.isNaN(at.getTime())) return 'Неправильна дата відправки';
  if (at.getTime() < now.getTime() + 60_000) return 'Оберіть час щонайменше на хвилину пізніше, ніж зараз';
  if (at.getTime() > now.getTime() + MAILING_SCHEDULE_MAX_DAYS * 86_400_000) {
    return `Запланувати можна не далі ніж на ${MAILING_SCHEDULE_MAX_DAYS} днів`;
  }
  return null;
}

export interface MailingMessage {
  text: string;
  parseMode?: 'HTML';
  button?: { text: string; url: string };
  /** Чи влазить текст у підпис до картинки/файлу. */
  fitsCaption: boolean;
}

/** Що саме надіслати однієї розсилки — однаково для всіх отримувачів і для тесту собі. */
export function buildMailingMessage(m: {
  content: string;
  withUnsubscribe: boolean;
  formatted: boolean;
  buttonText?: string | null;
  buttonUrl?: string | null;
}): MailingMessage {
  const content = m.content.trim();
  const footer = m.withUnsubscribe ? `\n\n${MAILING_FOOTER}` : '';
  const text = m.formatted ? `${renderMailingHtml(content)}${escapeHtml(footer)}` : buildMailingText(content, m.withUnsubscribe);
  const visible = (m.formatted ? visibleMailingText(content) : content) + footer;
  return {
    text,
    ...(m.formatted ? { parseMode: 'HTML' as const } : {}),
    ...(m.buttonText && m.buttonUrl ? { button: { text: m.buttonText, url: m.buttonUrl } } : {}),
    fitsCaption: visible.length <= MAILING_CAPTION_MAX,
  };
}

/** Назва розсилки за замовчуванням — перший рядок тексту без позначок розмітки. */
export function mailingName(content: string): string {
  const first = visibleMailingText(content.trim()).split('\n')[0].trim();
  return first.slice(0, 60) || 'Розсилка';
}
