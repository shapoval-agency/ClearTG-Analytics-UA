import { describe, expect, it, vi } from 'vitest';
import { MailingProcessor } from './mailing.processor';
import { MailingService } from './mailing.service';
import { ClientBotNotRunningError } from '../client-bot/client-bot-runtime.service';
import { MAILING_FOOTER } from './mailing-content';

type Recipient = { id: string; telegramUserId: string; status: string };

function processorSetup(opts: { recipients: string[]; send?: (chatId: string) => Promise<void>; status?: string; withUnsubscribe?: boolean }) {
  const recipients: Recipient[] = opts.recipients.map((u, i) => ({ id: `r${i}`, telegramUserId: u, status: 'PENDING' }));
  const mailing = { id: 'm1', botConnectionId: 'b1', content: 'Новий урок', withUnsubscribe: opts.withUnsubscribe ?? false, status: opts.status ?? 'SENDING' };
  const counters = { sentCount: 0, failedCount: 0, blockedCount: 0 };
  const prisma = {
    botMailing: {
      findUnique: vi.fn().mockImplementation(() => Promise.resolve(mailing)),
      update: vi.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        for (const key of Object.keys(counters) as Array<keyof typeof counters>) {
          if (data[key]) counters[key] += 1;
        }
        if (typeof data.status === 'string') mailing.status = data.status;
        return Promise.resolve(mailing);
      }),
      updateMany: vi.fn().mockImplementation(({ data }: { data: { status: string } }) => {
        mailing.status = data.status;
        return Promise.resolve({ count: 1 });
      }),
    },
    botMailingRecipient: {
      findMany: vi.fn().mockImplementation(() => Promise.resolve(recipients.filter((r) => r.status === 'PENDING'))),
      update: vi.fn().mockImplementation(({ where, data }: { where: { id: string }; data: { status: string } }) => {
        recipients.find((r) => r.id === where.id)!.status = data.status;
        return Promise.resolve({});
      }),
    },
    botStartEvent: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $transaction: vi.fn().mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const runtime = { sendText: vi.fn().mockImplementation((_b: string, chatId: string) => (opts.send ? opts.send(chatId) : Promise.resolve())) };
  const logger = { warn: vi.fn(), error: vi.fn(), log: vi.fn() };
  const processor = new MailingProcessor(prisma as never, runtime as never, logger as never);
  const waits: number[] = [];
  processor.wait = (ms: number) => { waits.push(ms); return Promise.resolve(); };
  const run = () => processor.process({ data: { mailingId: 'm1' } } as never);
  return { run, prisma, runtime, recipients, mailing, counters, waits };
}

describe('MailingProcessor', () => {
  it('рядок відписки додається, лише якщо його обрали', async () => {
    const t = processorSetup({ recipients: ['1'], withUnsubscribe: true });
    await t.run();
    expect(t.runtime.sendText).toHaveBeenCalledWith('b1', '1', `Новий урок\n\n${MAILING_FOOTER}`);
  });

  it('надсилає всім через бота клієнта з паузою між повідомленнями', async () => {
    const t = processorSetup({ recipients: ['1', '2', '3'] });
    await t.run();
    expect(t.runtime.sendText).toHaveBeenCalledTimes(3);
    expect(t.runtime.sendText).toHaveBeenCalledWith('b1', '1', 'Новий урок');
    expect(t.counters.sentCount).toBe(3);
    expect(t.waits).toEqual([70, 70, 70]);
    expect(t.mailing.status).toBe('SENT');
  });

  it('заблокував бота — позначка BLOCKED і більше не пишемо', async () => {
    const t = processorSetup({
      recipients: ['1', '2'],
      send: (chatId) => (chatId === '2'
        ? Promise.reject({ error_code: 403, description: 'Forbidden: bot was blocked by the user' })
        : Promise.resolve()),
    });
    await t.run();
    expect(t.counters).toMatchObject({ sentCount: 1, blockedCount: 1 });
    expect(t.prisma.botStartEvent.updateMany).toHaveBeenCalledWith({
      where: { botConnectionId: 'b1', telegramUserId: '2' },
      data: { status: 'BLOCKED' },
    });
  });

  it('429 — чекає, скільки просить Telegram, і повторює тій самій людині', async () => {
    let calls = 0;
    const t = processorSetup({
      recipients: ['1'],
      send: () => (++calls === 1 ? Promise.reject({ error_code: 429, parameters: { retry_after: 7 } }) : Promise.resolve()),
    });
    await t.run();
    expect(t.runtime.sendText).toHaveBeenCalledTimes(2);
    expect(t.waits[0]).toBe(7000);
    expect(t.counters.sentCount).toBe(1);
  });

  it('бот перестав працювати — розсилка зупиняється з поясненням', async () => {
    const t = processorSetup({ recipients: ['1', '2'], send: () => Promise.reject(new ClientBotNotRunningError('b1')) });
    await t.run();
    expect(t.runtime.sendText).toHaveBeenCalledTimes(1);
    expect(t.mailing.status).toBe('FAILED');
  });

  it('скасовану розсилку не продовжує', async () => {
    const t = processorSetup({ recipients: ['1'], status: 'CANCELLED' });
    await t.run();
    expect(t.runtime.sendText).not.toHaveBeenCalled();
  });

  it('після перезапуску продовжує лише з тих, кому ще не надсилали', async () => {
    const t = processorSetup({ recipients: ['1', '2', '3'] });
    t.recipients[0].status = 'SENT';
    await t.run();
    expect(t.runtime.sendText.mock.calls.map((c) => c[1])).toEqual(['2', '3']);
  });
});

