import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import {
  LandingPageController,
  isAutomatedPreviewRequest,
  safeTelegramFallback,
  ShortlinkController,
  readCookie,
  repeatClickCookieName,
} from './tracking.controller';

describe('safeTelegramFallback', () => {
  it('дозволяє лише HTTPS-посилання на t.me', () => {
    expect(safeTelegramFallback('https://t.me/test_channel')).toBe('https://t.me/test_channel');
    expect(safeTelegramFallback('http://t.me/test_channel')).toBeNull();
    expect(safeTelegramFallback('https://evil.example/t.me/test_channel')).toBeNull();
    expect(safeTelegramFallback('not-a-url')).toBeNull();
  });
});

describe('isAutomatedPreviewRequest', () => {
  it.each([
    'TelegramBot (like TwitterBot)',
    'facebookexternalhit/1.1',
    'Slackbot-LinkExpanding 1.0',
    'WhatsApp/2.0',
  ])('не рахує link-preview user-agent як клік: %s', (userAgent) => {
    expect(isAutomatedPreviewRequest({ 'user-agent': userAgent })).toBe(true);
  });

  it('не рахує явний browser prefetch як клік', () => {
    expect(isAutomatedPreviewRequest({
      'user-agent': 'Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36',
      'sec-purpose': 'prefetch',
    })).toBe(true);
  });

  it('не рахує HEAD-перевірку посилання як клік', () => {
    expect(isAutomatedPreviewRequest({ 'user-agent': 'Mozilla/5.0 Chrome/149.0.0.0' }, 'HEAD')).toBe(true);
  });

  it('не відкидає звичайний браузер або Telegram Desktop як реальний перехід', () => {
    expect(isAutomatedPreviewRequest({ 'user-agent': 'Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36' })).toBe(false);
    expect(isAutomatedPreviewRequest({ 'user-agent': 'TelegramDesktop/6.1' })).toBe(false);
  });
});

describe('ShortlinkController preview', () => {
  it('повертає preview-картку й не створює ClickEvent', async () => {
    const tracking = {
      getLinkBySlug: vi.fn().mockResolvedValue({
        linkMode: 'SHORTLINK',
        slug: 'preview',
        landingTitle: null,
        landingDescription: null,
        channel: { title: 'Test Channel' },
      }),
      assertLinkModeForRoute: vi.fn(),
      recordClick: vi.fn(),
    };
    const headers = vi.fn();
    const reply = { header: headers, redirect: vi.fn(), status: vi.fn() };
    headers.mockReturnValue(reply);
    const controller = new ShortlinkController(tracking as never);

    const html = await controller.shortlinkPage(
      'preview',
      { query: {}, headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } },
      reply,
    );

    expect(html).toContain('Test Channel');
    expect(html).toContain('og:title');
    expect(tracking.recordClick).not.toHaveBeenCalled();
    expect(reply.redirect).not.toHaveBeenCalled();
  });
});

describe('missing or wrong-route links', () => {
  function setup(link: { linkMode: string; slug: string } | null) {
    const tracking = {
      getLinkBySlug: vi.fn().mockImplementation(async () => {
        if (!link) throw new NotFoundException('Tracking link not found');
        return link;
      }),
      assertLinkModeForRoute: vi.fn(),
      recordClick: vi.fn().mockRejectedValue(
        new NotFoundException(link ? 'Це посилання доступне за адресою /r/x' : 'Tracking link not found'),
      ),
    };
    const reply = { header: vi.fn(), redirect: vi.fn(), status: vi.fn() };
    reply.header.mockReturnValue(reply);
    reply.status.mockReturnValue(reply);
    return { controller: new LandingPageController(tracking as never), reply };
  }
  const browser = { 'user-agent': 'Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36' };

  it('shows a human 404 page instead of JSON', async () => {
    const { controller, reply } = setup(null);
    const html = await controller.landingPage('nope', { query: {}, headers: browser, url: '/l/nope' }, reply);
    expect(reply.status).toHaveBeenCalledWith(404);
    expect(html).toContain('Посилання не працює');
    expect(html).not.toContain('Tracking link not found');
    expect(reply.redirect).not.toHaveBeenCalled();
  });

  it('redirects to the right route and keeps the query', async () => {
    const { controller, reply } = setup({ linkMode: 'SHORTLINK', slug: 'abc123' });
    const out = await controller.landingPage(
      'abc123',
      { query: { fbclid: 'x' }, headers: browser, url: '/l/abc123?fbclid=x&marketing_storage=granted' },
      reply,
    );
    expect(out).toBeUndefined();
    expect(reply.redirect).toHaveBeenCalledWith(302, '/r/abc123?fbclid=x&marketing_storage=granted');
  });

  it('does not hide unexpected errors', async () => {
    const { controller, reply } = setup(null);
    const tracking = (controller as unknown as { tracking: { recordClick: ReturnType<typeof vi.fn> } }).tracking;
    tracking.recordClick.mockRejectedValue(new Error('db down'));
    await expect(controller.landingPage('x', { query: {}, headers: browser }, reply)).rejects.toThrow('db down');
  });
});

describe('мітка повторного кліку', () => {
  it('читає id кліку лише зі своєї cookie і лише в безпечному форматі', () => {
    const name = repeatClickCookieName('3isfoahzr2');
    expect(name).toBe('ctg_c_3isfoahzr2');
    expect(readCookie(`a=1; ${name}=cmxt5v9bh000voa012qltk8nj; b=2`, name)).toBe('cmxt5v9bh000voa012qltk8nj');
    expect(readCookie(`${name}=x' or 1=1`, name)).toBeUndefined();
    expect(readCookie('ctg_c_other=cmxt5v9bh000voa012qltk8nj', name)).toBeUndefined();
    expect(readCookie(undefined, name)).toBeUndefined();
  });
});
