import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const startMock = vi.fn();
const handlers = new Map<string, (ctx: unknown) => Promise<void>>();
vi.mock('grammy', () => {
  class GrammyError extends Error {
    constructor(public error_code: number, public description: string) {
      super(`Call to 'getUpdates' failed! (${error_code}: ${description})`);
    }
  }
  class InputFile {
    constructor(public data: unknown, public name: string) {}
  }
  class Bot {
    api = { sendDocument: vi.fn().mockResolvedValue({ document: { file_id: 'CLIENT_FILE' } }) };
    command(name: string, fn: (ctx: unknown) => Promise<void>) { handlers.set(`command:${name}`, fn); }
    callbackQuery(_re: RegExp, fn: (ctx: unknown) => Promise<void>) { handlers.set('callback', fn); }
    on() {}
    catch() {}
    start(opts: unknown) { return startMock(opts); }
    stop() { return Promise.resolve(); }
  }
  return { Bot, GrammyError, InputFile };
});

import { GrammyError } from 'grammy';
import { ClientBotRuntimeService } from './client-bot-runtime.service';

function build() {
  const prisma = {
    telegramBotConnection: {
      update: vi.fn().mockResolvedValue({ workspaceId: 'ws', botUsername: 'cleartg_test_bot' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn(),
    },
  };
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const telegram = { getBot: vi.fn().mockReturnValue(null) };
  const runtime = new ClientBotRuntimeService(prisma as never, { decrypt: (v: string) => v } as never, logger as never, telegram as never, {} as never, {} as never);
  return { runtime, prisma, logger };
}

const conflict = () => new (GrammyError as unknown as new (c: number, d: string) => Error)(409, 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running');

describe('ClientBotRuntimeService start failures', () => {
  beforeEach(() => { vi.useFakeTimers(); startMock.mockReset(); });
  afterEach(() => vi.useRealTimers());

  it('409 під час деплою не вимикає бота, а повторює старт і відновлюється', async () => {
    const { runtime, prisma, logger } = build();
    startMock.mockRejectedValueOnce(conflict()).mockImplementationOnce((opts: { onStart: () => void }) => {
      opts.onStart();
      return new Promise(() => {});
    });

    await runtime.startBot('conn_1', 'token');
    await vi.runOnlyPendingTimersAsync();

    expect(prisma.telegramBotConnection.update).not.toHaveBeenCalled(); // не вимкнули
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Повтор через 5 с'), 'ClientBot');
    expect(startMock).toHaveBeenCalledTimes(2);
    expect(prisma.telegramBotConnection.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { isActive: true, lastError: null, lastErrorAt: null },
    }));
  });

  it('відкликаний токен (401) вимикає бота одразу, без повторів', async () => {
    const { runtime, prisma } = build();
    startMock.mockRejectedValueOnce(new (GrammyError as unknown as new (c: number, d: string) => Error)(401, 'Unauthorized'));

    await runtime.startBot('conn_1', 'token');
    await vi.runOnlyPendingTimersAsync();

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(prisma.telegramBotConnection.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ isActive: false }),
    }));
  });

  it('після вичерпання повторів бот вимикається з поясненням', async () => {
    const { runtime, prisma } = build();
    startMock.mockRejectedValue(conflict());

    await runtime.startBot('conn_1', 'token');
    for (let i = 0; i < 8; i++) await vi.runOnlyPendingTimersAsync();

    expect(startMock).toHaveBeenCalledTimes(7); // 1 + 6 повторів
    expect(prisma.telegramBotConnection.update).toHaveBeenCalledTimes(1);
  });

  it('зупинка скасовує заплановані повтори', async () => {
    const { runtime } = build();
    startMock.mockRejectedValue(conflict());
    await runtime.startBot('conn_1', 'token');
    await vi.advanceTimersByTimeAsync(0);
    await runtime.stopBot('conn_1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(startMock).toHaveBeenCalledTimes(1);
  });
});

describe('ClientBotRuntimeService — токен зі старим ключем', () => {
  it('не розшифровується → бот вимикається з поясненням, старт не намагається', async () => {
    const prisma = {
      telegramBotConnection: {
        findMany: vi.fn().mockResolvedValue([{ id: 'conn_1', isActive: true, tokenEnc: 'old', lastError: null }]),
        update: vi.fn().mockResolvedValue({ workspaceId: 'ws', botUsername: 'cleartg_test_bot' }),
        updateMany: vi.fn(),
      },
    };
    const crypto = { decrypt: () => { throw new Error('Unsupported state or unable to authenticate data'); } };
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = new ClientBotRuntimeService(prisma as never, crypto as never, logger as never, { getBot: () => null } as never, {} as never, {} as never);
    startMock.mockReset();

    await runtime.onModuleInit();

    expect(startMock).not.toHaveBeenCalled();
    expect(prisma.telegramBotConnection.update).toHaveBeenCalledWith({
      where: { id: 'conn_1' },
      data: expect.objectContaining({ isActive: false, lastError: expect.stringContaining('TOKEN_UNREADABLE') }),
    });
  });
});

