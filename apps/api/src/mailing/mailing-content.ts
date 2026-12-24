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
