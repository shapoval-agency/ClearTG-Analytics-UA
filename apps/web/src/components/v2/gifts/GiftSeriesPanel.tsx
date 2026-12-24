'use client';

import { useEffect, useState, useTransition } from 'react';
import { giftSeriesV2Action, removeSeriesStepV2Action, saveSeriesStepV2Action, type GiftSeries } from '@/app/v2/actions';
import {
  DELAY_UNIT_LABELS, SERIES_MAX_STEPS, SERIES_MAX_TEXT, delayToMinutes, formatSeriesDelay, minutesToDelay, validateSeriesStep,
  type DelayUnit,
} from './gift-form';

type Draft = { id?: string; value: string; unit: DelayUnit; content: string };
const emptyDraft = (): Draft => ({ value: '1', unit: 'days', content: '' });

/**
 * S4-05/S4-06: повідомлення, які бот клієнта сам надішле після подарунка.
 * Затримка рахується від моменту, коли людина забрала подарунок.
 */
export function GiftSeriesPanel({ giftId }: { giftId: string }) {
  const [series, setSeries] = useState<GiftSeries | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function load() {
    startTransition(async () => {
      const res = await giftSeriesV2Action(giftId);
      if (res.error) return setError(res.error);
      setSeries(res.series);
    });
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [giftId]);

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const value = Number(draft.value.replace(',', '.'));
    const problem = validateSeriesStep(value, draft.unit, draft.content);
    if (problem) return setError(problem);
    setError(null);
    startTransition(async () => {
      const res = await saveSeriesStepV2Action(giftId, { id: draft.id, delayMinutes: delayToMinutes(value, draft.unit), content: draft.content });
      if (res.error) return setError(res.error);
      setDraft(null);
      const fresh = await giftSeriesV2Action(giftId);
      if (fresh.series) setSeries(fresh.series);
    });
  }

  function remove(stepId: string) {
    setError(null);
    startTransition(async () => {
      const res = await removeSeriesStepV2Action(giftId, stepId);
      if (res.error) return setError(res.error);
      const fresh = await giftSeriesV2Action(giftId);
      if (fresh.series) setSeries(fresh.series);
    });
  }

  if (!series) {
    return <p className="text-sm text-slate-500">{error ?? 'Завантажуємо…'}</p>;
  }

  if (!series.viaClientBot) {
    return (
      <p className="text-sm text-amber-800">
        Серія надсилається лише через вашого бота. Відкрийте «Змінити» і в полі «Хто видає подарунок» оберіть свого бота.
      </p>
    );
  }

  const field = 'rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100';
  const p = series.people;

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        Після того як людина забере подарунок, ваш бот сам надішле ці повідомлення. Серія зупиняється, якщо людина відписалась від каналу,
        заблокувала бота або написала /stop. Два подарунки — дві окремі серії.
      </p>

      <dl className="grid grid-cols-3 gap-3 rounded-xl bg-slate-50 p-3">
        <div><dt className="text-xs text-slate-500">Зараз у серії</dt><dd className="text-lg font-bold tabular-nums">{p.active}</dd></div>
        <div><dt className="text-xs text-slate-500">Пройшли всю</dt><dd className="text-lg font-bold tabular-nums">{p.done}</dd></div>
        <div><dt className="text-xs text-slate-500">Зупинились</dt><dd className="text-lg font-bold tabular-nums">{p.stopped}</dd></div>
      </dl>
      {p.stoppedBy.length > 0 && (
        <p className="text-xs text-slate-500">Чому зупинились: {p.stoppedBy.map((r) => `${r.reason} — ${r.count}`).join(', ')}.</p>
      )}

      {series.steps.length === 0 && !draft && <p className="text-sm text-slate-500">Повідомлень у серії ще немає.</p>}

      <ol className="space-y-2">
        {series.steps.map((s, i) => (
          <li key={s.id} className="rounded-xl border border-slate-200 p-3">
            {draft?.id === s.id ? null : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-[#102044]">{i + 1}. {formatSeriesDelay(s.delayMinutes)} після подарунка</p>
                  <div className="flex gap-1">
                    <button type="button" disabled={pending} onClick={() => { const d = minutesToDelay(s.delayMinutes); setError(null); setDraft({ id: s.id, value: String(d.value), unit: d.unit, content: s.content }); }}
                      className="rounded-lg px-2 py-1 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50">Змінити</button>
                    <button type="button" disabled={pending} onClick={() => remove(s.id)}
                      className="rounded-lg px-2 py-1 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50">Видалити</button>
                  </div>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{s.content}</p>
                <p className="mt-1 text-xs text-slate-500">Надіслано: {s.sent}{s.failed > 0 ? ` · не доставлено: ${s.failed}` : ''}</p>
              </>
            )}
          </li>
        ))}
      </ol>

      {draft ? (
        <form onSubmit={save} className="space-y-2 rounded-xl border border-brand-200 p-3" noValidate>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor={`delay-${giftId}`} className="font-bold text-[#102044]">Через</label>
            <input id={`delay-${giftId}`} inputMode="numeric" className={`${field} w-20`} value={draft.value}
              onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
            <select aria-label="Одиниця" className={field} value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value as DelayUnit })}>
              {(Object.keys(DELAY_UNIT_LABELS) as DelayUnit[]).map((u) => <option key={u} value={u}>{DELAY_UNIT_LABELS[u]}</option>)}
            </select>
            <span className="text-slate-500">після того, як людина забрала подарунок</span>
          </div>
          <textarea aria-label="Текст повідомлення" rows={4} maxLength={SERIES_MAX_TEXT} className={`${field} w-full`} value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })} placeholder="Як вам чекліст? Ось наступний крок…" />
          {draft.id && (
            <p className="text-xs text-slate-500">Хто вже отримав це повідомлення, другий раз його не отримає. Решта отримає нову версію.</p>
          )}
          <div className="flex gap-2">
            <button type="submit" disabled={pending}
              className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50">
              {pending ? 'Зберігаємо…' : 'Зберегти'}
            </button>
            <button type="button" onClick={() => { setDraft(null); setError(null); }} className="rounded-xl px-3 py-2 text-sm text-slate-600 hover:bg-slate-50">
              Скасувати
            </button>
          </div>
        </form>
      ) : series.steps.length < SERIES_MAX_STEPS ? (
        <button type="button" onClick={() => { setError(null); setDraft(emptyDraft()); }} disabled={pending}
          className="rounded-xl border border-dashed border-slate-300 px-4 py-2 text-sm text-slate-600 hover:border-brand-400 hover:text-brand-700 disabled:opacity-50">
          + Додати повідомлення
        </button>
      ) : (
        <p className="text-xs text-slate-500">У серії може бути до {SERIES_MAX_STEPS} повідомлень.</p>
      )}

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}
