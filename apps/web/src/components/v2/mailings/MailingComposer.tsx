'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import {
  createMailingV2Action, previewMailingV2Action, testMailingV2Action,
  type MailingAudienceInput, type MailingMediaInfo, type MailingPreview,
} from '@/app/v2/actions';
import {
  AUDIENCE_LABELS, MAILING_BUTTON_TEXT_MAX, MAILING_CAPTION_MAX, MAILING_MAX_TEXT, MAILING_MEDIA_MAX_BYTES,
  applyFormat, audienceChoices, formatBytes, formatDuration, toLocalInput, validateButton, validateMailing,
  validateSchedule, visibleText,
  type AudienceKind, type FormatKind, type MailingOptions,
} from './mailing-form';
import { uploadMailingMedia } from './mailing-upload';

const kyiv = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * S4-07/S4-08: нова розсилка. До відправки видно, скільком людям вона реально
 * піде. Можна додати картинку чи файл, кнопку-посилання, форматування,
 * надіслати тест собі і запланувати на потім. Відправка — після другого підтвердження.
 */
export function MailingComposer({ options }: { options: MailingOptions }) {
  const [botId, setBotId] = useState(options.bots[0]?.id ?? '');
  const [kind, setKind] = useState<AudienceKind>('all');
  const [targetId, setTargetId] = useState('');
  const [content, setContent] = useState('');
  const [withUnsubscribe, setWithUnsubscribe] = useState(false);
  const [media, setMedia] = useState<MailingMediaInfo | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [buttonText, setButtonText] = useState('');
  const [buttonUrl, setButtonUrl] = useState('');
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [scheduleAt, setScheduleAt] = useState('');
  const [preview, setPreview] = useState<MailingPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const choices = audienceChoices(kind, botId, options);
  const audience: MailingAudienceInput | null = kind === 'all' ? { kind } : targetId ? { kind, id: targetId } : null;
  const audienceKey = audience ? `${botId}:${kind}:${targetId}` : '';
  const botName = options.bots.find((b) => b.id === botId)?.botUsername;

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

  // Підтвердження — окреме вікно посеред екрана: його не пропустиш, Esc закриває.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirming && !dialog.open) dialog.showModal();
    if (!confirming && dialog.open) dialog.close();
  }, [confirming]);

  function changeKind(next: AudienceKind) {
    setKind(next);
    setTargetId('');
  }

  function edited() {
    setConfirming(false);
    setNotice(null);
  }

  function format(k: FormatKind) {
    const el = textRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? content.length;
    const next = applyFormat(content, start, end, k);
    setContent(next.text);
    edited();
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.selStart, next.selEnd);
    });
  }

  async function pickFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAILING_MEDIA_MAX_BYTES) return setError('Файл завеликий — до 20 МБ');
    setError(null);
    setUploading(0);
    const res = await uploadMailingMedia(file, setUploading);
    setUploading(null);
    if (fileRef.current) fileRef.current.value = '';
    if (res.error || !res.media) return setError(res.error ?? 'Не вдалося завантажити файл');
    setMedia(res.media);
    edited();
  }

  /** Перевірка, спільна для тесту і відправки. */
  function contentProblem(): string | null {
    const text = content.trim();
    if (!botId) return 'Оберіть бота';
    if (!text) return 'Напишіть текст розсилки';
    if (text.length > MAILING_MAX_TEXT) return `Текст задовгий — до ${MAILING_MAX_TEXT} символів`;
    return validateButton(buttonText, buttonUrl);
  }

  const payload = () => ({
    botConnectionId: botId,
    content,
    withUnsubscribe,
    mediaId: media?.id ?? null,
    buttonText: buttonText.trim() || null,
    buttonUrl: buttonText.trim() ? buttonUrl.trim() || null : null,
  });

  function sendTest() {
    const problem = contentProblem();
    if (problem) return setError(problem);
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await testMailingV2Action(payload());
      if (res.error) return setError(res.error);
      setNotice(`Тест надіслано вам у Telegram від @${botName}. Так розсилку побачать отримувачі.`);
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateMailing({ botId, kind, targetId, content }) ?? contentProblem()
      ?? (when === 'later' ? validateSchedule(scheduleAt, new Date()) : null);
    if (problem) return setError(problem);
    if (when === 'now' && (!preview || preview.available === 0)) {
      return setError('Немає кому надсилати: ніхто з цієї аудиторії не запускав бота або всі відписались');
    }
    setError(null);
    setConfirming(true);
  }

  function confirmSend() {
    const scheduledAt = when === 'later' ? new Date(scheduleAt).toISOString() : null;
    startTransition(async () => {
      const res = await createMailingV2Action({ ...payload(), audience: audience!, scheduledAt });
      setConfirming(false);
      if (res.error) return setError(res.error);
      setContent('');
      setMedia(null);
      setButtonText('');
      setButtonUrl('');
      setNotice(scheduledAt
        ? `Розсилку заплановано на ${kyiv.format(new Date(scheduledAt))}. Отримувачів порахуємо в момент відправки.`
        : `Розсилку запущено: ${preview?.available ?? 0} отримувачів. Хід відправки — у списку нижче.`);
    });
  }

  const field = 'w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100';
  const label = 'mb-1 block text-sm font-bold text-[#102044]';
  const tool = 'rounded-lg border border-slate-200 px-2.5 py-1 text-sm text-slate-700 hover:bg-slate-50';
  const longCaption = media && visibleText(content.trim()).length > MAILING_CAPTION_MAX;
  const minSchedule = toLocalInput(new Date(Date.now() + 2 * 60_000));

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
              {when === 'later' ? 'Зараз отримали б' : 'Отримають'}: <span className="text-lg font-bold tabular-nums">{preview.available}</span>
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
        <div className="mb-1 flex flex-wrap items-end justify-between gap-2">
          <label htmlFor="mailing-text" className="block text-sm font-bold text-[#102044]">Текст</label>
          <div className="flex gap-1" role="toolbar" aria-label="Форматування">
            <button type="button" className={`${tool} font-bold`} onClick={() => format('bold')} title="Жирний: **текст**">Ж</button>
            <button type="button" className={`${tool} italic`} onClick={() => format('italic')} title="Курсив: __текст__">К</button>
            <button type="button" className={tool} onClick={() => format('link')} title="Посилання: [текст](https://…)">Посилання</button>
          </div>
        </div>
        <textarea id="mailing-text" ref={textRef} rows={6} className={field} value={content} maxLength={MAILING_MAX_TEXT}
          onChange={(e) => { setContent(e.target.value); edited(); }}
          placeholder="Новий урок уже в каналі: https://t.me/…" />
        <div className="mt-1 flex flex-wrap justify-between gap-2 text-xs text-slate-500">
          <span>Виділіть слова й натисніть «Ж», «К» або «Посилання». У Telegram позначки зникнуть, лишиться форматування.</span>
          <span className="tabular-nums">{content.trim().length} / {MAILING_MAX_TEXT}</span>
        </div>
      </div>

      <div>
        <p className={label}>Картинка або файл</p>
        {media ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm">
            <span className="min-w-0 break-all text-[#102044]">
              {media.kind === 'photo' ? 'Картинка' : 'Файл'}: {media.fileName} · {formatBytes(media.sizeBytes)}
            </span>
            <button type="button" onClick={() => { setMedia(null); edited(); }} className="rounded-lg px-2 py-1 text-slate-600 hover:bg-slate-50">
              Прибрати
            </button>
          </div>
        ) : (
          <>
            <input ref={fileRef} type="file" disabled={uploading !== null} onChange={(e) => pickFile(e.target.files?.[0])}
              className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-bold file:text-[#102044]" />
            <p className="mt-1 text-xs text-slate-500">
              {uploading !== null
                ? `Завантажуємо… ${Math.round(uploading * 100)}%`
                : 'Необов’язково. До 20 МБ. JPG, PNG чи WEBP до 10 МБ прийдуть картинкою, решта — файлом.'}
            </p>
          </>
        )}
        {longCaption && (
          <p className="mt-1 text-xs text-amber-800">
            Під картинкою чи файлом Telegram показує до {MAILING_CAPTION_MAX} символів. Довший текст прийде окремим повідомленням одразу після файла.
          </p>
        )}
      </div>

      <div>
        <p className={label}>Кнопка під повідомленням</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <input aria-label="Текст кнопки" className={field} value={buttonText} maxLength={MAILING_BUTTON_TEXT_MAX}
            onChange={(e) => { setButtonText(e.target.value); edited(); }} placeholder="Текст кнопки, напр. «Записатися»" />
          <input aria-label="Посилання кнопки" className={field} value={buttonUrl} inputMode="url"
            onChange={(e) => { setButtonUrl(e.target.value); edited(); }} placeholder="https://…" />
        </div>
        <p className="mt-1 text-xs text-slate-500">Необов’язково. Людина натискає кнопку — і відкривається посилання.</p>
      </div>

      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={withUnsubscribe} onChange={(e) => { setWithUnsubscribe(e.target.checked); edited(); }} />
        <span>
          Додати рядок «Відписатися від розсилок: /stop»
          <span className="block text-xs text-slate-500">
            Команда /stop працює й без нього. Явний спосіб відписатися зменшує скарги на спам, через які Telegram може обмежити бота.
          </span>
        </span>
      </label>

      <fieldset>
        <legend className={label}>Коли надіслати</legend>
        <div className="flex flex-wrap items-center gap-4 text-sm text-slate-700">
          <label className="flex items-center gap-2">
            <input type="radio" name="mailing-when" checked={when === 'now'} onChange={() => { setWhen('now'); edited(); }} /> Зараз
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="mailing-when" checked={when === 'later'} onChange={() => { setWhen('later'); edited(); }} /> Запланувати
          </label>
          {when === 'later' && (
            <input type="datetime-local" aria-label="Дата й час відправки" className={`${field} w-auto`} value={scheduleAt} min={minSchedule}
              onChange={(e) => { setScheduleAt(e.target.value); edited(); }} />
          )}
        </div>
        {when === 'later' && (
          <p className="mt-1 text-xs text-slate-500">
            Час — за годинником вашого комп’ютера. Отримувачів порахуємо в момент відправки: хто запустить бота до того часу, теж отримає.
          </p>
        )}
      </fieldset>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p className="text-sm text-emerald-700">{notice}</p>}


      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending || uploading !== null}
          className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
          {pending ? 'Зачекайте…' : when === 'later' ? 'Запланувати' : 'Надіслати'}
        </button>
        <button type="button" onClick={sendTest} disabled={pending || uploading !== null}
          className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-[#102044] hover:bg-slate-50 disabled:opacity-50">
          Надіслати тест собі
        </button>
      </div>

      <dialog ref={dialogRef} onClose={() => setConfirming(false)} aria-labelledby="mailing-confirm-title"
        className="fixed inset-0 !m-auto h-fit max-h-[90vh] w-[min(92vw,28rem)] overflow-y-auto rounded-[18px] border border-[#dbe4f0] p-0 shadow-[0_20px_60px_rgba(16,32,68,0.25)] backdrop:bg-[#102044]/40">
        <div className="space-y-3 p-5">
          <h3 id="mailing-confirm-title" className="text-base font-bold text-[#102044]">
            {when === 'later' ? 'Запланувати розсилку?' : 'Надіслати розсилку?'}
          </h3>
          <dl className="space-y-1 text-sm text-slate-700">
            <div><dt className="inline text-slate-500">Від бота: </dt><dd className="inline">@{botName}</dd></div>
            <div><dt className="inline text-slate-500">Кому: </dt><dd className="inline">
              {AUDIENCE_LABELS[kind]}{kind !== 'all' ? ` — ${choices.find((c) => c.id === targetId)?.label ?? ''}` : ''}
            </dd></div>
            {when === 'later' ? (
              <div><dt className="inline text-slate-500">Коли: </dt><dd className="inline">{scheduleAt ? kyiv.format(new Date(scheduleAt)) : ''}</dd></div>
            ) : (
              <div><dt className="inline text-slate-500">Отримувачів: </dt><dd className="inline font-bold tabular-nums">{preview?.available ?? 0}</dd></div>
            )}
            {media && <div><dt className="inline text-slate-500">Вкладення: </dt><dd className="inline break-all">{media.fileName}</dd></div>}
            {buttonText.trim() && <div><dt className="inline text-slate-500">Кнопка: </dt><dd className="inline">«{buttonText.trim()}»</dd></div>}
          </dl>
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
            {when === 'later'
              ? 'До цього часу розсилку можна скасувати у списку нижче. Отримувачів порахуємо в момент відправки.'
              : 'Повідомлення не можна відкликати — розсилку можна лише зупинити, уже надіслане лишиться.'}
          </p>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" onClick={() => setConfirming(false)} disabled={pending}
              className="rounded-xl px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50">
              Скасувати
            </button>
            <button type="button" onClick={confirmSend} disabled={pending} autoFocus
              className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
              {pending ? 'Зачекайте…' : when === 'later' ? 'Так, запланувати' : 'Так, надіслати'}
            </button>
          </div>
        </div>
      </dialog>
    </form>
  );
}
