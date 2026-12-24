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
  status: 'SENDING' | 'SENT' | 'CANCELLED' | 'FAILED';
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
