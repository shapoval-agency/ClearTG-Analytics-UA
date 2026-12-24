import { describe, expect, it } from 'vitest';
import {
  MAILING_FOOTER,
  MAILING_MAX_TEXT,
  buildMailingText,
  classifySendError,
  estimateMailingSeconds,
  parseAudience,
  validateMailingText,
} from './mailing-content';

describe('parseAudience', () => {
  it('приймає всі види аудиторії', () => {
    expect(parseAudience({ kind: 'all' })).toEqual({ kind: 'all' });
    expect(parseAudience({ kind: 'link', id: 'cmy1jmw360003pa01' })).toEqual({ kind: 'link', id: 'cmy1jmw360003pa01' });
    expect(parseAudience({ kind: 'gift', id: 'cmy1jmw360003pa01' })?.kind).toBe('gift');
  });

  it('відкидає неправильне', () => {
    expect(parseAudience(null)).toBeNull();
    expect(parseAudience({ kind: 'everyone' })).toBeNull();
    expect(parseAudience({ kind: 'link' })).toBeNull();
    expect(parseAudience({ kind: 'campaign', id: "x'; drop" })).toBeNull();
  });
});

describe('текст розсилки', () => {
  it('рядок відписки — лише якщо клієнт його обрав', () => {
    expect(buildMailingText('  Привіт!  ')).toBe('Привіт!');
    expect(buildMailingText('  Привіт!  ', true)).toBe(`Привіт!\n\n${MAILING_FOOTER}`);
  });

  it('перевіряє довжину', () => {
    expect(validateMailingText('   ')).toMatch(/Напишіть/);
    expect(validateMailingText('x'.repeat(MAILING_MAX_TEXT + 1))).toMatch(/задовгий/);
    expect(validateMailingText('Новий урок уже в каналі')).toBeNull();
  });
});

describe('classifySendError', () => {
  it('429 — почекати й повторити', () => {
    expect(classifySendError({ error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 12 } }))
      .toEqual({ kind: 'retry', afterSec: 12 });
  });

  it('заблокував бота — позначаємо, повторів немає', () => {
    expect(classifySendError({ error_code: 403, description: 'Forbidden: bot was blocked by the user' }).kind).toBe('blocked');
    expect(classifySendError({ error_code: 403, description: 'Forbidden: user is deactivated' }).kind).toBe('blocked');
  });

  it('інше — помилка доставки', () => {
    expect(classifySendError({ error_code: 400, description: 'Bad Request: chat not found' }))
      .toEqual({ kind: 'failed', error: 'Bad Request: chat not found' });
    expect(classifySendError(new Error('socket hang up')).kind).toBe('failed');
  });
});

it('оцінка часу: 10 000 людей ≈ 12 хвилин', () => {
  expect(estimateMailingSeconds(10_000)).toBe(700);
  expect(estimateMailingSeconds(0)).toBe(0);
});
