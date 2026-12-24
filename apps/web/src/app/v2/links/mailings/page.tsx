import Link from 'next/link';
import { api, AuthError } from '@/lib/api';
import { PageHeader, ErrorState, DisconnectedState, EmptyState } from '@/components/v2/ui';
import { LinksTabs } from '@/components/v2/links/LinksTabs';
import { MailingComposer } from '@/components/v2/mailings/MailingComposer';
import { MailingList } from '@/components/v2/mailings/MailingList';
import type { MailingItem, MailingOptions } from '@/components/v2/mailings/mailing-form';

export const dynamic = 'force-dynamic';

/**
 * Розсилки (S4-07…S4-10): лише через бота клієнта і лише тим, хто сам
 * натиснув «Старт» у ньому. Спільний бот ClearTG не розсилає.
 */
export default async function V2MailingsPage() {
  let options: MailingOptions = { bots: [], links: [], campaigns: [], gifts: [] };
  let mailings: MailingItem[] = [];
  let failed = false;
  let sessionExpired = false;

  try {
    [options, mailings] = await Promise.all([
      api<MailingOptions>('/api/mailings/options'),
      api<MailingItem[]>('/api/mailings'),
    ]);
  } catch (err) {
    if (err instanceof AuthError) sessionExpired = true;
    else failed = true;
  }

  const header = (
    <>
      <PageHeader
        title="Розсилки"
        description="Повідомлення від вашого бота тим, хто сам його запускав: перейшов за посиланням або забрав подарунок. Можна написати всім або лише тим, хто прийшов з конкретної реклами."
      />
      <LinksTabs active="mailings" />
    </>
  );

  if (sessionExpired) {
    return (
      <>
        {header}
        <ErrorState title="Сесія завершилася" description="Увійдіть знову, щоб побачити розсилки." />
        <Link href="/login?next=/v2/links/mailings"
          className="mt-4 inline-block rounded-lg bg-brand-600 px-4 py-2 text-sm text-white hover:bg-brand-700">
          Увійти
        </Link>
      </>
    );
  }

  if (failed) {
    return (
      <>
        {header}
        <ErrorState
          title="Не вдалося завантажити розсилки"
          description="Сервіс аналітики зараз не відповідає. Оновіть сторінку — якщо не допомогло, зверніться до підтримки."
        />
      </>
    );
  }

  return (
    <>
      {header}
      {options.bots.length === 0 ? (
        <DisconnectedState
          title="Спочатку підключіть свого бота"
          description="Розсилки йдуть лише від вашого бота, а не від бота ClearTG: так блокування за розсилку не зачепить аналітику."
          action={
            <Link href="/v2/channels#own-bot" className="inline-block rounded-lg bg-brand-600 px-4 py-2 text-sm text-white hover:bg-brand-700">
              Підключити бота
            </Link>
          }
        />
      ) : (
        <MailingComposer options={options} />
      )}

      {mailings.length === 0 ? (
        options.bots.length > 0 && (
          <EmptyState title="Розсилок ще не було" description="Після запуску тут видно, скільком надіслано, скільком не доставлено і хто заблокував бота." />
        )
      ) : (
        <MailingList mailings={mailings} />
      )}
    </>
  );
}
