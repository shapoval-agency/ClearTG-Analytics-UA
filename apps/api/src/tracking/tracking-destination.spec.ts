import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeDestination, telegramHandle } from './tracking-destination';
import { renderTrackingPreviewPage } from './tracking-html';

const channel = { title: 'АНАЛІТИКА' };

describe('describeDestination', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('особистий акаунт: прев’ю не згадує канал', () => {
    const d = describeDestination({
      destinationMode: 'PERSONAL_CHAT',
      destinationUrl: 'https://t.me/Tetyana_Lugova',
      channel,
    });
    expect(d.kind).toBe('personal');
    expect(d.title).toBe('@Tetyana_Lugova');
    expect(d.preview).toBe('Перехід в особистий чат @Tetyana_Lugova у Telegram.');
    expect(`${d.title} ${d.preview} ${d.badge} ${d.cta}`).not.toContain('АНАЛІТИКА');
    expect(d.preview).not.toContain('канал');
  });

  it('бот клієнта: назва бота з підключення', () => {
    const d = describeDestination({
      destinationMode: 'CLIENT_BOT_START',
      destinationUrl: null,
      channel,
      botConnection: { botUsername: 'client_bot' },
    });
    expect(d.kind).toBe('bot');
    expect(d.preview).toBe('Перехід до бота @client_bot у Telegram.');
  });

  it('наш бот: назва з TELEGRAM_BOT_USERNAME', () => {
    vi.stubEnv('TELEGRAM_BOT_USERNAME', 'shapovalcleartg_bot');
    const d = describeDestination({ destinationMode: 'BOT_START', destinationUrl: null, channel });
    expect(d.title).toBe('@shapovalcleartg_bot');
  });

  it('канал і допис лишаються про канал', () => {
    expect(describeDestination({ destinationMode: 'INVITE_LINK', destinationUrl: null, channel }).preview).toBe(
      'Перехід до Telegram-каналу «АНАЛІТИКА».',
    );
    expect(describeDestination({ destinationMode: 'PUBLIC_POST', destinationUrl: null, channel }).preview).toBe(
      'Перехід до допису в Telegram-каналі «АНАЛІТИКА».',
    );
  });
});

describe('telegramHandle', () => {
  it('бере username лише з простої адреси t.me', () => {
    expect(telegramHandle('https://t.me/Tetyana_Lugova')).toBe('@Tetyana_Lugova');
    expect(telegramHandle('https://t.me/Tetyana_Lugova/')).toBe('@Tetyana_Lugova');
    expect(telegramHandle('https://t.me/+invite123')).toBeNull();
    expect(telegramHandle('https://example.com/x')).toBeNull();
    expect(telegramHandle(null)).toBeNull();
  });
});

describe('renderTrackingPreviewPage', () => {
  it('og-теги й значок беруться з типу посилання', () => {
    const html = renderTrackingPreviewPage('@Tetyana_Lugova', 'Перехід в особистий чат @Tetyana_Lugova у Telegram.', 'Особистий чат');
    expect(html).toContain('<meta property="og:title" content="@Tetyana_Lugova">');
    expect(html).toContain('<span class="badge">Особистий чат</span>');
    expect(html).not.toContain('Telegram-канал');
  });
});
