import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GIFT_BUTTON, DEFAULT_GIFT_CONSENT, MAX_GIFT_FILE_BYTES, bytesToBase64, defaultPostText, formatFileSize, formatRate,
  validateGiftFile, validateGiftForm, type GiftFormValues,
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
