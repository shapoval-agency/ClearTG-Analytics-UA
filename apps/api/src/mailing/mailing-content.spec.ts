import { describe, expect, it } from 'vitest';
import {
  MAILING_FOOTER,
  MAILING_MAX_TEXT,
  buildMailingText,
  classifySendError,
  estimateMailingSeconds,
  parseAudience,
  validateMailingText,
  buildMailingMessage,
  mailingMediaKind,
  mailingName,
  renderMailingHtml,
  validateMailingButton,
  validateMailingMediaMeta,
  validateMailingSchedule,
  visibleMailingText,
} from './mailing-content';

describe('parseAudience', () => {
  it('приймає всі види аудиторії', () => {
    expect(parseAudience({ kind: 'all' })).toEqual({ kind: 'all' });
    expect(parseAudience({ kind: 'link', id: 'cmy1jmw360003pa01' })).toEqual({ kind: 'link', id: 'cmy1jmw360003pa01' });
    expect(parseAudience({ kind: 'gift', id: 'cmy1jmw360003pa01' })?.kind).toBe('gift');
  });

  it('відкидає неправильне', () => {
    expect(parseAudience(null)).toBeNull();
    expect(parseAudience({ kind: 'everyone' })).toBeNull();
    expect(parseAudience({ kind: 'link' })).toBeNull();
    expect(parseAudience({ kind: 'campaign', id: "x'; drop" })).toBeNull();
  });
});

describe('текст розсилки', () => {
  it('рядок відписки — лише якщо клієнт його обрав', () => {
    expect(buildMailingText('  Привіт!  ')).toBe('Привіт!');
    expect(buildMailingText('  Привіт!  ', true)).toBe(`Привіт!\n\n${MAILING_FOOTER}`);
  });

  it('перевіряє довжину', () => {
    expect(validateMailingText('   ')).toMatch(/Напишіть/);
    expect(validateMailingText('x'.repeat(MAILING_MAX_TEXT + 1))).toMatch(/задовгий/);
    expect(validateMailingText('Новий урок уже в каналі')).toBeNull();
  });
});

describe('classifySendError', () => {
  it('429 — почекати й повторити', () => {
    expect(classifySendError({ error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 12 } }))
      .toEqual({ kind: 'retry', afterSec: 12 });
  });

  it('заблокував бота — позначаємо, повторів немає', () => {
    expect(classifySendError({ error_code: 403, description: 'Forbidden: bot was blocked by the user' }).kind).toBe('blocked');
    expect(classifySendError({ error_code: 403, description: 'Forbidden: user is deactivated' }).kind).toBe('blocked');
  });

  it('інше — помилка доставки', () => {
    expect(classifySendError({ error_code: 400, description: 'Bad Request: chat not found' }))
      .toEqual({ kind: 'failed', error: 'Bad Request: chat not found' });
    expect(classifySendError(new Error('socket hang up')).kind).toBe('failed');
  });
});

it('оцінка часу: 10 000 людей ≈ 12 хвилин', () => {
  expect(estimateMailingSeconds(10_000)).toBe(700);
  expect(estimateMailingSeconds(0)).toBe(0);
});

describe('багатші розсилки', () => {
  it('розмітка: жирний, курсив, посилання; теги з тексту екрануються', () => {
    expect(renderMailingHtml('**Знижка** __сьогодні__ [тут](https://t.me/a?x=1&y=2) <script>'))
      .toBe('<b>Знижка</b> <i>сьогодні</i> <a href="https://t.me/a?x=1&amp;y=2">тут</a> &lt;script&gt;');
    expect(renderMailingHtml('2 * 3 = 6, snake_case')).toBe('2 * 3 = 6, snake_case');
    expect(renderMailingHtml('[зло](javascript:alert(1))')).toBe('[зло](javascript:alert(1))');
  });

  it('видимий текст без розмітки — для ліміту підпису', () => {
    expect(visibleMailingText('**A** [b](https://x.y)')).toBe('A b');
  });

  it('кнопка: або обидва поля, або жодного; посилання https або tg', () => {
    expect(validateMailingButton('', '')).toBeNull();
    expect(validateMailingButton('Сайт', 'https://example.com')).toBeNull();
    expect(validateMailingButton('Сайт', '')).toMatch(/посилання/);
    expect(validateMailingButton('', 'https://example.com')).toMatch(/текст/);
    expect(validateMailingButton('Сайт', 'example.com')).toMatch(/https/);
  });

  it('фото — jpg/png/webp до 10 МБ, інакше файлом', () => {
    expect(mailingMediaKind('image/jpeg', 1000)).toBe('photo');
    expect(mailingMediaKind('image/png', 11 * 1024 * 1024)).toBe('document');
    expect(mailingMediaKind('application/pdf', 1000)).toBe('document');
    expect(validateMailingMediaMeta({ fileName: 'a.pdf', sizeBytes: 21 * 1024 * 1024 })).toMatch(/20 МБ/);
  });

  it('розклад: від хвилини до 30 днів', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    expect(validateMailingSchedule(new Date('2026-12-24T12:00:30Z'), now)).toMatch(/хвилину/);
    expect(validateMailingSchedule(new Date('2026-12-24T13:00:00Z'), now)).toBeNull();
    expect(validateMailingSchedule(new Date('2027-02-01T12:00:00Z'), now)).toMatch(/30 днів/);
  });

  it('повідомлення: довгий текст не влазить у підпис, кнопка додається', () => {
    const short = buildMailingMessage({ content: '**Hi**', withUnsubscribe: true, formatted: true, buttonText: 'Go', buttonUrl: 'https://a.b' });
    expect(short).toMatchObject({ text: `<b>Hi</b>\n\n${MAILING_FOOTER}`, parseMode: 'HTML', button: { text: 'Go', url: 'https://a.b' }, fitsCaption: true });
    expect(buildMailingMessage({ content: 'x'.repeat(1100), withUnsubscribe: false, formatted: true }).fitsCaption).toBe(false);
    expect(buildMailingMessage({ content: '**x**', withUnsubscribe: false, formatted: false })).toEqual({ text: '**x**', fitsCaption: true });
  });
});

describe('mailingName', () => {
  it('перший рядок без позначок розмітки', () => {
    expect(mailingName('**Тест розкладу** — [кабінет](https://a.b)\nдругий рядок')).toBe('Тест розкладу — кабінет');
    expect(mailingName('x'.repeat(80))).toHaveLength(60);
    expect(mailingName('****')).toBe('Розсилка');
  });
});
