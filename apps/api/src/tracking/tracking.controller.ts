import { Controller, Get, Param, Patch, Post, Delete, Body, Req, Res, Header, NotFoundException, Query, Logger } from '@nestjs/common';
import { getPublicLinkPath, type LinkMode } from '@cleartg/shared';

type TrackingReply = {
  redirect(code: number, url: string): unknown;
  header(name: string, value: string): TrackingReply;
  status(code: number): TrackingReply;
};
import { TrackingService } from './tracking.service';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';
import { UpdateTrackingLinkDto } from './dto/update-tracking-link.dto';
import { BulkCreateTrackingLinksDto } from './dto/bulk-create-tracking-links.dto';
import { Public, RequiresWorkspace } from '../common/decorators/auth.decorator';
import { WorkspaceId } from '../common/decorators/user.decorator';
import {
  renderLandingPage,
  renderShortlinkPage,
  renderRedirectPage,
  renderChannelUnavailablePage,
  renderLinkNotFoundPage,
  renderTrackingPreviewPage,
} from './tracking-html';
import { describeDestination } from './tracking-destination';
import { REPEAT_CLICK_WINDOW_MS, type RecordClickResult } from './tracking.service';

type RequestWithMeta = {
  method?: string;
  url?: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string>;
  ip?: string;
};

const reachLogger = new Logger('Tracking');

const LINK_PREVIEW_USER_AGENT =
  /bot\b|crawler|spider|facebookexternalhit|slack-imgproxy|discordbot|whatsapp|skypeuripreview|viber|vkshare|linkpreview|embedly|iframely/i;

/**
 * Preview crawlers and browser prefetches request the public URL before the
 * person actually opens it. Counting those GETs turns one desktop transition
 * into two clicks. We only exclude explicit preview/prefetch signals. Repeat
 * opens by the same browser within 30 min are merged via a cookie (see recordClick).
 */
export function isAutomatedPreviewRequest(
  headers: Record<string, string | undefined>,
  method = 'GET',
): boolean {
  const userAgent = headers['user-agent'] ?? '';
  const purpose = [headers['purpose'], headers['sec-purpose'], headers['x-purpose'], headers['x-moz']]
    .filter(Boolean)
    .join(' ');

  return method.toUpperCase() === 'HEAD' ||
    LINK_PREVIEW_USER_AGENT.test(userAgent) ||
    /\b(prefetch|preview)\b/i.test(purpose);
}

function extractRequestMeta(req: RequestWithMeta) {
  return {
    ip: req.ip ?? req.headers['x-forwarded-for']?.split(',')[0],
    userAgent: req.headers['user-agent'],
    referer: req.headers['referer'],
  };
}

export function repeatClickCookieName(slug: string): string {
  return `ctg_c_${slug.replace(/[^A-Za-z0-9_-]/g, '')}`;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      const value = part.slice(eq + 1).trim();
      return /^[a-z0-9]{10,40}$/i.test(value) ? value : undefined;
    }
  }
  return undefined;
}

export function safeTelegramFallback(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 't.me' ? url.toString() : null;
  } catch {
    return null;
  }
}

async function recordClickWithFallback(
  tracking: TrackingService,
  slug: string,
  req: RequestWithMeta,
  reply: TrackingReply,
  pageSource: 'landing_page' | 'shortlink_page',
  linkMode: 'LANDING_PAGE' | 'SHORTLINK',
) {
  try {
    const cookie = repeatClickCookieName(slug);
    const result = await tracking.recordClick(
      slug,
      req.query,
      { ...extractRequestMeta(req), priorClickId: readCookie(req.headers['cookie'], cookie) },
      pageSource,
      linkMode,
    );
    // Лише id кліку, без особистих даних: щоб повторне відкриття за 30 хв не стало новим кліком.
    reply.header(
      'Set-Cookie',
      `${cookie}=${result.clickEvent.id}; Max-Age=${REPEAT_CLICK_WINDOW_MS / 1000}; Path=/; HttpOnly; Secure; SameSite=Lax`,
    );
    return result;
  } catch (error) {
    const fallback = safeTelegramFallback(req.query.ctg_fallback);
    if (!fallback) throw error;
    reply.redirect(302, fallback);
    return null;
  }
}

