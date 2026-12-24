import { describe, expect, it, vi } from 'vitest';
import { MailingProcessor } from './mailing.processor';
import { MailingService } from './mailing.service';
import { ClientBotNotRunningError } from '../client-bot/client-bot-runtime.service';
import { MAILING_FOOTER } from './mailing-content';

type Recipient = { id: string; telegramUserId: string; status: string };

function processorSetup(opts: {
  recipients: string[];
  send?: (chatId: string) => Promise<string | null | void>;
  status?: string;
  withUnsubscribe?: boolean;
  scheduledAt?: Date;
  mediaId?: string;
  media?: { telegramFileId: string | null; telegramFileBot: string | null };
  startScheduled?: () => Promise<string>;
}) {
  const recipients: Recipient[] = opts.recipients.map((u, i) => ({ id: `r${i}`, telegramUserId: u, status: 'PENDING' }));
  const mailing = {
    id: 'm1', botConnectionId: 'b1', content: 'Новий урок', withUnsubscribe: opts.withUnsubscribe ?? false,
    status: opts.status ?? 'SENDING', scheduledAt: opts.scheduledAt ?? null, mediaId: opts.mediaId ?? null, formatted: false,
  };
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
    botMailingMedia: {
      findUnique: vi.fn().mockImplementation(({ select }: { select: Record<string, boolean> }) => Promise.resolve(select.data
        ? { data: Buffer.from('img') }
        : { id: 'md1', fileName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 3, ...(opts.media ?? { telegramFileId: null, telegramFileBot: null }) })),
      update: vi.fn().mockResolvedValue({}),
    },
    $transaction: vi.fn().mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const runtime = { sendRich: vi.fn().mockImplementation((_b: string, chatId: string) => (opts.send ? opts.send(chatId) : Promise.resolve(null))) };
  const logger = { warn: vi.fn(), error: vi.fn(), log: vi.fn() };
  const mailings = {
    startScheduled: vi.fn().mockImplementation(async () => {
      const result = opts.startScheduled ? await opts.startScheduled() : 'started';
      if (result === 'started') mailing.status = 'SENDING';
      return result;
    }),
  };
  const processor = new MailingProcessor(prisma as never, runtime as never, logger as never, mailings as never);
  const waits: number[] = [];
  processor.wait = (ms: number) => { waits.push(ms); return Promise.resolve(); };
  const job = { data: { mailingId: 'm1' }, moveToDelayed: vi.fn().mockResolvedValue(undefined) };
  const run = () => processor.process(job as never, 'tok');
  return { run, prisma, runtime, recipients, mailing, counters, waits, job, mailings };
}

