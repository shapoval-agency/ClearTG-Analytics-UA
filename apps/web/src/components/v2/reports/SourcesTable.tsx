import Link from 'next/link';
import { Card, EmptyState } from '@/components/v2/ui';
import { formatPercentUk } from '@/lib/labels';
import { ReachCell } from './ReachCell';
import type { CampaignReportRow } from '@/lib/api';
import { trafficSourceLabel } from '@/components/v2/links/link-kind';

/**
 * «Джерела» — розріз по кампанії. Кампанія в цьому продукті і є джерело
 * трафіку (платформа + назва), тому окремого блоку «джерела» поруч не
 * робимо — `getCampaignReports()` вже рахує саме це.
 *
 * `unattributedSubscribers` — різниця між загальною кількістю підписок
 * (verhній блок) і сумою підписок по кампаніях нижче. Рахується на сторінці,
 * не тут, бо залежить від overview. Якщо > 0 — окремий чесний рядок
 * «Джерело не визначено», а не мовчазна розбіжність сум і не вигадане джерело.
 * Формулювання узгоджене з карткою учасника (CORE_MVP_UX_AUDIT.md, розділ 3) —
 * раніше тут було «Джерело невідоме», бекенд це поле не диктує, це власний
 * текст цього компонента.
 */
export function SourcesTable({
  rows,
  unattributedSubscribers,
  totalSubscribers,
}: {
  rows: CampaignReportRow[];
  unattributedSubscribers: number;
  totalSubscribers: number;
}) {
  const sorted = [...rows].sort((a, b) => b.clicks - a.clicks);

  if (sorted.length === 0 && unattributedSubscribers === 0) {
    return (
      <Card title="Джерела">
        <EmptyState
          title="Ще немає жодної кампанії"
          description="Створіть посилання під конкретне джерело трафіку — і воно з'явиться тут окремим рядком."
          action={
            <Link href="/v2/links" className="text-sm text-brand-600 hover:underline">
              Перейти до «Посилання»
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <Card title="Джерела" hint="Що приводить підписників, а що просто витрачає бюджет">
      <div className="space-y-3 md:hidden">
        {sorted.map((row) => (
          <article key={row.id} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5">
            <p className="break-words font-bold text-[#102044]">{row.name}</p>
            <p className="mt-1 text-xs text-slate-500">{trafficSourceLabel(row.adPlatform)} · {row.channelTitle}</p>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm tabular-nums">
              <div><dt className="text-xs text-slate-400">Кліки</dt><dd className="font-bold">{row.clicks}</dd></div>
              <div><dt className="text-xs text-slate-400">Дійшли</dt><dd className="font-bold"><ReachCell row={row} compact /></dd></div>
              <div><dt className="text-xs text-slate-400">Підписки</dt><dd className="font-bold">{row.subscribers}</dd></div>
              <div><dt className="text-xs text-slate-400">Відписки</dt><dd className="font-bold">{row.unsubscribes}</dd></div>
              <div><dt className="text-xs text-slate-400">Залишилось</dt><dd className="font-bold">{row.subscribers - row.unsubscribes}</dd></div>
              <div>
                <dt className="text-xs text-slate-400">Конверсія</dt>
                <dd className="font-bold">{row.clicks > 0 ? formatPercentUk(row.conversionRate) : '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Частка підписок</dt>
                <dd className="font-bold">{totalSubscribers > 0 ? formatPercentUk(row.subscribers / totalSubscribers) : '—'}</dd>
              </div>
            </dl>
          </article>
        ))}
        {unattributedSubscribers > 0 && (
          <article className="rounded-2xl border border-dashed border-slate-300 p-3.5">
            <p className="italic text-slate-500">Джерело не визначено</p>
            <p className="mt-1 text-xs text-slate-400">
              Не прив&apos;язано до жодної кампанії з переліку вище — пряме посилання, посилання без кампанії або вступ поза рекламою
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm tabular-nums text-slate-500">
              <div><dt className="text-xs text-slate-400">Підписки</dt><dd className="font-bold">{unattributedSubscribers}</dd></div>
              <div>
                <dt className="text-xs text-slate-400">Частка підписок</dt>
                <dd className="font-bold">{totalSubscribers > 0 ? formatPercentUk(unattributedSubscribers / totalSubscribers) : '—'}</dd>
              </div>
            </dl>
          </article>
        )}
      </div>

      <div className="-mx-5 hidden overflow-x-auto md:block">
        <table className="w-full text-sm min-w-[860px]">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/80 text-left text-xs text-slate-500">
              <th className="font-medium py-2 px-5">Кампанія</th>
              <th className="font-medium py-2 px-3 text-right">Кліки</th>
              <th className="font-medium py-2 px-3 text-right">Дійшли</th>
              <th className="font-medium py-2 px-3 text-right">Підписки</th>
              <th className="font-medium py-2 px-3 text-right">Відписки</th>
              <th className="font-medium py-2 px-3 text-right">Залишилось</th>
              <th className="font-medium py-2 px-3 text-right">Частка</th>
              <th className="font-medium py-2 px-3 text-right">Конверсія</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={row.id} className="border-b border-slate-100 last:border-0 hover:bg-brand-50/40">
                <td className="py-2.5 px-5">
                  <p className="font-medium text-slate-900">{row.name}</p>
                  <p className="text-xs text-slate-400">{trafficSourceLabel(row.adPlatform)} · {row.channelTitle}</p>
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">{row.clicks}</td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  <ReachCell row={row} />
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">{row.subscribers}</td>
                <td className="py-2.5 px-3 text-right tabular-nums">{row.unsubscribes}</td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {row.subscribers - row.unsubscribes}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {totalSubscribers > 0 ? formatPercentUk(row.subscribers / totalSubscribers) : '—'}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {row.clicks > 0 ? formatPercentUk(row.conversionRate) : '—'}
                </td>
              </tr>
            ))}
            {unattributedSubscribers > 0 && (
              <tr className="border-t border-dashed border-slate-200">
                <td className="py-2.5 px-5">
                  <p className="text-slate-500 italic">Джерело не визначено</p>
                  <p className="text-xs text-slate-400">
                    Не прив&apos;язано до жодної кампанії з переліку вище — пряме посилання, посилання без кампанії або вступ поза рекламою
                  </p>
                </td>
                <td className="py-2.5 px-3 text-right text-slate-300">—</td>
                <td className="py-2.5 px-3 text-right text-slate-300">—</td>
                <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">
                  {unattributedSubscribers}
                </td>
                <td className="py-2.5 px-3 text-right text-slate-300">—</td>
                <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">
                  {unattributedSubscribers}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums text-slate-500">
                  {totalSubscribers > 0 ? formatPercentUk(unattributedSubscribers / totalSubscribers) : '—'}
                </td>
                <td className="py-2.5 px-3 text-right text-slate-300">—</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