async function renderPreviewIfNeeded(
  tracking: TrackingService,
  slug: string,
  req: RequestWithMeta,
  reply: TrackingReply,
  linkMode: 'LANDING_PAGE' | 'SHORTLINK',
): Promise<string | null> {
  if (!isAutomatedPreviewRequest(req.headers, req.method)) return null;

  const link = await tracking.getLinkBySlug(slug);
  tracking.assertLinkModeForRoute(link, linkMode);
  reply.header('Content-Type', 'text/html; charset=utf-8');
  reply.header('X-Robots-Tag', 'noindex, nofollow');

  const destination = describeDestination(link);
  return renderTrackingPreviewPage(
    link.landingTitle || destination.title,
    link.landingDescription || destination.preview,
    destination.badge,
  );
}

/**
 * `undefined` означає, що редирект уже надіслано напряму через reply.redirect() —
 * контролер НЕ повинен нічого повертати з handler'а після цього.
 *
 * Статус 302 передаємо ЯВНО другим аргументом. Nest виставляє статус відповіді 200
 * ще ДО виконання handler'а (незалежно від @Res passthrough), а Fastify-реалізація
 * reply.redirect(url) БЕЗ явного коду перевикористовує вже виставлений статус замість
 * дефолтного 302 — Location-заголовок був правильний, а статус лишався 200, тому
 * браузер ніколи не переходив за посиланням і просто лишався на пустій сторінці.
 */
function respondToClick(result: RecordClickResult, reply: TrackingReply): string | undefined {
  const { pageContext, autoRedirect, redirectDelayMs } = result;

  // П.10 з ТЗ: клік вже зафіксовано (recordClick), але Telegram-посилання
  // побудувати нема з чого (бота прибрали з приватного каналу без username) —
  // показуємо зрозумілу сторінку замість редиректу на неробоче посилання.
  if (result.channelUnavailable) {
    return renderChannelUnavailablePage(result.channelTitle);
  }

  // Телефон: порожня сторінка одразу відкриває застосунок і фіксує, що він
  // відкрився. Людина бачить те саме, що й при редиректі, — одразу Telegram.
  if (autoRedirect && result.measurePhoneReach) {
    return renderRedirectPage(pageContext, Math.ceil(redirectDelayMs / 1000));
  }

  if (autoRedirect && redirectDelayMs === 0) {
    reply.redirect(302, pageContext.telegramUrl);
    return undefined;
  }

  if (autoRedirect && redirectDelayMs > 0) {
    return renderRedirectPage(pageContext, Math.ceil(redirectDelayMs / 1000));
  }

  return pageContext.linkMode === 'SHORTLINK'
    ? renderShortlinkPage(pageContext)
    : renderLandingPage(pageContext);
}

/**
 * Посилання не знайдено. Якщо воно є, але в іншому режимі (/l/ замість /r/
 * чи навпаки — наприклад, режим змінили після публікації), ведемо на правильну
 * адресу з тими самими параметрами: fbclid і згода не губляться. Інакше —
 * зрозуміла сторінка 404 замість технічного JSON.
 */
export async function respondToMissingLink(
  tracking: TrackingService,
  slug: string,
  req: RequestWithMeta,
  reply: TrackingReply,
  route: LinkMode,
  error: unknown,
): Promise<string | undefined> {
  if (!(error instanceof NotFoundException)) throw error;
  const link = await tracking.getLinkBySlug(slug).catch(() => null);
  if (link && link.linkMode !== route) {
    const query = req.url?.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    reply.redirect(302, getPublicLinkPath(link.linkMode as LinkMode, link.slug) + query);
    return undefined;
  }
  reply.status(404);
  reply.header('Content-Type', 'text/html; charset=utf-8');
  reply.header('X-Robots-Tag', 'noindex, nofollow');
  return renderLinkNotFoundPage();
}

@Public()
@Controller()
export class LandingPageController {
  constructor(private tracking: TrackingService) {}

  @Get('l/:slug')
  @Header('Cache-Control', 'no-store')
  async landingPage(
    @Param('slug') slug: string,
    @Req() req: RequestWithMeta,
    @Res({ passthrough: true }) reply: TrackingReply,
  ) {
    let result: RecordClickResult | null;
    try {
      const preview = await renderPreviewIfNeeded(this.tracking, slug, req, reply, 'LANDING_PAGE');
      if (preview) return preview;
      result = await recordClickWithFallback(this.tracking, slug, req, reply, 'landing_page', 'LANDING_PAGE');
    } catch (error) {
      return respondToMissingLink(this.tracking, slug, req, reply, 'LANDING_PAGE', error);
    }
    if (!result) return;

    const body = respondToClick(result, reply);
    if (body === undefined) {
      // Редирект уже надіслано в respondToClick() — нічого більше не повертаємо.
      return;
    }
    reply.header('Content-Type', 'text/html; charset=utf-8');
    return body;
  }
}

