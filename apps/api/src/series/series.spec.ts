import { describe, expect, it, vi } from 'vitest';
import { SeriesProcessor } from './series.processor';
import { ClientBotNotRunningError } from '../client-bot/client-bot-runtime.service';

const HOUR = 60;
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

function setup(opts: {
  startedMinutesAgo: number;
  steps: Array<{ id: string; delayMinutes: number; content?: string }>;
  delivered?: string[];
  botStart?: { status: string; optedOutAt: Date | null } | null;
  member?: string | null;
  running?: boolean;
  send?: (text: string) => Promise<void>;
}) {
  const enrollment = {
    id: 'e1',
    botConnectionId: 'b1',
    telegramUserId: '42',
    startedAt: minutesAgo(opts.startedMinutesAgo),
    deliveries: (opts.delivered ?? []).map((stepId) => ({ stepId })),
    leadMagnet: {
      channel: { telegramChatId: '-100' },
      seriesSteps: opts.steps.map((s) => ({ ...s, content: s.content ?? s.id, updatedAt: minutesAgo(100_000) })),
    },
  };
  const prisma = {
    giftSeriesEnrollment: {
      findMany: vi.fn().mockResolvedValue([enrollment]),
      update: vi.fn().mockResolvedValue({}),
    },
    giftSeriesDelivery: { upsert: vi.fn().mockResolvedValue({}) },
    botStartEvent: {
      findUnique: vi.fn().mockResolvedValue(opts.botStart === undefined ? { status: 'ACTIVE', optedOutAt: null } : opts.botStart),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const runtime = {
    isRunning: vi.fn().mockReturnValue(opts.running ?? true),
    sendText: vi.fn().mockImplementation((_b: string, _c: string, text: string) => (opts.send ? opts.send(text) : Promise.resolve())),
  };
  const telegram = { getMemberStatus: vi.fn().mockResolvedValue(opts.member === undefined ? 'member' : opts.member) };
  const processor = new SeriesProcessor(prisma as never, runtime as never, telegram as never, { warn: vi.fn() } as never);
  processor.wait = () => Promise.resolve();
  const lastUpdate = () => prisma.giftSeriesEnrollment.update.mock.calls.at(-1)?.[0];
  return { run: () => processor.process({} as never), prisma, runtime, lastUpdate };
}

describe('SeriesProcessor', () => {
  it('надсилає кроки, час яких настав, і планує наступний', async () => {
    const t = setup({ startedMinutesAgo: 25 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }, { id: 'd1', delayMinutes: 24 * HOUR }, { id: 'd3', delayMinutes: 72 * HOUR }] });
    await t.run();
    expect(t.runtime.sendText.mock.calls.map((c) => c[2])).toEqual(['h1', 'd1']);
    expect(t.prisma.giftSeriesDelivery.upsert).toHaveBeenCalledTimes(2);
    const next = t.lastUpdate().data.nextCheckAt as Date;
    expect(Math.round((next.getTime() - Date.now()) / 3_600_000)).toBe(47);
  });

  it('уже надіслане не повторює; усе пройдено — серія завершена', async () => {
    const t = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], delivered: ['h1'] });
    await t.run();
    expect(t.runtime.sendText).not.toHaveBeenCalled();
    expect(t.lastUpdate().data).toMatchObject({ status: 'DONE' });
  });

  it('відписався від каналу — серія зупиняється і не відновлюється', async () => {
    const t = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], member: 'left' });
    await t.run();
    expect(t.runtime.sendText).not.toHaveBeenCalled();
    expect(t.lastUpdate().data).toMatchObject({ status: 'STOPPED', stopReason: 'left_channel' });
  });

  it('написав /stop або заблокував бота раніше — зупиняється', async () => {
    const a = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], botStart: { status: 'ACTIVE', optedOutAt: new Date() } });
    await a.run();
    expect(a.lastUpdate().data).toMatchObject({ status: 'STOPPED', stopReason: 'opted_out' });
    const b = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], botStart: { status: 'BLOCKED', optedOutAt: null } });
    await b.run();
    expect(b.lastUpdate().data).toMatchObject({ status: 'STOPPED', stopReason: 'blocked_bot' });
  });

  it('заблокував бота під час відправки — позначка в боті й зупинка', async () => {
    const t = setup({
      startedMinutesAgo: 2 * HOUR,
      steps: [{ id: 'h1', delayMinutes: HOUR }],
      send: () => Promise.reject({ error_code: 403, description: 'Forbidden: bot was blocked by the user' }),
    });
    await t.run();
    expect(t.prisma.botStartEvent.updateMany).toHaveBeenCalledWith({
      where: { botConnectionId: 'b1', telegramUserId: '42' },
      data: { status: 'BLOCKED' },
    });
    expect(t.lastUpdate().data).toMatchObject({ status: 'STOPPED', stopReason: 'blocked_bot' });
  });

  it('Telegram не сказав, чи людина в каналі, — надсилаємо', async () => {
    const t = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], member: null });
    await t.run();
    expect(t.runtime.sendText).toHaveBeenCalledTimes(1);
  });

  it('бот не працює — нічого не губимо, глянемо пізніше', async () => {
    const a = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], running: false });
    await a.run();
    expect(a.runtime.sendText).not.toHaveBeenCalled();
    expect(a.lastUpdate().data.status).toBeUndefined();
    const b = setup({ startedMinutesAgo: 2 * HOUR, steps: [{ id: 'h1', delayMinutes: HOUR }], send: () => Promise.reject(new ClientBotNotRunningError('b1')) });
    await b.run();
    expect(b.prisma.giftSeriesDelivery.upsert).not.toHaveBeenCalled();
    expect((b.lastUpdate().data.nextCheckAt as Date).getTime()).toBeGreaterThan(Date.now());
  });

  it('час ще не настав — лише переносить перевірку на час кроку', async () => {
    const t = setup({ startedMinutesAgo: 10, steps: [{ id: 'h1', delayMinutes: HOUR }] });
    await t.run();
    expect(t.runtime.sendText).not.toHaveBeenCalled();
    const next = t.lastUpdate().data.nextCheckAt as Date;
    expect(Math.round((next.getTime() - Date.now()) / 60_000)).toBe(50);
  });
});
