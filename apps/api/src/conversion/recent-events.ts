/**
 * «Останні події» в розділі «Реклама»: що саме пішло в рекламні кабінети, під
 * якою назвою і з яким event_id — щоб маркетолог знайшов подію в Events
 * Manager без доступу до нашої бази. Чисті функції, без Prisma.
 */

export interface DeliveryLogInput {
  platform: string;
  status: string;
  requestPayload: unknown;
  responseStatus: number | null;
  responseBody: unknown;
  errorMessage: string | null;
  deliveredAt: Date;
}

export interface RecentDelivery {
  platform: string;
  status: string;
  at: string;
  /** Назва події в рекламній системі (Meta: Lead, TelegramReached…). */
  externalName: string | null;
  /** Meta: подія пішла в «Тестові події». */
  testEventCode: string | null;
  /** Meta: скільки подій прийнято (events_received). */
  accepted: number | null;
  /** Meta: fbtrace_id — для звернення в підтримку Meta. */
  traceId: string | null;
  error: string | null;
  dryRun: boolean;
}

export interface RecentEvent {
  eventName: string;
  eventId: string;
  status: string;
  at: string;
  deliveries: RecentDelivery[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const firstOf = (v: unknown): Obj | null => (Array.isArray(v) && isObj(v[0]) ? v[0] : null);

/** Сухий прогін загортає запит у { endpoint, body }. */
function unwrap(payload: unknown): { body: Obj | null; dryRun: boolean } {
  if (isObj(payload) && typeof payload.endpoint === 'string' && isObj(payload.body)) {
    return { body: payload.body, dryRun: true };
  }
  return { body: isObj(payload) ? payload : null, dryRun: false };
}

/** Коротка людська помилка: з JSON Meta / Google дістаємо message. */
export function shortError(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const error = isObj(parsed) && isObj(parsed.error) ? parsed.error : null;
    const message = error ? str(error.error_user_msg) ?? str(error.message) : null;
    if (message) return message.slice(0, 300);
  } catch {
    // не JSON — показуємо як є
  }
  return raw.slice(0, 300);
}

export function summarizeDelivery(log: DeliveryLogInput): RecentDelivery {
  const { body, dryRun } = unwrap(log.requestPayload);
  const response = isObj(log.responseBody) ? log.responseBody : null;
  let externalName: string | null = null;
  let testEventCode: string | null = null;
  let accepted: number | null = null;
  let traceId: string | null = null;

  if (log.platform === 'META' && body) {
    externalName = str(firstOf(body.data)?.event_name);
    testEventCode = str(body.test_event_code);
    if (!dryRun && response) {
      accepted = typeof response.events_received === 'number' ? response.events_received : null;
      traceId = str(response.fbtrace_id);
    }
  } else if (log.platform === 'GA4' && body) {
    externalName = str(firstOf(body.events)?.name);
  }

  return {
    platform: log.platform,
    status: log.status,
    at: log.deliveredAt.toISOString(),
    externalName,
    testEventCode,
    accepted,
    traceId,
    error: log.status === 'FAILED' ? shortError(log.errorMessage) : null,
    dryRun: dryRun || (isObj(response) && response.dry_run === true),
  };
}

/**
 * Одна подія — остання спроба по кожній платформі (повтори після помилки
 * не дублюються в списку). Логи мають бути відсортовані від нових до старих.
 */
export function toRecentEvent(event: {
  eventName: string;
  eventId: string;
  status: string;
  createdAt: Date;
  deliveryLogs: DeliveryLogInput[];
}): RecentEvent {
  const seen = new Set<string>();
  const deliveries: RecentDelivery[] = [];
  for (const log of event.deliveryLogs) {
    if (seen.has(log.platform)) continue;
    seen.add(log.platform);
    deliveries.push(summarizeDelivery(log));
  }
  return {
    eventName: event.eventName,
    eventId: event.eventId,
    status: event.status,
    at: event.createdAt.toISOString(),
    deliveries,
  };
}
