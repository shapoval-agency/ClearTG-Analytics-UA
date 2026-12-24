/**
 * Чисті функції подарунків (S4-01, S4-03, S4-04): тексти бота, дані кнопок
 * і зведення «хто забрав» по джерелах. Без мережі й БД — щоб перевіряти тестами.
 */

/** Префікс callback-кнопки «Отримати» в боті. */
export const CLAIM_CALLBACK_PREFIX = 'lm_claim:';
/** Telegram обмежує callback_data 64 байтами — slug у нас 10 символів. */
export function claimCallbackData(slug: string): string {
  return `${CLAIM_CALLBACK_PREFIX}${slug}`;
}

export function parseClaimCallback(data: string | undefined): string | null {
  if (!data?.startsWith(CLAIM_CALLBACK_PREFIX)) return null;
  const slug = data.slice(CLAIM_CALLBACK_PREFIX.length);
  return /^[a-zA-Z0-9_-]{4,40}$/.test(slug) ? slug : null;
}

export function giftStartPayload(slug: string): string {
  return `lm_${slug}`;
}

export function giftBotLink(botUsername: string, slug: string): string {
  return `https://t.me/${botUsername}?start=${giftStartPayload(slug)}`;
}

/* ─── S4-02: через якого бота видається подарунок ──────────────────── */

/** Ключ бота для file_id: у кожного бота Telegram свої file_id. */
export const SHARED_BOT_KEY = 'shared';

export function giftBotKey(botConnectionId: string | null | undefined): string {
  return botConnectionId || SHARED_BOT_KEY;
}

/** file_id годиться лише тому боту, що його отримав. Старі записи (без бота) — від спільного. */
export function reusableFileId(
  file: { telegramFileId: string | null; telegramFileBot: string | null },
  botKey: string,
): string | null {
  if (!file.telegramFileId) return null;
  return (file.telegramFileBot ?? SHARED_BOT_KEY) === botKey ? file.telegramFileId : null;
}

/** Новий подарунок за замовчуванням видає бот клієнта — останній підключений з активних. */
export function defaultGiftBotId(
  connections: Array<{ id: string; isActive: boolean; connectedAt: Date }>,
): string | null {
  const active = connections.filter((c) => c.isActive);
  active.sort((a, b) => b.connectedAt.getTime() - a.connectedAt.getTime());
  return active[0]?.id ?? null;
}

/**
 * Спільний бот для підписника, який прийшов по подарунок: без адмінських
 * текстів, команд і посилань на кабінет.
 */
export const GIFT_RECIPIENT_TEXT =
  '🎁 Це бот для видачі матеріалів.\n\n' +
  'Щоб отримати подарунок, натисніть кнопку під дописом у каналі.\n\n' +
  'Відписатися від повідомлень бота: /stop';

export interface GiftContent {
  name: string;
  description?: string | null;
  contentUrl?: string | null;
  contentText?: string | null;
  consentText: string;
  /** До тексту додається файл (S4-03) — він іде окремим повідомленням. */
  hasFile?: boolean;
}

/** Перше повідомлення бота: що за подарунок і що буде після натискання. */
export function giftIntroText(gift: GiftContent): string {
  return [
    `🎁 ${gift.name}`,
    gift.description?.trim(),
    gift.consentText.trim(),
    'Натисніть «Отримати» — якщо ви підписані на канал, матеріал прийде одразу.',
    'Відписатися від повідомлень бота: /stop',
  ].filter(Boolean).join('\n\n');
}

/** Сам матеріал: текст і/або посилання; файл, якщо є, бот надсилає наступним повідомленням (S4-03). */
export function giftDeliveryText(gift: GiftContent, alreadyClaimed = false): string {
  const parts = [
    alreadyClaimed ? 'Ви вже отримали цей матеріал — ось він ще раз:' : 'Дякуємо! Ось ваш матеріал:',
    gift.contentText?.trim(),
    gift.contentUrl?.trim(),
  ].filter(Boolean);
  if (gift.hasFile) parts.push('Файл — у наступному повідомленні 👇');
  if (parts.length === 1) parts.push('Матеріал ще не додано — напишіть адміністратору каналу.');
  return parts.join('\n\n');
}

