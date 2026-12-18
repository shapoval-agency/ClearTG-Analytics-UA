'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import clsx from 'clsx';
import {
  ArrowSquareOut,
  ChartBar,
  LinkSimple,
  Megaphone,
  ShieldCheck,
  SignOut,
  SquaresFour,
  TelegramLogo,
  UsersThree,
} from '@phosphor-icons/react';
import { logoutAction } from '@/lib/account-actions';
import { WorkspacePicker } from '@/components/v2/WorkspacePicker';
import { WorkspaceProvider, type CurrentWorkspace } from '@/components/v2/workspace-context';
import type { AdminViewWorkspace, AuthMe } from '@/lib/api';

const NAV = [
  { href: '/v2', label: 'Огляд', icon: SquaresFour },
  { href: '/v2/channels', label: 'Канали', icon: TelegramLogo },
  { href: '/v2/links', label: 'Посилання', icon: LinkSimple },
  { href: '/v2/reports', label: 'Звіти', icon: ChartBar },
  { href: '/v2/subscribers', label: 'Учасники', icon: UsersThree },
  { href: '/v2/ads', label: 'Реклама', icon: Megaphone },
];

/**
 * Тимчасове посилання на старий кабінет (`app/(legacy)`).
 * Видаляється разом зі старим кабінетом — див. `docs/new-dashboard/LEGACY_REMOVAL.md`.
 */
const LEGACY_DASHBOARD_HREF = '/dashboard';

function isActive(pathname: string, href: string) {
  if (href === '/v2') return pathname === '/v2';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function V2Shell({
  children,
  me,
  activeWorkspaceId,
  adminView = null,
}: {
  children: React.ReactNode;
  me: AuthMe | null;
  activeWorkspaceId: string | null;
  /** Адміністратор переглядає чужий кабінет (лише перегляд). */
  adminView?: AdminViewWorkspace | null;
}) {
  const pathname = usePathname();

  // Чий кабінет відкритий: свій (OWNER) — без позначок; клієнтський (ADMIN
  // агенції або перегляд адміністратора) — назва клієнта в заголовку кожної сторінки.
  const membership = me?.workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const currentWorkspace: CurrentWorkspace | null = adminView
    ? { name: adminView.name, isClient: true, readOnly: true }
    : membership
      ? { name: membership.name, isClient: membership.role !== 'OWNER', readOnly: false }
      : null;

  return (
    <div className="v2-shell min-h-screen bg-[#f4f7fb] text-[#102044]">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#073aa8] text-white shadow-[0_8px_30px_rgba(4,34,99,0.18)]">
        <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-5 px-4 sm:px-6 lg:h-[72px] lg:px-8">
          <Link href="/v2" className="shrink-0 text-xl font-extrabold tracking-[-0.04em] sm:text-2xl">
            Clear<span className="text-[#63a3ff]">TG</span>
          </Link>

          {me && (
            <div className="min-w-0 flex-1 lg:w-[160px] lg:flex-none lg:shrink-0 xl:w-[210px]">
              {adminView ? (
                <p className="truncate text-sm font-medium text-white" title={adminView.name}>
                  {adminView.name}
                  <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-amber-200">· перегляд</span>
                </p>
              ) : (
                <WorkspacePicker me={me} activeWorkspaceId={activeWorkspaceId} onDark />
              )}
            </div>
          )}

          <nav className="hidden h-full min-w-0 flex-1 items-center justify-center gap-0.5 lg:flex xl:gap-1" aria-label="Основна навігація">
            {NAV.map((item) => {
              const active = isActive(pathname, item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={clsx(
                    'relative flex h-full items-center gap-1.5 whitespace-nowrap px-2 text-sm font-semibold transition-colors xl:gap-2 xl:px-3 2xl:px-4',
                    active ? 'text-white' : 'text-blue-100/80 hover:text-white',
                  )}
                >
                  <Icon size={18} weight={active ? 'fill' : 'regular'} aria-hidden="true" className="hidden xl:block" />
                  {item.label}
                  {active && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-[#63a3ff]" />}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 xl:gap-2">
            {me?.isAgencyAdmin && (
              <Link
                href="/v2/admin"
                title="Усі кабінети платформи"
                aria-label="Усі кабінети платформи"
                className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-blue-100/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <ShieldCheck size={16} aria-hidden="true" />
                <span className="hidden whitespace-nowrap 2xl:inline">Усі кабінети</span>
              </Link>
            )}
            <Link
              href={LEGACY_DASHBOARD_HREF}
              title="Старий кабінет"
              aria-label="Старий кабінет"
              className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-blue-100/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <ArrowSquareOut size={16} aria-hidden="true" />
              <span className="hidden whitespace-nowrap sm:inline lg:hidden 2xl:inline">Старий кабінет</span>
            </Link>
            {me?.user.email && (
              <div className="hidden items-center gap-2 xl:flex" title={me.user.email}>
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/15 text-sm font-bold ring-1 ring-white/20">
                  {me.user.email.slice(0, 1).toUpperCase()}
                </span>
                <span className="hidden max-w-48 truncate text-sm text-blue-50 2xl:inline">{me.user.email}</span>
              </div>
            )}
            <form action={logoutAction} className="shrink-0">
              <button
                type="submit"
                aria-label="Вийти"
                title="Вийти"
                className="grid size-9 place-items-center rounded-lg text-blue-100/80 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <SignOut size={20} aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </header>

      {adminView && (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 sm:px-6 lg:px-8">
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <strong>Режим перегляду адміністратора:</strong> кабінет «{adminView.name}»
              {adminView.ownerEmail && ` (${adminView.ownerEmail})`}. Змінювати дані тут не можна; вхід записано в журнал.
            </span>
            <Link href="/v2/admin" className="font-semibold underline">До списку кабінетів</Link>
          </div>
        </div>
      )}

      <main className="v2-main min-w-0 overflow-x-hidden px-4 pb-28 sm:px-6 lg:px-8 lg:pb-10">
        <WorkspaceProvider value={currentWorkspace}>{children}</WorkspaceProvider>
      </main>

      <nav
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-slate-200/80 bg-white/95 px-1 pb-[max(0.35rem,env(safe-area-inset-bottom))] pt-1.5 shadow-[0_-10px_30px_rgba(15,35,75,0.10)] backdrop-blur lg:hidden"
        aria-label="Мобільна навігація"
      >
        {NAV.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={clsx(
                'flex min-w-0 flex-col items-center gap-0.5 rounded-xl px-1 py-1.5 text-[10px] font-semibold transition',
                active ? 'bg-brand-50 text-brand-700' : 'text-slate-500 active:bg-slate-100',
              )}
            >
              <Icon size={21} weight={active ? 'fill' : 'regular'} aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