describe('S4-02: подарунок через бота клієнта', () => {
  function setup() {
    handlers.clear();
    startMock.mockReset();
    startMock.mockReturnValue(new Promise(() => undefined));
    const prisma = {
      telegramBotConnection: {
        findUnique: vi.fn().mockResolvedValue({ id: 'conn1', workspaceId: 'ws1' }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      botStartEvent: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      clickEvent: { findFirst: vi.fn() },
      subscriberProfile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const leadMagnet = {
      handleStart: vi.fn().mockResolvedValue({ text: 'intro', keyboard: [[{ text: '✅ Отримати', callback_data: 'lm_claim:abc12345' }]] }),
      handleClaim: vi.fn().mockResolvedValue({ text: 'ось матеріал', fileGiftId: 'gift1' }),
      sendGiftFile: vi.fn().mockResolvedValue(undefined),
    };
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const runtime = new ClientBotRuntimeService(
      prisma as never, { decrypt: (v: string) => v } as never, logger as never, {} as never, {} as never, leadMagnet as never,
    );
    return { runtime, prisma, leadMagnet };
  }
  const ctx = (extra: Record<string, unknown>) => ({
    from: { id: 42, username: 'ivan' },
    chat: { id: 42 },
    reply: vi.fn().mockResolvedValue(undefined),
    answerCallbackQuery: vi.fn().mockResolvedValue(undefined),
    ...extra,
  });

  it('/start lm_<slug> показує подарунок і записує людину як «прийшла по подарунок»', async () => {
    const { runtime, prisma, leadMagnet } = setup();
    await runtime.startBot('conn1', 'token');
    const c = ctx({ match: 'lm_abc12345' });
    await handlers.get('command:start')!(c);
    expect(leadMagnet.handleStart).toHaveBeenCalledWith('42', 'abc12345', { workspaceId: 'ws1' });
    expect(c.reply).toHaveBeenCalledWith('intro', expect.objectContaining({ reply_markup: expect.anything() }));
    expect(prisma.botStartEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ botConnectionId: 'conn1', telegramUserId: '42', clickEventId: null, viaGift: true }),
    });
  });

  it('«Отримати» видає матеріал і файл через цього ж бота', async () => {
    const { runtime, leadMagnet } = setup();
    await runtime.startBot('conn1', 'token');
    const c = ctx({ callbackQuery: { data: 'lm_claim:abc12345' } });
    await handlers.get('callback')!(c);
    expect(leadMagnet.handleClaim).toHaveBeenCalledWith('42', 'abc12345', { workspaceId: 'ws1', botConnectionId: 'conn1' });
    expect(c.reply).toHaveBeenCalledWith('ось матеріал', undefined);
    expect(leadMagnet.sendGiftFile).toHaveBeenCalledWith(42, 'gift1', expect.objectContaining({ botKey: 'conn1' }));
  });

  it('/stop відписує лише в межах кабінету цього бота і від розсилок цього бота', async () => {
    const { runtime, prisma } = setup();
    await runtime.startBot('conn1', 'token');
    const c = ctx({});
    await handlers.get('command:stop')!(c);
    expect(prisma.botStartEvent.updateMany).toHaveBeenCalledWith({
      where: { botConnectionId: 'conn1', telegramUserId: '42' },
      data: { optedOutAt: expect.any(Date) },
    });
    expect(prisma.subscriberProfile.updateMany).toHaveBeenCalledWith({
      where: { telegramUserId: '42', workspaceId: 'ws1' },
      data: { botOptedOut: true },
    });
  });
});

describe('S4-07: повторний /start', () => {
  it('за посиланням після подарунка — стає переходом за посиланням і знімає відписку', async () => {
    handlers.clear();
    startMock.mockReset();
    startMock.mockReturnValue(new Promise(() => undefined));
    const prisma = {
      telegramBotConnection: { findUnique: vi.fn().mockResolvedValue({ id: 'conn1', workspaceId: 'ws1' }), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      botStartEvent: {
        findUnique: vi.fn().mockResolvedValue({ id: 'bse1', viaGift: true, clickEventId: null }),
        create: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
      },
      clickEvent: { findFirst: vi.fn().mockResolvedValue({ id: 'click1' }) },
    };
    const runtime = new ClientBotRuntimeService(prisma as never, { decrypt: (v: string) => v } as never,
      { log: vi.fn(), warn: vi.fn(), error: vi.fn() } as never, {} as never, {} as never, {} as never);
    await runtime.startBot('conn1', 'token');
    const c = { from: { id: 42 }, chat: { id: 42 }, match: 'click_click1', reply: vi.fn() };
    await handlers.get('command:start')!(c);
    expect(prisma.botStartEvent.update).toHaveBeenCalledWith({
      where: { id: 'bse1' },
      data: expect.objectContaining({ status: 'ACTIVE', optedOutAt: null, viaGift: false, clickEventId: 'click1' }),
    });
  });
});
