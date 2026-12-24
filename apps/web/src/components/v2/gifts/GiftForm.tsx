'use client';

import { useRef, useState, useTransition } from 'react';
import { createGiftV2Action, removeGiftFileV2Action, updateGiftV2Action, type GiftFileInfo } from '@/app/v2/actions';
import {
  DEFAULT_GIFT_BUTTON, DEFAULT_GIFT_CONSENT, formatFileSize, giftBotHint, giftBotOptions, initialGiftBotId,
  validateGiftFile, validateGiftForm, type GiftBot, type GiftFormValues,
} from './gift-form';
import { uploadGiftFile } from './gift-upload';

export interface GiftChannel {
  id: string;
  title: string;
}

/**
 * Створення / редагування подарунка (S4-01, S4-03).
 * Матеріал — посилання, текст, файл або разом.
 */
export function GiftForm({
  channels,
  bots = [],
  initialBotId,
  initial,
  initialFile = null,
  giftId,
  onDone,
}: {
  channels: GiftChannel[];
  /** S4-02: боти клієнта цього кабінету. */
  bots?: GiftBot[];
  /** Бот, що зараз видає подарунок (редагування); null — спільний. */
  initialBotId?: string | null;
  initial?: Partial<GiftFormValues>;
  /** Уже завантажений файл (редагування). */
  initialFile?: GiftFileInfo | null;
  /** Є — редагування, нема — створення. */
  giftId?: string;
  /** `warning` — подарунок збережено, але щось пішло не так (наприклад, файл не завантажився). */
  onDone?: (botLink: string | null, warning?: string) => void;
}) {
  const [values, setValues] = useState<GiftFormValues>({
    channelId: initial?.channelId ?? channels[0]?.id ?? '',
    name: initial?.name ?? '',
    description: initial?.description ?? '',
    contentUrl: initial?.contentUrl ?? '',
    contentText: initial?.contentText ?? '',
    buttonText: initial?.buttonText ?? DEFAULT_GIFT_BUTTON,
    consentText: initial?.consentText ?? DEFAULT_GIFT_CONSENT,
  });
  const [botId, setBotId] = useState(() => initialGiftBotId(bots, initialBotId, Boolean(giftId)));
  const botOptions = giftBotOptions(bots, initialBotId ?? null);
  const botHint = giftBotHint(botId, bots);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [keepExisting, setKeepExisting] = useState(Boolean(initialFile));
  const [progress, setProgress] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const hasFile = Boolean(file) || keepExisting;

  function pickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0] ?? null;
    if (!picked) return;
    const problem = validateGiftFile(picked);
    if (problem) {
      setError(problem);
      e.target.value = '';
      return;
    }
    setError(null);
    setFile(picked);
  }

  function clearFile() {
    setFile(null);
    setKeepExisting(false);
    if (fileInput.current) fileInput.current.value = '';
  }

  async function upload(id: string, f: File) {
    setProgress(0);
    const problem = await uploadGiftFile(id, f, setProgress);
    setProgress(null);
    return problem;
  }

  const set = (key: keyof GiftFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setValues((prev) => ({ ...prev, [key]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateGiftForm(values, hasFile);
    if (problem) return setError(problem);
    setError(null);
    const onlyFile = !values.contentUrl.trim() && !values.contentText.trim();
    startTransition(async () => {
      if (giftId) {
        const { channelId: _channelId, ...rest } = values;
        // Новий файл замінює старий, тож спершу він — інакше API не дасть прибрати останній матеріал.
        if (file) {
          const uploadError = await upload(giftId, file);
          if (uploadError) return setError(uploadError);
        }
        const res = await updateGiftV2Action(giftId, { ...rest, botConnectionId: botId || null });
        if (res.error) return setError(res.error);
        if (initialFile && !file && !keepExisting) {
          const removed = await removeGiftFileV2Action(giftId);
          if (removed.error) return setError(removed.error);
        }
        onDone?.(null);
      } else {
        const res = await createGiftV2Action({ ...values, withFile: Boolean(file), botConnectionId: botId || null });
        if (res.error || !res.id) return setError(res.error ?? 'Не вдалося створити подарунок');
        if (!file) return onDone?.(res.botLink);
        const uploadError = await upload(res.id, file);
        if (uploadError) {
          return onDone?.(res.botLink, `Подарунок створено, але файл не завантажився: ${uploadError} Відкрийте «Змінити» в картці подарунка й завантажте файл ще раз.`);
        }
        // Подарунок лише з файлом створюється вимкненим, поки файл не дійде.
        if (onlyFile) {
          const activated = await updateGiftV2Action(res.id, { isActive: true });
          if (activated.error) return onDone?.(res.botLink, `Файл завантажено, але подарунок не увімкнувся: ${activated.error}`);
        }
        onDone?.(res.botLink);
      }
    });
  }

  const field = 'w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100';
  const label = 'mb-1 block text-sm font-bold text-[#102044]';
  const id = (name: string) => `gift-${giftId ?? 'new'}-${name}`;

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {!giftId && channels.length > 1 && (
        <div>
          <label htmlFor={id('channel')} className={label}>Канал</label>
          <select id={id('channel')} className={field} value={values.channelId} onChange={set('channelId')}>
            {channels.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
          <p className="mt-1 text-xs text-slate-500">Подарунок отримають лише підписники цього каналу.</p>
        </div>
      )}

      <div>
        <label htmlFor={id('bot')} className={label}>Хто видає подарунок</label>
        <select id={id('bot')} className={field} value={botId} onChange={(e) => setBotId(e.target.value)}>
          {botOptions.map((o) => <option key={o.value || 'shared'} value={o.value}>{o.label}</option>)}
        </select>
        <p className={`mt-1 text-xs ${botHint.tone === 'warn' ? 'text-amber-700' : 'text-slate-500'}`}>{botHint.text}</p>
        {giftId && botId !== (initialBotId ?? '') && (
          <p className="mt-1 text-xs text-amber-700">
            Посилання для кнопки зміниться. Уже опубліковані кнопки ведуть на старого бота — опублікуйте пост заново.
          </p>
        )}
      </div>

      <div>
        <label htmlFor={id('name')} className={label}>Назва подарунка</label>
        <input id={id('name')} className={field} value={values.name} onChange={set('name')} placeholder="Чекліст запуску реклами" maxLength={120} />
      </div>

      <div>
        <label htmlFor={id('description')} className={label}>
          Опис <span className="font-normal text-slate-400">(необов’язково)</span>
        </label>
        <textarea id={id('description')} rows={2} className={field} value={values.description} onChange={set('description')}
          placeholder="Що людина отримає і чим це корисно" maxLength={1000} />
      </div>

      <fieldset className="rounded-xl border border-slate-200 p-3.5">
        <legend className="px-1 text-sm font-bold text-[#102044]">Матеріал — посилання, текст, файл або разом</legend>
        <div className="space-y-3">
          <div>
            <label htmlFor={id('url')} className="mb-1 block text-sm text-slate-700">Посилання</label>
            <input id={id('url')} type="url" inputMode="url" className={field} value={values.contentUrl} onChange={set('contentUrl')}
              placeholder="https://drive.google.com/…" />
          </div>
          <div>
            <label htmlFor={id('text')} className="mb-1 block text-sm text-slate-700">Текст</label>
            <textarea id={id('text')} rows={3} className={field} value={values.contentText} onChange={set('contentText')}
              placeholder="Наприклад, промокод або інструкція" maxLength={3500} />
          </div>
          <div>
            <label htmlFor={id('file')} className="mb-1 block text-sm text-slate-700">Файл</label>
            {(file || keepExisting) ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
                <span className="min-w-0 basis-full break-words font-medium text-slate-800 sm:basis-0 sm:flex-1">
                  📎 {file ? file.name : initialFile?.fileName}
                  <span className="ml-1 font-normal text-slate-500">
                    · {formatFileSize(file ? file.size : initialFile?.sizeBytes ?? 0)}
                  </span>
                </span>
                <button type="button" onClick={() => fileInput.current?.click()} disabled={pending}
                  className="rounded-lg px-2 py-1 text-slate-600 hover:bg-white disabled:opacity-50">
                  Замінити
                </button>
                <button type="button" onClick={clearFile} disabled={pending}
                  className="rounded-lg px-2 py-1 text-slate-600 hover:bg-white disabled:opacity-50">
                  Прибрати
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => fileInput.current?.click()} disabled={pending}
                className="w-full rounded-xl border border-dashed border-slate-300 px-3.5 py-3 text-sm text-slate-600 hover:border-brand-400 hover:text-brand-700 disabled:opacity-50">
                Обрати файл — PDF, документ, архів, відео до 20 МБ
              </button>
            )}
            <input ref={fileInput} id={id('file')} type="file" className="sr-only" onChange={pickFile} tabIndex={-1} />
            {initialFile && !keepExisting && !file && (
              <p className="mt-1 text-xs text-amber-700">Файл «{initialFile.fileName}» буде прибрано після збереження.</p>
            )}
          </div>
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={id('button')} className={label}>Напис на кнопці</label>
          <input id={id('button')} className={field} value={values.buttonText} onChange={set('buttonText')} maxLength={40} />
        </div>
      </div>

      <div>
        <label htmlFor={id('consent')} className={label}>Що бот скаже перед видачею</label>
        <textarea id={id('consent')} rows={2} className={field} value={values.consentText} onChange={set('consentText')} maxLength={1000} />
        <p className="mt-1 text-xs text-slate-500">Натискання «Отримати» в боті вважається згодою з цим текстом.</p>
      </div>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

      {progress !== null && (
        <div role="status" aria-live="polite">
          <p className="mb-1 text-sm text-slate-600">Завантажуємо файл… {Math.round(progress * 100)}%</p>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        </div>
      )}

      <button type="submit" disabled={pending}
        className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
        {progress !== null ? 'Завантажуємо файл…' : pending ? 'Зберігаємо…' : giftId ? 'Зберегти зміни' : 'Створити подарунок'}
      </button>
    </form>
  );
}
