import { describe, expect, it } from 'vitest';
import { formatDelay, seriesPlan, seriesStopReason, validateSeriesStep } from './series-content';

const t0 = new Date('2026-12-24T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const step = (id: string, delayMinutes: number, updatedMinutes = -1000) => ({ id, delayMinutes, updatedAt: at(updatedMinutes) });

describe('seriesPlan', () => {
  const steps = [step('day', 1440), step('hour', 60), step('3days', 4320)];

  it('надсилає кроки, чий час настав, по черзі затримки', () => {
    const plan = seriesPlan(t0, steps, new Set(), at(1500));
    expect(plan.due.map((s) => s.id)).toEqual(['hour', 'day']);
    expect(plan.finished).toBe(false);
  });

  it('надіслане не повторює; усе надіслано — серія завершена', () => {
    expect(seriesPlan(t0, steps, new Set(['hour']), at(61)).due).toEqual([]);
    expect(seriesPlan(t0, steps, new Set(['hour', 'day', '3days']), at(5000)).finished).toBe(true);
  });

  it('крок, доданий після свого часу для людини, їй не приходить', () => {
    const added = [step('late', 60, 500)];
    const plan = seriesPlan(t0, added, new Set(), at(600));
    expect(plan.due).toEqual([]);
    expect(plan.finished).toBe(true);
  });

  it('змінений текст майбутнього кроку приходить у новій версії', () => {
    const edited = [step('day', 1440, 300)];
    expect(seriesPlan(t0, edited, new Set(), at(1441)).due.map((s) => s.id)).toEqual(['day']);
  });

  it('крок, збережений за хвилину до свого часу, все одно приходить', () => {
    expect(seriesPlan(t0, [step('h', 60, 59)], new Set(), at(61)).due).toHaveLength(1);
  });

  it('без кроків серія одразу завершена', () => {
    expect(seriesPlan(t0, [], new Set(), at(1)).finished).toBe(true);
  });
});

describe('seriesStopReason', () => {
  const active = { status: 'ACTIVE', optedOutAt: null };
  it('зупиняє, якщо заблокував бота, написав /stop або відписався від каналу', () => {
    expect(seriesStopReason({ botStart: { status: 'BLOCKED', optedOutAt: null }, memberStatus: 'member' })).toBe('blocked_bot');
    expect(seriesStopReason({ botStart: null, memberStatus: 'member' })).toBe('blocked_bot');
    expect(seriesStopReason({ botStart: { status: 'ACTIVE', optedOutAt: new Date() }, memberStatus: 'member' })).toBe('opted_out');
    expect(seriesStopReason({ botStart: active, memberStatus: 'left' })).toBe('left_channel');
    expect(seriesStopReason({ botStart: active, memberStatus: 'kicked' })).toBe('left_channel');
  });

  it('не зупиняє, якщо все гаразд або Telegram не відповів', () => {
    expect(seriesStopReason({ botStart: active, memberStatus: 'member' })).toBeNull();
    expect(seriesStopReason({ botStart: active, memberStatus: 'administrator' })).toBeNull();
    expect(seriesStopReason({ botStart: active, memberStatus: null })).toBeNull();
  });
});

describe('validateSeriesStep', () => {
  it('перевіряє затримку й текст', () => {
    expect(validateSeriesStep({ delayMinutes: 60, content: 'Привіт' })).toBeNull();
    expect(validateSeriesStep({ delayMinutes: 0, content: 'x' })).toMatch(/1 хвилина/);
    expect(validateSeriesStep({ delayMinutes: 1.5, content: 'x' })).toMatch(/1 хвилина/);
    expect(validateSeriesStep({ delayMinutes: 60 * 24 * 61, content: 'x' })).toMatch(/60 днів/);
    expect(validateSeriesStep({ delayMinutes: 60, content: ' ' })).toMatch(/текст/);
  });
});

it('formatDelay', () => {
  expect(formatDelay(30)).toBe('через 30 хв');
  expect(formatDelay(120)).toBe('через 2 год');
  expect(formatDelay(4320)).toBe('через 3 дн');
});
