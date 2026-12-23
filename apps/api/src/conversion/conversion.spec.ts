import { describe, it, expect, vi } from 'vitest';
import { applyClientConsent } from '@cleartg/shared';
import { ConversionService } from './conversion.service';
import { ConversionDeliveryProcessor, isTransientFailure } from './conversion.processor';

const granted = {
  analytics_storage: 'granted', marketing_storage: 'granted', ad_user_data: 'granted',
  ad_personalization: 'granted', meta_allowed: true, google_allowed: true, tiktok_allowed: true, ga4_allowed: true,
};

function servicePrisma(opts: {
  meta?: number; googleAds?: number; ga4?: number; click?: Record<string, unknown> | null; consentByClient?: boolean;
} = {}) {
  const click = opts.click === undefined
    ? { id: 'click_1', gclid: 'g1', fbclid: null, consentSnapshot: granted }
    : opts.click;
  return {
    metaIntegration: { count: vi.fn().mockResolvedValue(opts.meta ?? 0) },
    googleAdsIntegration: { count: vi.fn().mockResolvedValue(opts.googleAds ?? 0) },
    gA4Integration: { count: vi.fn().mockResolvedValue(opts.ga4 ?? 0) },
    tikTokIntegration: { count: vi.fn().mockResolvedValue(0) },
    membershipEvent: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'm1', workspaceId: 'ws', channelId: 'ch', occurredAt: new Date('2026-11-01T10:00:00Z'),
        attribution: click ? { id: 'a1', campaignId: 'k1', clickEvent: click, campaign: { conversionDelayMinutes: 0 } } : null,
        subscriberProfile: { id: 'p1' },
        workspace: { conversionDelayHours: 24 },
      }),
    },
    conversionEvent: {
      create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'conv_1', ...data })),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    clickEvent: { findUnique: vi.fn() },
    workspace: { findUnique: vi.fn().mockResolvedValue({ adConsentByClient: opts.consentByClient ?? false }) },
  };
}

function build(prisma: ReturnType<typeof servicePrisma>) {
  const queue = { add: vi.fn().mockResolvedValue(undefined) };
  return { service: new ConversionService(prisma as never, queue as never), queue };
}

