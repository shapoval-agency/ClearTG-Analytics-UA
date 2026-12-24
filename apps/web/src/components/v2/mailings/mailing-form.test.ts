import { describe, expect, it } from 'vitest';
import {
  MAILING_MAX_TEXT, applyFormat, audienceChoices, formatBytes, formatDuration, mailingProgress, toLocalInput, validateButton,
  validateMailing, validateSchedule, visibleText, type MailingOptions,
} from './mailing-form';

const options: MailingOptions = {
  bots: [{ id: 'b1', botUsername: 'school_bot' }],
  links: [
    { id: 'l1', name: 'Блогер', slug: 'abc', botConnectionId: 'b1' },
    { id: 'l2', name: null, slug: 'xyz', botConnectionId: 'b2' },
  ],
  campaigns: [{ id: 'c1', name: 'Зима' }],
  gifts: [{ id: 'g1', name: 'Чеклист', botConnectionId: 'b1' }],
};

describe('audienceChoices', () => {
  it('посилання — лише ті, що ведуть у цього бота', () => {
    expect(audienceChoices('link', 'b1', options)).toEqual([{ id: 'l1', label: 'Блогер' }]);
    expect(audienceChoices('link', 'b2', options)).toEqual([{ id: 'l2', label: '/xyz' }]);
  });

  it('для «усім» другого вибору немає', () => {
    expect(audienceChoices('all', 'b1', options)).toEqual([]);
    expect(audienceChoices('gift', 'b1', options)).toEqual([{ id: 'g1', label: 'Чеклист' }]);
  });
});

describe('validateMailing', () => {
  const ok = { botId: 'b1', kind: 'all' as const, targetId: '', content: 'Привіт' };
  it('пропускає правильне', () => expect(validateMailing(ok)).toBeNull());
  it('ловить помилки', () => {
    expect(validateMailing({ ...ok, botId: '' })).toMatch(/бота/);
    expect(validateMailing({ ...ok, kind: 'gift' })).toMatch(/кому/);
    expect(validateMailing({ ...ok, content: '  ' })).toMatch(/текст/);
    expect(validateMailing({ ...ok, content: 'x'.repeat(MAILING_MAX_TEXT + 1) })).toMatch(/задовгий/);
  });
});

it('formatDuration', () => {
  expect(formatDuration(20)).toBe('менше хвилини');
  expect(formatDuration(700)).toBe('≈ 12 хв');
  expect(formatDuration(7200)).toBe('≈ 2 год');
  expect(formatDuration(4000)).toBe('≈ 1 год 7 хв');
});

it('mailingProgress', () => {
  expect(mailingProgress({ totalCount: 0, sentCount: 0, failedCount: 0, blockedCount: 0 })).toBe(0);
  expect(mailingProgress({ totalCount: 10, sentCount: 6, failedCount: 1, blockedCount: 1 })).toBe(0.8);
});

describe('багатші розсилки', () => {
  it('applyFormat обгортає виділене і ставить виділення всередину', () => {
    expect(applyFormat('Знижка сьогодні', 0, 6, 'bold')).toEqual({ text: '**Знижка** сьогодні', selStart: 2, selEnd: 8 });
    expect(applyFormat('ab', 1, 1, 'italic')).toEqual({ text: 'a____b', selStart: 3, selEnd: 3 });
    const link = applyFormat('тут', 0, 3, 'link');
    expect(link.text).toBe('[тут](https://)');
    expect(link.text.slice(link.selStart, link.selEnd)).toBe('https://');
  });

  it('visibleText прибирає розмітку', () => {
    expect(visibleText('**A** [b](https://x.y) __c__')).toBe('A b c');
  });

  it('validateButton: обидва поля або жодного', () => {
    expect(validateButton('', '')).toBeNull();
    expect(validateButton('Сайт', 'https://example.com')).toBeNull();
    expect(validateButton('Сайт', '')).toMatch(/посилання/);
    expect(validateButton('Сайт', 'example.com')).toMatch(/https/);
  });

  it('validateSchedule: від хвилини до 30 днів', () => {
    const now = new Date(2026, 11, 24, 12, 0);
    expect(validateSchedule('', now)).toMatch(/Оберіть/);
    expect(validateSchedule(toLocalInput(new Date(2026, 11, 24, 12, 0)), now)).toMatch(/хвилину/);
    expect(validateSchedule(toLocalInput(new Date(2026, 11, 24, 18, 30)), now)).toBeNull();
    expect(validateSchedule(toLocalInput(new Date(2027, 1, 1, 12, 0)), now)).toMatch(/30 днів/);
  });

  it('formatBytes', () => {
    expect(formatBytes(2048)).toBe('2 КБ');
    expect(formatBytes(3.5 * 1024 * 1024)).toBe('3,5 МБ');
  });
});
