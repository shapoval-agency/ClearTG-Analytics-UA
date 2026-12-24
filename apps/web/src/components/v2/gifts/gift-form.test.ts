import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GIFT_BUTTON, DEFAULT_GIFT_CONSENT, MAX_GIFT_FILE_BYTES, bytesToBase64, defaultPostText, formatFileSize, formatRate,
  validateGiftFile, validateGiftForm, type GiftFormValues,
  SHARED_GIFT_BOT, giftBotHint, giftBotOptions, initialGiftBotId, type GiftBot,
  delayToMinutes, formatSeriesDelay, minutesToDelay, validateSeriesStep,
} from './gift-form';

const base: GiftFormValues = {
  channelId: 'ch1',
  name: 'Чекліст',
  description: '',
  contentUrl: 'https://example.com/file.pdf',
  contentText: '',
  buttonText: DEFAULT_GIFT_BUTTON,
  consentText: DEFAULT_GIFT_CONSENT,
};

describe('validateGiftForm', () => {
  it('accepts link-only and text-only materials', () => {
    expect(validateGiftForm(base)).toBeNull();
    expect(validateGiftForm({ ...base, contentUrl: '', contentText: 'Промокод TG10' })).toBeNull();
  });

  it('requires some material', () => {
    expect(validateGiftForm({ ...base, contentUrl: '', contentText: '  ' })).toMatch(/посилання, текст або файл/);
  });

  it('rejects a link without protocol', () => {
    expect(validateGiftForm({ ...base, contentUrl: 'example.com/file' })).toMatch(/https/);
  });

  it('requires name, channel and consent', () => {
    expect(validateGiftForm({ ...base, name: ' ' })).toMatch(/назву/);
    expect(validateGiftForm({ ...base, channelId: '' })).toMatch(/канал/);
    expect(validateGiftForm({ ...base, consentText: 'коротко' })).toMatch(/10 символів/);
  });
});

describe('helpers', () => {
  it('formats rates', () => {
    expect(formatRate(null)).toBe('—');
    expect(formatRate(0.333)).toBe('33%');
  });

  it('builds the default post text', () => {
    expect(defaultPostText({ name: 'Чекліст', description: 'Для старту' })).toBe('🎁 Чекліст\n\nДля старту');
    expect(defaultPostText({ name: 'Чекліст', description: null })).toBe('🎁 Чекліст');
  });
});

describe('gift file', () => {
  it('counts a chosen file as material', () => {
    const noMaterial = { ...base, contentUrl: '', contentText: '' };
    expect(validateGiftForm(noMaterial)).toMatch(/файл/);
    expect(validateGiftForm(noMaterial, true)).toBeNull();
  });

  it('checks size and dangerous types before upload', () => {
    expect(validateGiftFile({ name: 'guide.pdf', size: 1000 })).toBeNull();
    expect(validateGiftFile({ name: 'big.mp4', size: MAX_GIFT_FILE_BYTES + 1 })).toMatch(/20 МБ/);
    expect(validateGiftFile({ name: 'setup.exe', size: 10 })).toMatch(/Програми/);
    expect(validateGiftFile({ name: 'empty.pdf', size: 0 })).toMatch(/порожній/);
  });

  it('formats sizes', () => {
    expect(formatFileSize(500)).toBe('500 Б');
    expect(formatFileSize(2048)).toBe('2 КБ');
    expect(formatFileSize(3 * 1024 * 1024)).toBe('3 МБ');
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.5 МБ');
  });

  it('encodes bytes to base64 like Node does, including large chunks', () => {
    const bytes = new Uint8Array(512 * 1024).map((_, i) => (i * 31) % 256);
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });
});

describe('S4-02: вибір бота подарунка', () => {
  const bots: GiftBot[] = [
    { id: 'b1', botUsername: 'school_bot', isActive: true },
    { id: 'b2', botUsername: 'old_bot', isActive: false },
  ];

  it('бот клієнта — першим, спільний — останнім, відключений прихований', () => {
    expect(giftBotOptions(bots).map((o) => o.value)).toEqual(['b1', SHARED_GIFT_BOT]);
  });

  it('відключений бот видно, якщо подарунок досі на ньому', () => {
    const opts = giftBotOptions(bots, 'b2');
    expect(opts.map((o) => o.value)).toEqual(['b1', 'b2', SHARED_GIFT_BOT]);
    expect(opts[1].label).toContain('відключено');
  });

  it('новий подарунок — бот клієнта; без нього — спільний', () => {
    expect(initialGiftBotId(bots, undefined, false)).toBe('b1');
    expect(initialGiftBotId([], undefined, false)).toBe(SHARED_GIFT_BOT);
    expect(initialGiftBotId(bots, null, true)).toBe(SHARED_GIFT_BOT);
    expect(initialGiftBotId(bots, 'b2', true)).toBe('b2');
  });

  it('підказки', () => {
    expect(giftBotHint('b1', bots).tone).toBe('info');
    expect(giftBotHint('b2', bots).tone).toBe('warn');
    expect(giftBotHint(SHARED_GIFT_BOT, bots)).toMatchObject({ tone: 'warn' });
    expect(giftBotHint(SHARED_GIFT_BOT, []).text).toContain('підключіть свій бот');
  });
});

describe('S4-05: затримка кроку серії', () => {
  it('переводить одиниці туди й назад', () => {
    expect(delayToMinutes(2, 'days')).toBe(2880);
    expect(minutesToDelay(2880)).toEqual({ value: 2, unit: 'days' });
    expect(minutesToDelay(180)).toEqual({ value: 3, unit: 'hours' });
    expect(minutesToDelay(90)).toEqual({ value: 90, unit: 'minutes' });
    expect(formatSeriesDelay(1440)).toBe('через 1 дн');
  });

  it('перевіряє межі', () => {
    expect(validateSeriesStep(1, 'hours', 'Привіт')).toBeNull();
    expect(validateSeriesStep(0, 'minutes', 'Привіт')).toMatch(/1 хвилина/);
    expect(validateSeriesStep(61, 'days', 'Привіт')).toMatch(/60 днів/);
    expect(validateSeriesStep(1, 'hours', '  ')).toMatch(/текст/);
  });
});
