'use client';

import { useEffect, useState, useTransition } from 'react';
import { createMailingV2Action, previewMailingV2Action, type MailingAudienceInput, type MailingPreview } from '@/app/v2/actions';
import {
  AUDIENCE_LABELS, MAILING_MAX_TEXT, audienceChoices, formatDuration, validateMailing,
  type AudienceKind, type MailingOptions,
} from './mailing-form';

/**
 * S4-07/S4-08: нова розсилка. До відправки видно, скільком людям вона реально
 * піде, і скільки це займе. Відправка — після другого підтвердження.
 */
export function MailingComposer({ options }: { options: MailingOptions }) {
  const [botId, setBotId] = useState(options.bots[0]?.id ?? '');
  const [kind, setKind] = useState<AudienceKind>('all');
  const [targetId, setTargetId] = useState('');
  const [content, setContent] = useState('');
  const [withUnsubscribe, setWithUnsubscribe] = useState(false);
  const [preview, setPreview] = useState<MailingPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  const choices = audienceChoices(kind, botId, options);
  const audience: MailingAudienceInput | null = kind === 'all' ? { kind } : targetId ? { kind, id: targetId } : null;
  const audienceKey = audience ? `${botId}:${kind}:${targetId}` : '';

  useEffect(() => {
    setConfirming(false);
    if (!botId || !audience) {
      setPreview(null);
      return;
    }
    let stale = false;
    previewMailingV2Action(botId, audience).then((res) => {
      if (stale) return;
      setPreviewError(res.error);
      setPreview(res.preview);
    });
    return () => { stale = true; };
    // audienceKey охоплює botId, kind і targetId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audienceKey]);

  function changeKind(next: AudienceKind) {
    setKind(next);
    setTargetId('');
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateMailing({ botId, kind, targetId, content });
    if (problem) return setError(problem);
    if (!preview || preview.available === 0) return setError('Немає кому надсилати: ніхто з цієї аудиторії не запускав бота або всі відписались');
    setError(null);
    if (!confirming) return setConfirming(true);
    startTransition(async () => {
      const res = await createMailingV2Action({ botConnectionId: botId, content, audience: audience!, withUnsubscribe });
      setConfirming(false);
      if (res.error) return setError(res.error);
      setContent('');
      setNotice(`Розсилку запущено: ${preview.available} отримувачів. Хід відправки — у списку нижче.`);
    });
  }

  const field = 'w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100';
  const label = 'mb-1 block text-sm font-bold text-[#102044]';

  return (
    <form onSubmit={submit} noValidate
      className="mb-6 min-w-0 space-y-4 rounded-[18px] border border-[#dbe4f0] bg-white p-4 shadow-[0_10px_34px_rgba(20,52,110,0.055)] sm:p-5">
      <h2 className="text-base font-bold text-[#102044] sm:text-lg">Нова розсилка</h2>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="mailing-bot" className={label}>Від імені бота</label>
          <select id="mailing-bot" className={field} value={botId} onChange={(e) => { setBotId(e.target.value); setTargetId(''); }}>
            {options.bots.map((b) => <option key={b.id} value={b.id}>@{b.botUsername}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="mailing-kind" className={label}>Кому</label>
          <select id="mailing-kind" className={field} value={kind} onChange={(e) => changeKind(e.target.value as AudienceKind)}>
            {(Object.keys(AUDIENCE_LABELS) as AudienceKind[]).map((k) => <option key={k} value={k}>{AUDIENCE_LABELS[k]}</option>)}
          </select>
        </div>
      </div>

      {kind !== 'all' && (
        <div>
          <label htmlFor="mailing-target" className={label}>
            {kind === 'link' ? 'Посилання' : kind === 'campaign' ? 'Кампанія' : 'Подарунок'}
          </label>
          {choices.length === 0 ? (
            <p className="text-sm text-slate-500">
              {kind === 'link' ? 'У цього бота ще немає посилань.' : kind === 'campaign' ? 'Немає кампаній з посиланнями в бота.' : 'Подарунків ще немає.'}
            </p>
          ) : (
            <select id="mailing-target" className={field} value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              <option value="">— оберіть —</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          )}
        </div>
      )}

      <div className="rounded-xl bg-slate-50 p-3 text-sm" aria-live="polite">
        {previewError ? (
          <p className="text-red-700">{previewError}</p>
        ) : preview ? (
          <>
            <p className="text-[#102044]">
              Отримають: <span className="text-lg font-bold tabular-nums">{preview.available}</span>
              <span className="text-slate-500"> · надсилання {formatDuration(preview.estimatedSeconds)}</span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Запускали бота: {preview.inBot}. Заблокували бота: {preview.blocked}. Відписались: {preview.optedOut}.
              Telegram дозволяє писати лише тим, хто сам натиснув «Старт» у боті, — підписники каналу без цього недоступні.
            </p>
          </>
        ) : (
          <p className="text-slate-500">Оберіть, кому надсилати, — тут з’явиться кількість отримувачів.</p>
        )}
      </div>

      <div>
        <label htmlFor="mailing-text" className={label}>Текст</label>
        <textarea id="mailing-text" rows={6} className={field} value={content} maxLength={MAILING_MAX_TEXT}
          onChange={(e) => { setContent(e.target.value); setConfirming(false); }}
          placeholder="Новий урок уже в каналі: https://t.me/…" />
        <p className="mt-1 text-right text-xs tabular-nums text-slate-500">{content.trim().length} / {MAILING_MAX_TEXT}</p>
      </div>

      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={withUnsubscribe} onChange={(e) => setWithUnsubscribe(e.target.checked)} />
        <span>
          Додати рядок «Відписатися від розсилок: /stop»
          <span className="block text-xs text-slate-500">
            Команда /stop працює й без нього. Явний спосіб відписатися зменшує скарги на спам, через які Telegram може обмежити бота.
          </span>
        </span>
      </label>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p className="text-sm text-emerald-700">{notice}</p>}

      {confirming && preview && (
        <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
          Надіслати {preview.available} людям від @{options.bots.find((b) => b.id === botId)?.botUsername}? Повідомлення не можна
          відкликати — розсилку можна лише зупинити, уже надіслане лишиться.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending}
          className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
          {pending ? 'Запускаємо…' : confirming ? 'Так, надіслати' : 'Надіслати'}
        </button>
        {confirming && (
          <button type="button" onClick={() => setConfirming(false)} disabled={pending}
            className="rounded-xl px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50">
            Скасувати
          </button>
        )}
      </div>
    </form>
  );
}
