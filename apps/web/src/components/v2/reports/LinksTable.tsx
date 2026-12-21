import Link from 'next/link';
import { Badge, Card, EmptyState } from '@/components/v2/ui';
import { formatPercentUk } from '@/lib/labels';
import { ReachCell } from './ReachCell';
import type { TrackingLinkReportRow } from '@/lib/api';

/** «креатив: … · допис: …» — однаково в таблиці й у картці на телефоні. */
function linkDetails(row: TrackingLinkReportRow): string | null {
  const creative = row.creativeTag || row.utmContent;
  const post = row.landingPostUrl || (row.postNumber ? `№${row.postNumber}` : null);
  const parts = [creative ? `креатив: ${creative}` : null, post ? `допис: ${post}` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** «Посилання» — розріз по кожному трекінговому посиланню окремо, а не по кампанії. */
export function LinksTable({ rows }: { rows: TrackingLinkReportRow[] }) {
  const sorted = [...rows].sort((a, b) => b.clicks - a.clicks);

  if (sorted.length === 0) {
    return (
      <Card title="Посилання">
        <EmptyState
          title="Ще немає жодного трекінгового посилання"
          description="Трекінгове посилання дає точне джерело — видно, який саме клік привів підписника."
          action={
            <Link href="/v2/links" className="text-sm text-brand-600 hover:underline">
              Створити посилання
            </Link>
          }
        />
      </Card>
    );
  }

  return (
    <Card title="Посилання" hint="Той самий трафік, розрізаний по конкретному посиланню">
      <div className="space-y-3 md:hidden">
        {sorted.map((row) => {
          const details = linkDetails(row);
          return (
            <article key={row.id} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5">
              <p className="break-words font-bold text-[#102044]">
                {row.name || `/${row.slug}`}
                {row.isActive === false && <span className="ml-2 align-middle"><Badge tone="neutral">Архів</Badge></span>}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {row.campaignName ? `${row.campaignName} · ` : ''}
                {row.channelTitle}
              </p>
              {details && <p className="mt-1 break-words text-xs text-brand-600">{details}</p>}
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm tabular-nums">
                <div><dt className="text-xs text-slate-400">Кліки</dt><dd className="font-bold">{row.clicks}</dd></div>
                <div><dt className="text-xs text-slate-400">Дійшли</dt><dd className="font-bold"><ReachCell row={row} compact /></dd></div>
                <div><dt className="text-xs text-slate-400">Підписники</dt><dd className="font-bold">{row.subscribers}</dd></div>
                <div>
                  <dt className="text-xs text-slate-400">Ефективність</dt>
                  <dd className="font-bold">{row.clicks > 0 ? formatPercentUk(row.conversionRate) : '—'}</dd>
                </div>
              </dl>
            </article>
          );
        })}
      </div>

      <div className="-mx-5 hidden overflow-x-auto md:block">
        <table className="w-full text-sm min-w-[720px]">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/80 text-left text-xs text-slate-500">
              <th className="font-medium py-2 px-5">Посилання</th>
              <th className="font-medium py-2 px-3 text-right">Кліки</th>
              <th className="font-medium py-2 px-3 text-right">Дійшли</th>
              <th className="font-medium py-2 px-3 text-right">Підписники</th>
              <th className="font-medium py-2 px-3 text-right">Ефективність</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={row.id} className="border-b border-slate-100 last:border-0 hover:bg-brand-50/40">
                <td className="py-2.5 px-5">
                  <p className="font-medium text-slate-900">
                    {row.name || `/${row.slug}`}
                    {row.isActive === false && <span className="ml-2 align-middle"><Badge tone="neutral">Архів</Badge></span>}
                  </p>
                  <p className="text-xs text-slate-400">
                    {row.campaignName ? `${row.campaignName} · ` : ''}
                    {row.channelTitle}
                  </p>
                  {linkDetails(row) && (
                    <p className="mt-1 max-w-[360px] truncate text-xs text-brand-600">{linkDetails(row)}</p>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">{row.clicks}</td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  <ReachCell row={row} />
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums">{row.subscribers}</td>
                <td className="py-2.5 px-3 text-right tabular-nums">
                  {row.clicks > 0 ? formatPercentUk(row.conversionRate) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
