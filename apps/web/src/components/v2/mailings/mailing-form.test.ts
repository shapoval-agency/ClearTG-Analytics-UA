import { describe, expect, it } from 'vitest';
import { MAILING_MAX_TEXT, audienceChoices, formatDuration, mailingProgress, validateMailing, type MailingOptions } from './mailing-form';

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
