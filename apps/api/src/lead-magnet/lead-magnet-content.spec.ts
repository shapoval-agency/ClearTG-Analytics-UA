import { describe, expect, it } from 'vitest';
import {
  aggregateClaimsBySource,
  claimCallbackData,
  claimSourceLabel,
  giftBotLink,
  giftDeliveryText,
  giftIntroText,
  parseClaimCallback,
  GIFT_FILE_CHUNK_BYTES,
  MAX_GIFT_FILE_BYTES,
  giftFileChunkCount,
  sanitizeGiftFileName,
  validateGiftFileMeta,
} from './lead-magnet-content';

describe('claim callback', () => {
  it('round-trips the slug and stays within Telegram 64-byte limit', () => {
    const data = claimCallbackData('abc123XYZ0');
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    expect(parseClaimCallback(data)).toBe('abc123XYZ0');
  });

  it('rejects foreign or malformed callbacks', () => {
    expect(parseClaimCallback('menu:channels')).toBeNull();
    expect(parseClaimCallback('lm_claim:')).toBeNull();
    expect(parseClaimCallback('lm_claim:bad slug!')).toBeNull();
    expect(parseClaimCallback(undefined)).toBeNull();
  });
});

describe('gift texts', () => {
  const gift = { name: 'Чекліст', consentText: 'Отримуючи матеріал, ви погоджуєтесь на повідомлення від бота.' };

  it('builds the bot deep link', () => {
    expect(giftBotLink('cleartg_bot', 'abc')).toBe('https://t.me/cleartg_bot?start=lm_abc');
  });

  it('intro mentions the gift and the claim button', () => {
    const text = giftIntroText(gift);
    expect(text).toContain('Чекліст');
    expect(text).toContain('«Отримати»');
  });

  it('delivers text and link together', () => {
    const text = giftDeliveryText({ ...gift, contentText: 'Промокод: TG10', contentUrl: 'https://example.com/a.pdf' });
    expect(text).toContain('Промокод: TG10');
    expect(text).toContain('https://example.com/a.pdf');
  });

  it('never sends an empty delivery', () => {
    expect(giftDeliveryText(gift)).toContain('Матеріал ще не додано');
  });

  it('marks a repeated claim', () => {
    expect(giftDeliveryText({ ...gift, contentUrl: 'https://x.y' }, true)).toContain('вже отримали');
  });
});

describe('claimSourceLabel', () => {
  it('prefers link, then campaign, then attribution type', () => {
    expect(claimSourceLabel({ hasProfile: true, trackingLinkName: 'FB відео', campaignName: 'Літо' })).toBe('FB відео');
    expect(claimSourceLabel({ hasProfile: true, campaignName: 'Літо' })).toBe('Літо');
    expect(claimSourceLabel({ hasProfile: true, attributionType: 'ORGANIC' })).toBe('Органіка');
    expect(claimSourceLabel({ hasProfile: true, attributionType: 'UNKNOWN' })).toBe('Джерело не визначене');
    expect(claimSourceLabel({ hasProfile: false })).toBe('Підписались до підключення бота');
  });
});

describe('aggregateClaimsBySource', () => {
  it('counts subscribers, claims and caps the rate at 100%', () => {
    const rows = aggregateClaimsBySource(['FB', 'FB', 'FB', 'Органіка'], ['FB', 'Органіка', 'Органіка', 'Старі']);
    const fb = rows.find((r) => r.source === 'FB')!;
    expect(fb).toMatchObject({ subscribers: 3, claims: 1 });
    expect(fb.claimRate).toBeCloseTo(1 / 3);
    expect(rows.find((r) => r.source === 'Органіка')!.claimRate).toBe(1);
    expect(rows.find((r) => r.source === 'Старі')!.claimRate).toBeNull();
  });

  it('sorts by claims first', () => {
    const rows = aggregateClaimsBySource(['A', 'A'], ['B', 'B', 'A']);
    expect(rows.map((r) => r.source)).toEqual(['B', 'A']);
  });
});

describe('gift file (S4-03)', () => {
  it('mentions the file in the delivery text instead of "not added"', () => {
    const text = giftDeliveryText({ name: 'Гайд', consentText: 'Згода на повідомлення', hasFile: true });
    expect(text).toContain('Файл');
    expect(text).not.toContain('не додано');
  });

  it('validates size, type and dangerous extensions', () => {
    const ok = { fileName: 'guide.pdf', mimeType: 'application/pdf', sizeBytes: 1000 };
    expect(validateGiftFileMeta(ok)).toBeNull();
    expect(validateGiftFileMeta({ ...ok, sizeBytes: 0 })).toMatch(/порожній/);
    expect(validateGiftFileMeta({ ...ok, sizeBytes: MAX_GIFT_FILE_BYTES + 1 })).toMatch(/20 МБ/);
    expect(validateGiftFileMeta({ ...ok, fileName: 'setup.EXE' })).toMatch(/Програми/);
    expect(validateGiftFileMeta({ ...ok, mimeType: 'nonsense' })).toMatch(/тип/);
  });

  it('cleans file names', () => {
    expect(sanitizeGiftFileName('C:\\Users\\me\\Гайд "старт".pdf')).toBe('Гайд старт.pdf');
    expect(sanitizeGiftFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeGiftFileName('')).toBe('file');
    const long = sanitizeGiftFileName(`${'a'.repeat(200)}.pdf`);
    expect(long).toHaveLength(120);
    expect(long.endsWith('.pdf')).toBe(true);
  });

  it('counts chunks', () => {
    expect(giftFileChunkCount(1)).toBe(1);
    expect(giftFileChunkCount(GIFT_FILE_CHUNK_BYTES)).toBe(1);
    expect(giftFileChunkCount(GIFT_FILE_CHUNK_BYTES + 1)).toBe(2);
  });
});