describe('MailingProcessor', () => {
  it('рядок відписки додається, лише якщо його обрали', async () => {
    const t = processorSetup({ recipients: ['1'], withUnsubscribe: true });
    await t.run();
    expect(t.runtime.sendRich).toHaveBeenCalledWith('b1', '1', expect.objectContaining({ text: `Новий урок\n\n${MAILING_FOOTER}` }));
  });

  it('надсилає всім через бота клієнта з паузою між повідомленнями', async () => {
    const t = processorSetup({ recipients: ['1', '2', '3'] });
    await t.run();
    expect(t.runtime.sendRich).toHaveBeenCalledTimes(3);
    expect(t.runtime.sendRich).toHaveBeenCalledWith('b1', '1', expect.objectContaining({ text: 'Новий урок' }));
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
    expect(t.runtime.sendRich).toHaveBeenCalledTimes(2);
    expect(t.waits[0]).toBe(7000);
    expect(t.counters.sentCount).toBe(1);
  });

  it('бот перестав працювати — розсилка зупиняється з поясненням', async () => {
    const t = processorSetup({ recipients: ['1', '2'], send: () => Promise.reject(new ClientBotNotRunningError('b1')) });
    await t.run();
    expect(t.runtime.sendRich).toHaveBeenCalledTimes(1);
    expect(t.mailing.status).toBe('FAILED');
  });

  it('скасовану розсилку не продовжує', async () => {
    const t = processorSetup({ recipients: ['1'], status: 'CANCELLED' });
    await t.run();
    expect(t.runtime.sendRich).not.toHaveBeenCalled();
  });

  it('запланована, час ще не настав — повертається в чергу на свій час', async () => {
    const at = new Date(Date.now() + 3_600_000);
    const t = processorSetup({ recipients: ['1'], status: 'SCHEDULED', scheduledAt: at });
    await expect(t.run()).rejects.toThrow();
    expect(t.job.moveToDelayed).toHaveBeenCalledWith(at.getTime(), 'tok');
    expect(t.mailings.startScheduled).not.toHaveBeenCalled();
    expect(t.runtime.sendRich).not.toHaveBeenCalled();
  });

  it('запланована, час настав — рахує аудиторію і надсилає', async () => {
    const t = processorSetup({ recipients: ['1', '2'], status: 'SCHEDULED', scheduledAt: new Date(Date.now() - 1000) });
    await t.run();
    expect(t.mailings.startScheduled).toHaveBeenCalledWith('m1');
    expect(t.runtime.sendRich).toHaveBeenCalledTimes(2);
    expect(t.mailing.status).toBe('SENT');
  });

  it('запланована, але бот ще шле іншу розсилку — пробує через хвилину', async () => {
    const t = processorSetup({ recipients: ['1'], status: 'SCHEDULED', scheduledAt: new Date(Date.now() - 1000), startScheduled: async () => 'busy' });
    const before = Date.now();
    await expect(t.run()).rejects.toThrow();
    const at = t.job.moveToDelayed.mock.calls[0][0] as number;
    expect(at - before).toBeGreaterThanOrEqual(59_000);
    expect(t.runtime.sendRich).not.toHaveBeenCalled();
  });

  it('картинка: першій людині — байтами, далі — за file_id, який дав Telegram', async () => {
    const t = processorSetup({ recipients: ['1', '2'], mediaId: 'md1', send: async () => 'FILE1' });
    await t.run();
    const first = t.runtime.sendRich.mock.calls[0][2];
    const second = t.runtime.sendRich.mock.calls[1][2];
    expect(first.media).toMatchObject({ kind: 'photo', fileName: 'a.jpg' });
    expect(Buffer.isBuffer(first.media.data)).toBe(true);
    expect(second.media).toMatchObject({ fileId: 'FILE1', data: undefined });
    expect(t.prisma.botMailingMedia.update).toHaveBeenCalledWith({
      where: { id: 'md1' }, data: { telegramFileId: 'FILE1', telegramFileBot: 'b1' },
    });
  });

  it('картинка вже була в цього бота — байти з бази не читає', async () => {
    const t = processorSetup({ recipients: ['1'], mediaId: 'md1', media: { telegramFileId: 'OLD', telegramFileBot: 'b1' } });
    await t.run();
    expect(t.runtime.sendRich.mock.calls[0][2].media).toMatchObject({ fileId: 'OLD' });
    expect(t.prisma.botMailingMedia.findUnique).toHaveBeenCalledTimes(1);
  });

  it('після перезапуску продовжує лише з тих, кому ще не надсилали', async () => {
    const t = processorSetup({ recipients: ['1', '2', '3'] });
    t.recipients[0].status = 'SENT';
    await t.run();
    expect(t.runtime.sendRich.mock.calls.map((c) => c[1])).toEqual(['2', '3']);
  });
});