describe('MailingService', () => {
  function serviceSetup(opts: { running?: boolean; starters?: string[]; busy?: boolean } = {}) {
    const prisma = {
      telegramBotConnection: { findFirst: vi.fn().mockResolvedValue({ id: 'b1', botUsername: 'school_bot', isActive: true }) },
      botMailing: {
        findFirst: vi.fn().mockResolvedValue(opts.busy ? { id: 'old' } : null),
        create: vi.fn().mockImplementation(({ data }: { data: object }) => Promise.resolve({ id: 'm1', ...data })),
      },
      botMailingRecipient: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      botStartEvent: {
        findMany: vi.fn().mockResolvedValue((opts.starters ?? ['1', '2']).map((telegramUserId) => ({ telegramUserId }))),
        count: vi.fn().mockResolvedValue(2),
      },
      leadMagnetClaim: { findMany: vi.fn().mockResolvedValue([{ telegramUserId: '2' }]) },
    };
    const runtime = { isRunning: vi.fn().mockReturnValue(opts.running ?? true) };
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new MailingService(prisma as never, audit as never, runtime as never, queue as never);
    return { service, prisma, queue };
  }
  const input = { botConnectionId: 'b1', content: 'Привіт', audience: { kind: 'all' } };

  it('ставить у чергу і пише лише активним, не відписаним людям цього бота', async () => {
    const t = serviceSetup();
    const m = await t.service.create('ws1', 'u1', input);
    expect(m).toMatchObject({ totalCount: 2, botConnectionId: 'b1' });
    expect(t.prisma.botStartEvent.findMany).toHaveBeenCalledWith({
      where: { workspaceId: 'ws1', botConnectionId: 'b1', status: 'ACTIVE', optedOutAt: null },
      select: { telegramUserId: true },
    });
    expect(t.queue.add).toHaveBeenCalledWith('send', { mailingId: 'm1' }, expect.objectContaining({ jobId: 'm1' }));
  });

  it('аудиторія «забрали подарунок» — лише ті з них, хто запускав бота', async () => {
    const t = serviceSetup();
    await t.service.create('ws1', 'u1', { ...input, audience: { kind: 'gift', id: 'cmy1jmw360003pa01' } });
    expect(t.prisma.botStartEvent.findMany.mock.calls[0][0].where).toMatchObject({ telegramUserId: { in: ['2'] } });
  });

  it('не запускає, якщо бот не працює, вже шле іншу розсилку або нікому писати', async () => {
    await expect(serviceSetup({ running: false }).service.create('ws1', 'u1', input)).rejects.toThrow(/не працює/);
    await expect(serviceSetup({ busy: true }).service.create('ws1', 'u1', input)).rejects.toThrow(/попередню/);
    await expect(serviceSetup({ starters: [] }).service.create('ws1', 'u1', input)).rejects.toThrow(/Немає кому/);
    await expect(serviceSetup().service.create('ws1', 'u1', { ...input, audience: { kind: 'x' } })).rejects.toThrow(/кому надсилати/);
  });
});
