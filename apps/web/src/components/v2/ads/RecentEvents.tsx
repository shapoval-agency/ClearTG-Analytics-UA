import { formatDateUk } from '@/lib/labels';
import type { RecentConversionEvent } from '@/app/v2/actions';

const PLATFORM_LABELS: Record<string, string> = { META: 'Meta', GA4: 'GA4', GOOGLE_ADS: 'Google Ads', TIKTOK: 'TikTok' };
const EVENT_LABELS: Record<string, string> = {
  TG_Subscribe: 'Підписка',
  TG_Reached_Telegram: 'Дійшов до Telegram',
  LeadMagnet_Claimed: 'Забрав подарок',
  TG_Qualified_Subscribe_D1: 'Лишився через день',
  TG_Qualified_Subscribe_D7: 'Лишився через тиждень',
};

/** Стан події загалом — чому вона пішла або не пішла. */
const EVENT_STATUS: Record<string, { label: string; tone: string }> = {
  SENT: { label: 'Відправлено', tone: 'bg-emerald-50 text-emerald-700' },
  PENDING: { label: 'Чекає відправки', tone: 'bg-slate-100 text-slate-700' },
  FAILED: { label: 'Помилка', tone: 'bg-red-50 text-red-700' },
  SKIPPED_NO_CONSENT: { label: 'Без згоди — не відправлено', tone: 'bg-amber-50 text-amber-800' },
  SKIPPED_NO_IDENTIFIER: { label: 'Не було чим зіставити', tone: 'bg-slate-100 text-slate-600' },
  SKIPPED_UNSUBSCRIBED: { label: 'Відсіяно — відписався', tone: 'bg-slate-100 text-slate-600' },
  SKIPPED_POLICY_RESTRICTION: { label: 'Не відправлялось', tone: 'bg-slate-100 text-slate-600' },
};

function deliveryText(d: RecentConversionEvent['deliveries'][number]): { text: string; tone: string } {
  if (d.dryRun) return { text: 'сформовано, не відправлено (тестовий режим)', tone: 'text-violet-700' };
  if (d.status === 'FAILED') return { text: d.error ? `помилка: ${d.error}` : 'помилка', tone: 'text-red-700' };
  if (d.status === 'SENT') {
    return { text: d.accepted !== null ? `прийнято (${d.accepted})` : 'прийнято', tone: 'text-emerald-700' };
  }
  return { text: 'не відправлялось', tone: 'text-slate-500' };
}

/**
 * Останні події: що саме, коли і під яким event_id пішло в рекламні кабінети.
 * Цього достатньо, щоб маркетолог знайшов подію в Events Manager.
 */
export function RecentEvents({ events }: { events: RecentConversionEvent[] }) {
  if (events.length === 0) return null;
  return (
    <div className="mt-4">
      <h3 className="text-sm font-bold text-[#102044]">Останні події</h3>
      <p className="mb-2 mt-0.5 text-xs text-slate-500">
        Щоб знайти подію в Meta: Events Manager → ваш піксель → «Тестові події» (якщо вказано Test Event Code)
        або «Огляд» → подія з назвою нижче, за часом чи event_id. Час — київський.
      </p>
      <ul className="space-y-2 text-sm">
        {events.map((e) => {
          const status = EVENT_STATUS[e.status] ?? { label: e.status, tone: 'bg-slate-100 text-slate-700' };
          return (
            <li key={e.eventId} className="rounded-lg border border-slate-200 p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[#102044]">
                  {EVENT_LABELS[e.eventName] ?? e.eventName}
                  <span className="ml-2 text-xs font-normal text-slate-500">{formatDateUk(e.at)}</span>
                </span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${status.tone}`}>{status.label}</span>
              </div>
              <p className="mt-1 break-all font-mono text-[11px] text-slate-500">event_id: {e.eventId}</p>
              {e.deliveries.length > 0 && (
                <ul className="mt-1.5 space-y-1">
                  {e.deliveries.map((d) => {
                    const result = deliveryText(d);
                    return (
                      <li key={d.platform} className="break-words text-xs text-slate-600">
                        <span className="font-semibold text-slate-800">{PLATFORM_LABELS[d.platform] ?? d.platform}</span>
                        {d.externalName && <> · подія <span className="font-mono">{d.externalName}</span></>}
                        {' · '}<span className={result.tone}>{result.text}</span>
                        {d.testEventCode && <> · тест <span className="font-mono">{d.testEventCode}</span></>}
                        {d.traceId && <span className="text-slate-400"> · fbtrace_id {d.traceId}</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
