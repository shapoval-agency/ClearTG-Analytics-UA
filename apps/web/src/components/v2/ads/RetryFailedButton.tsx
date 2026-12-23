'use client';

import { useState, useTransition } from 'react';
import { retryFailedConversionsV2Action } from '@/app/v2/actions';

/** S3-04: ручний повтор подій з помилкою — після того, як виправили підключення. */
export function RetryFailedButton() {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  function retry() {
    setMessage(null);
    startTransition(async () => {
      const res = await retryFailedConversionsV2Action();
      if (res.error) return setMessage({ text: res.error, error: true });
      setMessage({
        text: res.queued > 0
          ? `Поставлено на повтор: ${res.queued}. Результат з’явиться в «Останніх подіях» за хвилину.`
          : 'Подій з помилкою немає.',
        error: false,
      });
    });
  }

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
      <button type="button" disabled={pending} onClick={retry}
        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50">
        {pending ? 'Ставимо на повтор…' : 'Повторити відправку'}
      </button>
      <span className="text-xs text-slate-500">
        Спершу виправте підключення. Збої мережі ми повторюємо самі, до 4 спроб.
      </span>
      {message && <span className={message.error ? 'text-red-700' : 'text-emerald-700'}>{message.text}</span>}
    </div>
  );
}
