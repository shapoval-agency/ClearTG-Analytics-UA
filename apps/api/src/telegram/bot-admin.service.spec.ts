import { describe, expect, it } from 'vitest';
import { buildDigestImportantChange, classifyDigestSendError, digestDetailsPath, isDigestDue } from './bot-admin.service';

describe('isDigestDue', () => {
  const base = {
    enabled: true,
    frequency: 'DAILY' as const,
    hour: 9,
    lastSentAt: null,
  };

  it('враховує київський час і не відправляє раніше обраної години', () => {
    expect(isDigestDue(base, new Date('2026-11-02T06:55:00.000Z'))).toBe(false);
    expect(isDigestDue(base, new Date('2026-11-02T07:05:00.000Z'))).toBe(true);
  });

  it('не дублює звіт у той самий київський день', () => {
    expect(isDigestDue(
      { ...base, lastSentAt: new Date('2026-11-02T07:05:00.000Z') },
      new Date('2026-11-02T12:05:00.000Z'),
    )).toBe(false);
  });

  it('режим будніх днів пропускає суботу й неділю', () => {
    expect(isDigestDue(
      { ...base, frequency: 'WEEKDAYS' },
      new Date('2026-11-07T08:05:00.000Z'),
    )).toBe(false);
  });
});

describe('buildDigestImportantChange', () => {
  it('ставить зростання unknown вище за інші сигнали', () => {
    expect(buildDigestImportantChange({
      subscriptions: 10,
      previousSubscriptions: 10,
      unsubscribes: 8,
      previousUnsubscribes: 2,
      unknownShare: 0.4,
      previousUnknownShare: 0.1,
    })).toContain('невідомих джерел');
  });

  it('повідомляє, коли різких змін немає', () => {
    expect(buildDigestImportantChange({
      subscriptions: 4,
      previousSubscriptions: 4,
      unsubscribes: 1,
      previousUnsubscribes: 1,
      unknownShare: 0,
      previousUnknownShare: 0,
    })).toBe('різких змін не виявлено');
  });
});

describe('classifyDigestSendError', () => {
  it('403 від Telegram — бот заблокований', () => {
    expect(classifyDigestSendError({ error_code: 403, description: 'Forbidden: bot was blocked by the user' })).toBe('BOT_BLOCKED');
  });
  it('400 chat not found — чат не знайдено', () => {
    expect(classifyDigestSendError({ error_code: 400, description: 'Bad Request: chat not found' })).toBe('CHAT_NOT_FOUND');
  });
  it('інше — загальна помилка', () => {
    expect(classifyDigestSendError(new Error('network'))).toBe('SEND_FAILED');
    expect(classifyDigestSendError(null)).toBe('SEND_FAILED');
  });
});

describe('digestDetailsPath', () => {
  it('зведення про один канал відкриває «Звіти» на цьому каналі', () => {
    expect(digestDetailsPath(['ch_1'])).toBe('/v2/reports?period=7d&channelId=ch_1');
  });

  it('для кількох каналів лишає «Усі канали»', () => {
    expect(digestDetailsPath(['ch_1', 'ch_2'])).toBe('/v2/reports?period=7d');
  });
});
