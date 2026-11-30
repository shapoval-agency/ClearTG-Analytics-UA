import { describe, expect, it } from 'vitest';
import { shortError, summarizeDelivery, toRecentEvent, type DeliveryLogInput } from './recent-events';

const at = new Date('2026-11-30T10:00:00Z');
const metaBody = {
  data: [{ event_name: 'Lead', event_id: 'ev_1', user_data: { external_id: ['hash'] } }],
  test_event_code: 'TEST30228',
};
const log = (over: Partial<DeliveryLogInput>): DeliveryLogInput => ({
  platform: 'META', status: 'SENT', requestPayload: metaBody, responseStatus: 200,
  responseBody: { events_received: 1, fbtrace_id: 'AbC123' }, errorMessage: null, deliveredAt: at, ...over,
});

describe('summarizeDelivery', () => {
  it('shows the Meta event name, test code, acceptance and trace id', () => {
    expect(summarizeDelivery(log({}))).toEqual({
      platform: 'META', status: 'SENT', at: '2026-11-30T10:00:00.000Z',
      externalName: 'Lead', testEventCode: 'TEST30228', accepted: 1, traceId: 'AbC123', error: null, dryRun: false,
    });
  });

  it('unwraps dry-run payloads and never claims Meta accepted them', () => {
    const d = summarizeDelivery(log({
      requestPayload: { endpoint: 'https://graph.facebook.com/x/events', body: metaBody },
      responseBody: { dry_run: true },
    }));
    expect(d).toMatchObject({ externalName: 'Lead', dryRun: true, accepted: null, traceId: null });
  });

  it('reads the GA4 event name', () => {
    const d = summarizeDelivery(log({ platform: 'GA4', requestPayload: { events: [{ name: 'tg_subscribe' }] }, responseBody: { status: 204 } }));
    expect(d).toMatchObject({ externalName: 'tg_subscribe', testEventCode: null, accepted: null });
  });

  it('shows a short human error only for failures', () => {
    const failed = summarizeDelivery(log({
      status: 'FAILED',
      responseBody: { error: {} },
      errorMessage: JSON.stringify({ error: { message: '(#100) Invalid parameter', error_user_msg: 'Невірний піксель' } }),
    }));
    expect(failed.error).toBe('Невірний піксель');
    expect(summarizeDelivery(log({ errorMessage: 'ignored' })).error).toBeNull();
  });

  it('survives junk payloads', () => {
    expect(summarizeDelivery(log({ requestPayload: null, responseBody: 'x' }))).toMatchObject({ externalName: null, accepted: null });
  });
});

describe('shortError', () => {
  it('falls back to raw text and trims it', () => {
    expect(shortError('timeout')).toBe('timeout');
    expect(shortError('x'.repeat(500))).toHaveLength(300);
    expect(shortError(null)).toBeNull();
  });
});

describe('toRecentEvent', () => {
  it('keeps only the latest attempt per platform', () => {
    const e = toRecentEvent({
      eventName: 'TG_Subscribe', eventId: 'ev_1', status: 'SENT', createdAt: at,
      deliveryLogs: [
        log({ status: 'SENT' }),
        log({ status: 'FAILED', errorMessage: 'boom' }),
        log({ platform: 'GA4', requestPayload: { events: [{ name: 'tg_subscribe' }] } }),
      ],
    });
    expect(e.deliveries.map((d) => [d.platform, d.status])).toEqual([['META', 'SENT'], ['GA4', 'SENT']]);
    expect(e.eventId).toBe('ev_1');
  });
});