describe('MailingService', () => {
  function serviceSetup(opts: { running?: boolean; starters?: string[]; busy?: boolean; telegramId?: string | null; sendError?: unknown } = {}) {
    const prisma = {
      telegramBotConnection: { findFirst: vi.fn().mockResolvedValue({ id: 'b1', botUsername: 'school_bot', isActive: true }) },
      user: { findUnique: vi.fn().mockResolvedValue({ telegramId: opts.telegramId === undefined ? '777' : opts.telegramId }) },
      botMailingMedia: { findFirst: vi.fn().mockResolvedValue(null), findUnique: vi.fn(), update: vi.fn() },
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
    const runtime = {
      isRunning: vi.fn().mockReturnValue(opts.running ?? true),
      sendRich: vi.fn().mockImplementation(() => (opts.sendError ? Promise.reject(opts.sendError) : Promise.resolve(null))),
    };
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new MailingService(prisma as never, audit as never, runtime as never, queue as never);
    return { service, prisma, queue, runtime };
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

  it('запланована: без отримувачів зараз, у черзі з затримкою до свого часу', async () => {
    const t = serviceSetup();
    const at = new Date(Date.now() + 2 * 3_600_000);
    const m = await t.service.create('ws1', 'u1', { ...input, scheduledAt: at.toISOString() });
    expect(m).toMatchObject({ status: 'SCHEDULED', formatted: true });
    expect(t.prisma.botMailingRecipient.createMany).not.toHaveBeenCalled();
    const [, , opts] = t.queue.add.mock.calls[0];
    expect(opts.jobId).toBe('m1');
    expect(opts.delay).toBeGreaterThan(2 * 3_600_000 - 5000);
  });

  it('розклад у минулому чи без кнопкового посилання — помилка', async () => {
    const t = serviceSetup();
    await expect(t.service.create('ws1', 'u1', { ...input, scheduledAt: new Date(Date.now() - 1000).toISOString() })).rejects.toThrow(/хвилину/);
    await expect(t.service.create('ws1', 'u1', { ...input, buttonText: 'Купити' })).rejects.toThrow(/посилання/);
  });

  it('тест собі: надсилає на Telegram власника кабінету', async () => {
    const t = serviceSetup();
    await t.service.sendTest('ws1', 'u1', { botConnectionId: 'b1', content: '**Привіт**', buttonText: 'Сайт', buttonUrl: 'https://example.com' });
    expect(t.runtime.sendRich).toHaveBeenCalledWith('b1', '777', expect.objectContaining({
      text: '<b>Привіт</b>', parseMode: 'HTML', button: { text: 'Сайт', url: 'https://example.com' },
    }));
  });

  it('тест собі: без прив’язаного Telegram або без «Старт» у боті — зрозуміла помилка', async () => {
    await expect(serviceSetup({ telegramId: null }).service.sendTest('ws1', 'u1', { botConnectionId: 'b1', content: 'x' }))
      .rejects.toThrow(/не прив'язаний/);
    await expect(serviceSetup({ sendError: { error_code: 400, description: 'Bad Request: chat not found' } })
      .service.sendTest('ws1', 'u1', { botConnectionId: 'b1', content: 'x' })).rejects.toThrow(/Старт/);
  });
});

describe('MailingService.startScheduled', () => {
  function setup(opts: { running?: boolean; busy?: boolean; starters?: string[]; status?: string } = {}) {
    const mailing = { id: 'm1', workspaceId: 'ws1', botConnectionId: 'b1', status: opts.status ?? 'SCHEDULED', audience: { kind: 'all' } };
    const tx = {
      botMailing: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      botMailingRecipient: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    const prisma = {
      botMailing: {
        findUnique: vi.fn().mockResolvedValue(mailing),
        findFirst: vi.fn().mockResolvedValue(opts.busy ? { id: 'other' } : null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      telegramBotConnection: { findUnique: vi.fn().mockResolvedValue({ id: 'b1', isActive: true }) },
      botStartEvent: { findMany: vi.fn().mockResolvedValue((opts.starters ?? ['1', '2']).map((telegramUserId) => ({ telegramUserId }))) },
      $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const runtime = { isRunning: vi.fn().mockReturnValue(opts.running ?? true) };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new MailingService(prisma as never, audit as never, runtime as never, { add: vi.fn() } as never);
    return { service, prisma, tx };
  }

  it('рахує аудиторію в момент відправки і переводить у SENDING', async () => {
    const t = setup();
    await expect(t.service.startScheduled('m1')).resolves.toBe('started');
    expect(t.tx.botMailing.updateMany).toHaveBeenCalledWith({
      where: { id: 'm1', status: 'SCHEDULED' }, data: { status: 'SENDING', totalCount: 2 },
    });
    expect(t.tx.botMailingRecipient.createMany.mock.calls[0][0].data).toHaveLength(2);
  });

  it('інша розсилка ще йде — busy; бот не працює чи нікому — FAILED з поясненням; скасовану не чіпає', async () => {
    await expect(setup({ busy: true }).service.startScheduled('m1')).resolves.toBe('busy');
    const down = setup({ running: false });
    await expect(down.service.startScheduled('m1')).resolves.toBe('failed');
    expect(down.prisma.botMailing.updateMany.mock.calls[0][0].data.error).toMatch(/бот не працював/);
    await expect(setup({ starters: [] }).service.startScheduled('m1')).resolves.toBe('failed');
    await expect(setup({ status: 'CANCELLED' }).service.startScheduled('m1')).resolves.toBe('skip');
  });
});
