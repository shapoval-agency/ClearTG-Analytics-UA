/**
 * Чиста логіка серій після подарунка (S4-05/S4-06): які кроки кому вже час
 * надсилати і коли серію зупинити. Без мережі й БД — щоб перевіряти тестами.
 */

export const SERIES_MAX_STEPS = 10;
export const SERIES_MIN_DELAY_MINUTES = 1;
export const SERIES_MAX_DELAY_MINUTES = 60 * 24 * 60; // 60 днів
export const SERIES_MAX_TEXT = 3800;
/** Пауза між повідомленнями одного проходу — як у розсилках. */
export const SERIES_SEND_INTERVAL_MS = 70;
/** Скільки людей обробляємо за один прохід планувальника (раз на хвилину). */
export const SERIES_BATCH = 500;

export function validateSeriesStep(input: { delayMinutes: number; content: string }): string | null {
  if (!Number.isInteger(input.delayMinutes) || input.delayMinutes < SERIES_MIN_DELAY_MINUTES) {
    return 'Затримка — щонайменше 1 хвилина';
  }
  if (input.delayMinutes > SERIES_MAX_DELAY_MINUTES) return 'Затримка — не більше 60 днів';
  const text = input.content.trim();
  if (!text) return 'Напишіть текст повідомлення';
  if (text.length > SERIES_MAX_TEXT) return `Текст задовгий — до ${SERIES_MAX_TEXT} символів`;
  return null;
}

export interface StepTiming {
  id: string;
  delayMinutes: number;
  updatedAt: Date;
}

/**
 * Запас на те, що крок зберегли за хвилину до того, як настав його час:
 * планувальник ходить раз на хвилину.
 */
const EDIT_GRACE_MS = 2 * 60 * 1000;

/**
 * Стан кроків для однієї людини.
 * - due — час настав, ще не надсилали: надсилаємо по черзі затримки.
 * - Крок, доданий або змінений уже після свого часу для цієї людини, вона
 *   не отримає: інакше нова версія серії вивалила б на неї пачку «минулих»
 *   повідомлень (рішення S4-06: люди посередині отримують нову версію
 *   лише решти кроків).
 * - finished — більше нічого не прийде.
 */
export function seriesPlan<T extends StepTiming>(
  startedAt: Date,
  steps: T[],
  deliveredStepIds: Set<string>,
  now: Date,
): { due: T[]; finished: boolean } {
  const due: T[] = [];
  let future = 0;
  for (const step of steps) {
    if (deliveredStepIds.has(step.id)) continue;
    const dueAt = startedAt.getTime() + step.delayMinutes * 60_000;
    if (dueAt > now.getTime()) {
      future += 1;
      continue;
    }
    if (dueAt < step.updatedAt.getTime() - EDIT_GRACE_MS) continue;
    due.push(step);
  }
  due.sort((a, b) => a.delayMinutes - b.delayMinutes);
  return { due, finished: due.length === 0 && future === 0 };
}

/** Коли настане наступний ще не надісланий крок; null — більше нічого. */
export function nextStepAt(startedAt: Date, steps: StepTiming[], deliveredStepIds: Set<string>, now: Date): Date | null {
  let next: number | null = null;
  for (const step of steps) {
    if (deliveredStepIds.has(step.id)) continue;
    const dueAt = startedAt.getTime() + step.delayMinutes * 60_000;
    if (dueAt > now.getTime() && (next === null || dueAt < next)) next = dueAt;
  }
  return next === null ? null : new Date(next);
}

/** Причина зупинки серії перед відправкою; null — можна надсилати. */
export function seriesStopReason(input: {
  botStart: { status: string; optedOutAt: Date | null } | null;
  /** Статус у каналі від Telegram; null — не вдалося дізнатися (тоді просто чекаємо). */
  memberStatus: string | null;
}): string | null {
  if (!input.botStart || input.botStart.status === 'BLOCKED') return 'blocked_bot';
  if (input.botStart.optedOutAt) return 'opted_out';
  if (input.memberStatus === 'left' || input.memberStatus === 'kicked') return 'left_channel';
  return null;
}

export const SERIES_STOP_LABELS: Record<string, string> = {
  blocked_bot: 'заблокував бота',
  opted_out: 'відписався від повідомлень (/stop)',
  left_channel: 'відписався від каналу',
};

/** Підпис затримки для людини: «через 3 год», «через 2 дн». */
export function formatDelay(minutes: number): string {
  if (minutes % (60 * 24) === 0) return `через ${minutes / (60 * 24)} дн`;
  if (minutes % 60 === 0) return `через ${minutes / 60} год`;
  return `через ${minutes} хв`;
}