describe('ConversionService (stage 03)', () => {
  it('нічого не створює, якщо жодна рекламна система не підключена', async () => {
    const prisma = servicePrisma();
    const { service, queue } = build(prisma);
    expect(await service.createSubscribeEvent('m1')).toBeNull();
    expect(prisma.conversionEvent.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('S3-02 + S3-09: атрибутована підписка з gclid іде в Google Ads із затримкою кабінету', async () => {
    const prisma = servicePrisma({ googleAds: 1, meta: 1 });
    const { service, queue } = build(prisma);
    const event = await service.createSubscribeEvent('m1');
    expect(event?.status).toBe('PENDING');
    const flags = prisma.conversionEvent.create.mock.calls[0][0].data.eligibilityFlags;
    expect(flags.google_ads.eligible).toBe(true);
    expect(flags.meta.eligible).toBe(false); // Meta підключена, але fbclid немає
    expect(queue.add).toHaveBeenCalledWith('deliver', { conversionEventId: 'conv_1' },
      expect.objectContaining({ delay: 24 * 60 * 60 * 1000, attempts: 4 }));
  });

  it('без згоди в посиланні подія пропускається, з галочкою кабінету — йде в рекламу', async () => {
    const click = { id: 'click_1', gclid: 'g1', fbclid: null, consentSnapshot: null };
    const off = build(servicePrisma({ googleAds: 1, click }));
    expect((await off.service.createSubscribeEvent('m1'))?.status).toBe('SKIPPED_NO_CONSENT');

    const on = build(servicePrisma({ googleAds: 1, click, consentByClient: true }));
    expect((await on.service.createSubscribeEvent('m1'))?.status).toBe('PENDING');
  });

  it('S3-02: підписка без рекламного кліку не відправляється', async () => {
    const prisma = servicePrisma({ googleAds: 1, click: null });
    const { service, queue } = build(prisma);
    const event = await service.createSubscribeEvent('m1');
    expect(event?.status).toBe('SKIPPED_NO_IDENTIFIER');
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('S3-12: «дійшов до Telegram» — лише для виміряного кліку, увімкненої цілі й один раз', async () => {
    const prisma = servicePrisma({ meta: 1 });
    const click = {
      id: 'click_1', workspaceId: 'ws', channelId: 'ch', campaignId: null, fbclid: 'f1',
      consentSnapshot: granted, reachTracked: true, telegramOpenedAt: new Date(),
      workspace: { sendReachEvent: true },
    };
    prisma.clickEvent.findUnique.mockResolvedValue(click);
    const { service, queue } = build(prisma);

    expect((await service.createReachEvent('click_1'))?.eventName).toBe('TG_Reached_Telegram');
    expect(queue.add).toHaveBeenCalledTimes(1);

    prisma.conversionEvent.findFirst.mockResolvedValue({ id: 'existing' });
    expect(await service.createReachEvent('click_1')).toBeNull();

    prisma.conversionEvent.findFirst.mockResolvedValue(null);
    prisma.clickEvent.findUnique.mockResolvedValue({ ...click, reachTracked: false });
    expect(await service.createReachEvent('click_1')).toBeNull();

    prisma.clickEvent.findUnique.mockResolvedValue({ ...click, workspace: { sendReachEvent: false } });
    expect(await service.createReachEvent('click_1')).toBeNull();
  });
});

function processorSetup(
  event: Record<string, unknown>,
  results: Record<string, unknown> = {},
  alreadySent: string[] = [],
) {
  const prisma = {
    conversionEvent: {
      findUnique: vi.fn().mockResolvedValue(event),
      update: vi.fn().mockResolvedValue({}),
    },
    clickEvent: { findUnique: vi.fn().mockResolvedValue(null) },
    conversionDeliveryLog: {
      create: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue(alreadySent.map((platform) => ({ platform }))),
    },
  };
  const sender = (key: string) => ({ sendEvent: vi.fn().mockResolvedValue(results[key] ?? { success: true }) });
  const meta = sender('meta'); const ga4 = sender('ga4'); const ads = sender('google_ads'); const tiktok = sender('tiktok');
  const processor = new ConversionDeliveryProcessor(prisma as never, meta as never, ga4 as never, ads as never, tiktok as never);
  return { processor, prisma, meta, ads };
}

const baseEvent = {
  id: 'conv_1', workspaceId: 'ws', status: 'PENDING', eventName: 'TG_Subscribe', eventTime: new Date(),
  eventId: 'e1', consentSnapshot: granted, clickEventId: null,
  workspace: { skipQuickUnsubscribes: true },
  subscriberProfile: { externalIdHash: 'h', _count: { unsubscribeEvents: 0 } },
  eligibilityFlags: { meta: { eligible: true }, google_ads: { eligible: true }, ga4: { eligible: false }, tiktok: { eligible: false } },
};

describe('ConversionDeliveryProcessor (stage 03)', () => {
  it('S3-10: відсіює підписку, якщо людина вже відписалась', async () => {
    const { processor, prisma, meta } = processorSetup({
      ...baseEvent,
      subscriberProfile: { externalIdHash: 'h', _count: { unsubscribeEvents: 1 } },
    });
    await processor.process({ data: { conversionEventId: 'conv_1' } } as never);
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'SKIPPED_UNSUBSCRIBED' } });
    expect(meta.sendEvent).not.toHaveBeenCalled();
  });

  it('S3-10 вимкнено — відписка не заважає відправці', async () => {
    const { processor, meta } = processorSetup({
      ...baseEvent,
      workspace: { skipQuickUnsubscribes: false },
      subscriberProfile: { externalIdHash: 'h', _count: { unsubscribeEvents: 1 } },
    });
    await processor.process({ data: { conversionEventId: 'conv_1' } } as never);
    expect(meta.sendEvent).toHaveBeenCalled();
  });

  it('«пропущено» не вважається помилкою: успіх в одній системі = SENT', async () => {
    const { processor, prisma } = processorSetup(baseEvent, {
      meta: { success: true },
      google_ads: { success: false, skipped: true, error: 'No action' },
    });
    await processor.process({ data: { conversionEventId: 'conv_1' } } as never);
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'SENT' } });
  });

  it('усі системи пропустили — це не FAILED', async () => {
    const { processor, prisma } = processorSetup(baseEvent, {
      meta: { success: false, skipped: true },
      google_ads: { success: false, skipped: true },
    });
    await processor.process({ data: { conversionEventId: 'conv_1' } } as never);
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'SKIPPED_NO_IDENTIFIER' } });
  });

  it('реальна помилка доставки = FAILED', async () => {
    const { processor, prisma } = processorSetup(baseEvent, {
      meta: { success: false, error: 'bad token' },
      google_ads: { success: false, error: 'denied' },
    });
    await processor.process({ data: { conversionEventId: 'conv_1' } } as never);
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'FAILED' } });
  });

  it('не відправляє подію повторно, якщо вона вже не PENDING', async () => {
    const { processor, meta } = processorSetup({ ...baseEvent, status: 'SENT' });
    await processor.process({ data: { conversionEventId: 'conv_1' } } as never);
    expect(meta.sendEvent).not.toHaveBeenCalled();
  });
});

