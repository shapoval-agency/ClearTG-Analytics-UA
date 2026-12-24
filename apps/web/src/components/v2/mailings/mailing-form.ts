/** Чиста логіка розсилок у кабінеті — без React, щоб перевіряти тестами. */

/** Як в API (mailing-content.ts). */
export const MAILING_MAX_TEXT = 3800;

export type AudienceKind = 'all' | 'link' | 'campaign' | 'gift';

export interface MailingOptions {
  bots: Array<{ id: string; botUsername: string }>;
  links: Array<{ id: string; name: string | null; slug: string; botConnectionId: string | null }>;
  campaigns: Array<{ id: string; name: string }>;
  gifts: Array<{ id: string; name: string; botConnectionId: string | null }>;
}

export interface MailingItem {
  id: string;
  name: string;
  content: string;
  status: 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED' | 'FAILED';
  scheduledAt?: string | null;
  buttonText?: string | null;
  buttonUrl?: string | null;
  media?: { fileName: string; mimeType: string; sizeBytes: number } | null;
  totalCount: number;
  sentCount: number;
  failedCount: number;
  blockedCount: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  botConnection: { botUsername: string };
}

export const AUDIENCE_LABELS: Record<AudienceKind, string> = {
  all: 'Усім, хто запускав бота',
  link: 'Прийшли за посиланням',
  campaign: 'Прийшли з кампанії',
  gift: 'Забрали подарунок',
};

/** Варіанти другого вибору для аудиторії — лише ті, що стосуються цього бота. */
export function audienceChoices(kind: AudienceKind, botId: string, o: MailingOptions): Array<{ id: string; label: string }> {
  if (kind === 'link') {
    return o.links.filter((l) => l.botConnectionId === botId).map((l) => ({ id: l.id, label: l.name || `/${l.slug}` }));
  }
  if (kind === 'campaign') return o.campaigns.map((c) => ({ id: c.id, label: c.name }));
  if (kind === 'gift') return o.gifts.map((g) => ({ id: g.id, label: g.name }));
  return [];
}

export function validateMailing(v: { botId: string; kind: AudienceKind; targetId: string; content: string }): string | null {
  if (!v.botId) return 'Оберіть бота';
  if (v.kind !== 'all' && !v.targetId) return 'Оберіть, кому надсилати';
  const text = v.content.trim();
  if (!text) return 'Напишіть текст розсилки';
  if (text.length > MAILING_MAX_TEXT) return `Текст задовгий — до ${MAILING_MAX_TEXT} символів`;
  return null;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return 'менше хвилини';
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `≈ ${minutes} хв`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `≈ ${hours} год ${rest} хв` : `≈ ${hours} год`;
}

export const MAILING_STATUS: Record<MailingItem['status'], { label: string; tone: 'ok' | 'warn' | 'error' | 'neutral' }> = {
  SCHEDULED: { label: 'Заплановано', tone: 'neutral' },
  SENDING: { label: 'Надсилається', tone: 'warn' },
  SENT: { label: 'Надіслано', tone: 'ok' },
  CANCELLED: { label: 'Зупинено', tone: 'neutral' },
  FAILED: { label: 'Зупинилась з помилкою', tone: 'error' },
};

/** Скільки вже оброблено — для смужки прогресу. */
export function mailingProgress(m: Pick<MailingItem, 'totalCount' | 'sentCount' | 'failedCount' | 'blockedCount'>): number {
  if (m.totalCount <= 0) return 0;
  return Math.min(1, (m.sentCount + m.failedCount + m.blockedCount) / m.totalCount);
}

/* ─── Багатші розсилки ─────────────────────────────────────────────── */

export const MAILING_BUTTON_TEXT_MAX = 64;
export const MAILING_MEDIA_MAX_BYTES = 20 * 1024 * 1024;
export const MAILING_CAPTION_MAX = 1024;

export type FormatKind = 'bold' | 'italic' | 'link';

/**
 * Обгортає виділене розміткою, яку бот перетворить на форматування:
 * **жирний**, __курсив__, [текст](посилання). Повертає новий текст і де
 * поставити курсор / виділення.
 */
export function applyFormat(text: string, start: number, end: number, kind: FormatKind, url = 'https://'):
  { text: string; selStart: number; selEnd: number } {
  const picked = text.slice(start, end);
  if (kind === 'link') {
    const label = picked || 'текст';
    const inserted = `[${label}](${url})`;
    const urlStart = start + label.length + 3;
    return { text: text.slice(0, start) + inserted + text.slice(end), selStart: urlStart, selEnd: urlStart + url.length };
  }
  const mark = kind === 'bold' ? '**' : '__';
  const inserted = `${mark}${picked}${mark}`;
  return { text: text.slice(0, start) + inserted + text.slice(end), selStart: start + mark.length, selEnd: start + mark.length + picked.length };
}

/** Текст, який побачить людина, — щоб попередити про ліміт підпису під картинкою. */
export function visibleText(content: string): string {
  return content.replace(/\[([^\]\n]{1,200})\]\(((?:https?:\/\/|tg:\/\/)[^\s)]{1,2000})\)/g, '$1').replace(/\*\*/g, '').replace(/__/g, '');
}

export function validateButton(text: string, url: string): string | null {
  const t = text.trim();
  const u = url.trim();
  if (!t && !u) return null;
  if (!t) return 'Напишіть текст кнопки';
  if (t.length > MAILING_BUTTON_TEXT_MAX) return `Текст кнопки — до ${MAILING_BUTTON_TEXT_MAX} символів`;
  if (!u) return 'Вкажіть посилання для кнопки';
  if (!/^(https?:\/\/[^\s]+\.[^\s]+|tg:\/\/[^\s]+)$/i.test(u)) return 'Посилання кнопки має починатися з https:// (наприклад, https://t.me/…)';
  return null;
}

/** Значення для <input type="datetime-local"> у місцевому часі браузера. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function validateSchedule(local: string, now: Date): string | null {
  if (!local) return 'Оберіть дату й час відправки';
  const at = new Date(local);
  if (Number.isNaN(at.getTime())) return 'Неправильна дата відправки';
  if (at.getTime() < now.getTime() + 60_000) return 'Оберіть час щонайменше на хвилину пізніше, ніж зараз';
  if (at.getTime() > now.getTime() + 30 * 86_400_000) return 'Запланувати можна не далі ніж на 30 днів';
  return null;
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} КБ`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`;
}