export const NOT_SUBSCRIBED_TEXT =
  'Спершу підпишіться на канал, потім натисніть «Отримати» ще раз. Ми нікого не додаємо в канал автоматично.';

/** Підпис джерела для звіту — як у «Звітах»: посилання → кампанія → тип атрибуції. */
export function claimSourceLabel(input: {
  hasProfile: boolean;
  trackingLinkName?: string | null;
  campaignName?: string | null;
  attributionType?: string | null;
}): string {
  if (!input.hasProfile) return 'Підписались до підключення бота';
  if (input.trackingLinkName) return input.trackingLinkName;
  if (input.campaignName) return input.campaignName;
  if (input.attributionType === 'ORGANIC') return 'Органіка';
  return 'Джерело не визначене';
}

export interface SourceRow {
  source: string;
  subscribers: number;
  claims: number;
  /** Частка тих, хто забрав, від підписників джерела; null — підписників у періоді немає. */
  claimRate: number | null;
}

/**
 * S4-04: забираємість по джерелах. `subscribers` — підписки з моменту
 * створення подарунка; `claims` — отримання (зокрема від старих підписників).
 */
export function aggregateClaimsBySource(
  subscriberSources: string[],
  claimSources: string[],
): SourceRow[] {
  const rows = new Map<string, SourceRow>();
  const row = (source: string) => {
    let r = rows.get(source);
    if (!r) {
      r = { source, subscribers: 0, claims: 0, claimRate: null };
      rows.set(source, r);
    }
    return r;
  };
  for (const s of subscriberSources) row(s).subscribers += 1;
  for (const s of claimSources) row(s).claims += 1;
  for (const r of rows.values()) {
    r.claimRate = r.subscribers > 0 ? Math.min(1, r.claims / r.subscribers) : null;
  }
  return [...rows.values()].sort((a, b) => b.claims - a.claims || b.subscribers - a.subscribers);
}

/* ─── S4-03: файл подарунка ─────────────────────────────────────────── */

/** Бот може надіслати до 50 МБ; 20 МБ — щоб завантаження з кабінету не тягнулося хвилинами. */
export const MAX_GIFT_FILE_BYTES = 20 * 1024 * 1024;
/** Частина завантаження: у base64 це ~700 КБ — менше за ліміт тіла запиту Fastify і server action (1 МБ). */
export const GIFT_FILE_CHUNK_BYTES = 512 * 1024;

/** Те, що запускається на компʼютері підписника, — не роздаємо від імені бота. */
const BLOCKED_EXTENSIONS = new Set(['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'vbs', 'js', 'jse', 'ps1', 'sh', 'jar', 'dll', 'lnk', 'reg', 'hta']);

export interface GiftFileMeta {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

/** Імʼя файла без шляху й керівних символів, до 120 символів, розширення зберігаємо. */
export function sanitizeGiftFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean || clean === '.' || clean === '..') return 'file';
  if (clean.length <= 120) return clean;
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
  return clean.slice(0, 120 - ext.length) + ext;
}

/** Текст помилки для людини або null. */
export function validateGiftFileMeta(meta: GiftFileMeta): string | null {
  if (!Number.isInteger(meta.sizeBytes) || meta.sizeBytes <= 0) return 'Файл порожній';
  if (meta.sizeBytes > MAX_GIFT_FILE_BYTES) return 'Файл завеликий — до 20 МБ. Великі відео краще дати посиланням.';
  const name = sanitizeGiftFileName(meta.fileName);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (BLOCKED_EXTENSIONS.has(ext)) return 'Програми й скрипти не можна видавати як подарунок';
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(meta.mimeType)) return 'Невідомий тип файла';
  return null;
}

export function giftFileChunkCount(sizeBytes: number): number {
  return Math.ceil(sizeBytes / GIFT_FILE_CHUNK_BYTES);
}