describe('S3-04: повтор доставки', () => {
  const job = (attemptsMade: number) =>
    ({ data: { conversionEventId: 'conv_1' }, attemptsMade, opts: { attempts: 4 } }) as never;

  it('тимчасовий збій — подія лишається PENDING, а черга повторить', async () => {
    const { processor, prisma } = processorSetup(baseEvent, {
      meta: { success: false, responseStatus: 503, error: 'unavailable' },
      google_ads: { success: false, error: 'network' },
    });
    await expect(processor.process(job(0))).rejects.toThrow('повтор');
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'PENDING' } });
    expect(prisma.conversionDeliveryLog.create).toHaveBeenCalledTimes(2);
  });

  it('остання спроба — FAILED без повтору', async () => {
    const { processor, prisma } = processorSetup(baseEvent, {
      meta: { success: false, responseStatus: 503 },
      google_ads: { success: false, responseStatus: 500 },
    });
    await processor.process(job(3));
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'FAILED' } });
  });

  it('постійна відмова (4xx) не повторюється автоматично', async () => {
    const { processor, prisma } = processorSetup(baseEvent, {
      meta: { success: false, responseStatus: 400, error: 'Invalid token' },
      google_ads: { success: false, responseStatus: 403, error: 'denied' },
    });
    await processor.process(job(0));
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'FAILED' } });
  });

  it('система, що вже прийняла подію, не отримує її вдруге', async () => {
    const { processor, prisma, meta, ads } = processorSetup(baseEvent, { google_ads: { success: true } }, ['META']);
    await processor.process(job(1));
    expect(meta.sendEvent).not.toHaveBeenCalled();
    expect(ads.sendEvent).toHaveBeenCalled();
    expect(prisma.conversionEvent.update).toHaveBeenCalledWith({ where: { id: 'conv_1' }, data: { status: 'SENT' } });
  });

  it('isTransientFailure: мережа, 429 і 5xx — так; 4xx, успіх і пропуск — ні', () => {
    expect(isTransientFailure({ success: false })).toBe(true);
    expect(isTransientFailure({ success: false, responseStatus: 429 })).toBe(true);
    expect(isTransientFailure({ success: false, responseStatus: 502 })).toBe(true);
    expect(isTransientFailure({ success: false, responseStatus: 400 })).toBe(false);
    expect(isTransientFailure({ success: true })).toBe(false);
    expect(isTransientFailure({ success: false, skipped: true })).toBe(false);
  });

  it('ручний повтор переводить FAILED у PENDING і ставить у чергу', async () => {
    const prisma = {
      conversionEvent: {
        findMany: vi.fn().mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const queue = { add: vi.fn().mockResolvedValue(undefined) };
    const service = new ConversionService(prisma as never, queue as never);
    expect(await service.retryFailed('ws')).toEqual({ queued: 2 });
    expect(prisma.conversionEvent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] }, status: 'FAILED' },
      data: { status: 'PENDING' },
    });
    expect(queue.add).toHaveBeenCalledTimes(2);
  });
});

describe('applyClientConsent', () => {
  const unknown = {
    analytics_storage: 'unknown', marketing_storage: 'unknown', ad_user_data: 'unknown', ad_personalization: 'unknown',
    meta_allowed: false, google_allowed: false, tiktok_allowed: false, ga4_allowed: false,
  } as const;

  it('без галочки нічого не змінює', () => {
    expect(applyClientConsent(unknown, false)).toEqual(unknown);
  });

  it('з галочкою невідома згода стає дозволом для всіх систем', () => {
    const c = applyClientConsent(unknown, true);
    expect([c.meta_allowed, c.google_allowed, c.tiktok_allowed, c.ga4_allowed]).toEqual([true, true, true, true]);
    expect(c.source).toBe('workspace_setting');
  });

  it('явну відмову з сайту клієнта галочка не перекриває', () => {
    const c = applyClientConsent({ ...unknown, marketing_storage: 'denied', analytics_storage: 'granted', ga4_allowed: true }, true);
    expect(c.meta_allowed).toBe(false);
    expect(c.google_allowed).toBe(false);
    expect(c.ga4_allowed).toBe(true);
  });
});
