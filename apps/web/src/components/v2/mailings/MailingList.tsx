'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cancelMailingV2Action } from '@/app/v2/actions';
import { Badge } from '@/components/v2/ui';
import { MAILING_STATUS, formatBytes, mailingProgress, visibleText, type MailingItem } from './mailing-form';

const kyiv = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' });

/** S4-10: звіт по розсилках — надіслано, не доставлено, заблокували бота. */
export function MailingList({ mailings }: { mailings: MailingItem[] }) {
  const router = useRouter();
  const sending = mailings.some((m) => m.status === 'SENDING');

  // Поки щось надсилається, оновлюємо цифри кожні 5 секунд.
  useEffect(() => {
    if (!sending) return;
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [sending, router]);

  return (
    <div className="space-y-3">
      {mailings.map((m) => <MailingRow key={m.id} mailing={m} />)}
    </div>
  );
}

function MailingRow({ mailing: m }: { mailing: MailingItem }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const status = MAILING_STATUS[m.status];
  const progress = mailingProgress(m);
  const blockedShare = m.sentCount + m.blockedCount > 0 ? m.blockedCount / (m.sentCount + m.blockedCount) : 0;

  function stop() {
    startTransition(async () => {
      const res = await cancelMailingV2Action(m.id);
      setError(res.error);
    });
  }

  return (
    <article className="min-w-0 rounded-[18px] border border-[#dbe4f0] bg-white p-4 shadow-[0_10px_34px_rgba(20,52,110,0.055)]">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words font-bold text-[#102044]">{visibleText(m.name)}</h3>
          <p className="text-sm text-slate-500">
            @{m.botConnection.botUsername} · {m.status === 'SCHEDULED' && m.scheduledAt
              ? `надішлеться ${kyiv.format(new Date(m.scheduledAt))}`
              : kyiv.format(new Date(m.scheduledAt ?? m.createdAt))}
          </p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </header>

      {m.status === 'SCHEDULED' ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="text-sm text-slate-600">Отримувачів порахуємо в момент відправки.</p>
          <button type="button" onClick={stop} disabled={pending}
            className="rounded-xl px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50">
            {pending ? 'Скасовуємо…' : 'Скасувати'}
          </button>
        </div>
      ) : (
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div><dt className="text-xs text-slate-500">Отримувачів</dt><dd className="text-lg font-bold tabular-nums">{m.totalCount}</dd></div>
        <div><dt className="text-xs text-slate-500">Надіслано</dt><dd className="text-lg font-bold tabular-nums text-emerald-700">{m.sentCount}</dd></div>
        <div><dt className="text-xs text-slate-500">Не доставлено</dt><dd className="text-lg font-bold tabular-nums">{m.failedCount}</dd></div>
        <div><dt className="text-xs text-slate-500">Заблокували бота</dt><dd className="text-lg font-bold tabular-nums">{m.blockedCount}</dd></div>
      </dl>
      )}

      {m.status === 'SENDING' && (
        <div className="mt-3">
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <button type="button" onClick={stop} disabled={pending}
            className="mt-2 rounded-xl px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50">
            {pending ? 'Зупиняємо…' : 'Зупинити розсилку'}
          </button>
        </div>
      )}

      {blockedShare >= 0.05 && m.blockedCount >= 3 && (
        <p className="mt-3 rounded-xl bg-amber-50 p-2.5 text-sm text-amber-800">
          {Math.round(blockedShare * 100)}% отримувачів заблокували бота. Схоже, повідомлення приходять занадто часто або не на тему.
        </p>
      )}
      {m.error && <p className="mt-3 text-sm text-red-700">{m.error}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}

      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-slate-500">Текст</summary>
        <p className="mt-2 whitespace-pre-wrap break-words text-slate-700">{m.content}</p>
        {m.media && <p className="mt-2 text-xs text-slate-500">Вкладення: {m.media.fileName} · {formatBytes(m.media.sizeBytes)}</p>}
        {m.buttonText && m.buttonUrl && <p className="mt-1 break-all text-xs text-slate-500">Кнопка «{m.buttonText}» → {m.buttonUrl}</p>}
      </details>
    </article>
  );
}