@Public()
@Controller()
export class ShortlinkController {
  constructor(private tracking: TrackingService) {}

  @Get('r/:slug')
  @Header('Cache-Control', 'no-store')
  async shortlinkPage(
    @Param('slug') slug: string,
    @Req() req: RequestWithMeta,
    @Res({ passthrough: true }) reply: TrackingReply,
  ) {
    let result: RecordClickResult | null;
    try {
      const preview = await renderPreviewIfNeeded(this.tracking, slug, req, reply, 'SHORTLINK');
      if (preview) return preview;
      result = await recordClickWithFallback(this.tracking, slug, req, reply, 'shortlink_page', 'SHORTLINK');
    } catch (error) {
      return respondToMissingLink(this.tracking, slug, req, reply, 'SHORTLINK', error);
    }
    if (!result) return;

    const body = respondToClick(result, reply);
    if (body === undefined) {
      // Редирект уже надіслано в respondToClick() — нічого більше не повертаємо.
      return;
    }
    reply.header('Content-Type', 'text/html; charset=utf-8');
    return body;
  }
}

@Controller('api/tracking-links')
export class TrackingLinksController {
  constructor(private tracking: TrackingService) {}

  @RequiresWorkspace()
  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.tracking.listLinks(workspaceId);
  }

  @RequiresWorkspace()
  @Get(':slug/embed')
  embedSnippet(@Param('slug') slug: string, @WorkspaceId() workspaceId: string) {
    return this.tracking.getEmbedSnippet(workspaceId, slug);
  }

  @RequiresWorkspace()
  @Post()
  create(@Body() dto: CreateTrackingLinkDto, @WorkspaceId() workspaceId: string) {
    return this.tracking.createLink(workspaceId, dto);
  }

  /** S2-09: кілька посилань однією операцією (до 50). */
  @RequiresWorkspace()
  @Post('bulk')
  createBulk(@Body() dto: BulkCreateTrackingLinksDto, @WorkspaceId() workspaceId: string) {
    return this.tracking.createLinksBulk(workspaceId, dto);
  }

  /** S2-07 / S2-18: редагування без зміни адреси, каналу й історії. */
  @RequiresWorkspace()
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateTrackingLinkDto,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.tracking.updateLink(workspaceId, id, dto);
  }

  @RequiresWorkspace()
  @Patch(':id/archive')
  archive(@Param('id') id: string, @WorkspaceId() workspaceId: string) {
    return this.tracking.setActive(workspaceId, id, false);
  }

  @RequiresWorkspace()
  @Patch(':id/activate')
  activate(@Param('id') id: string, @WorkspaceId() workspaceId: string) {
    return this.tracking.setActive(workspaceId, id, true);
  }

  @RequiresWorkspace()
  @Delete(':id')
  delete(@Param('id') id: string, @WorkspaceId() workspaceId: string) {
    return this.tracking.deleteLink(workspaceId, id);
  }
}

@Public()
@Controller()
export class CleartgScriptController {
  constructor(private tracking: TrackingService) {}

  @Get('cleartg.js')
  @Header('Content-Type', 'application/javascript; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  script() {
    return this.tracking.getEmbedScript();
  }
}

@Public()
@Controller('api/tracking')
export class TrackingOpenController {
  constructor(private tracking: TrackingService) {}

  @Post('open/:clickId')
  openTelegram(@Param('clickId') clickId: string, @Query('via') via?: string) {
    // Службова мітка шляху, яким сторінка відкрила Telegram: лише в журнал.
    if (via === 'inapp' || via === 'app' || via === 'button') {
      reachLogger.log(`reach via=${via} click=${clickId}`);
    }
    return this.tracking.recordTelegramOpen(clickId);
  }

  /** S3-13: рекламні cookies (_fbp, _ga) зі сторінки переходу. */
  @Post('identity/:clickId')
  identity(@Param('clickId') clickId: string, @Body() body: Record<string, unknown>) {
    return this.tracking.recordIdentity(clickId, body ?? {});
  }

  /** S3-14: скрипт на сайті клієнта перевіряє, що ClearTG відповідає, перш ніж вести через нас. */
  @Get('ping')
  @Header('Cache-Control', 'no-store')
  ping() {
    return { ok: true };
  }
}
