import type { DestinationLabel } from './tracking-destination';

export interface LandingPageContext {
  channelTitle: string;
  channelUsername: string | null;
  /** Куди насправді веде посилання: канал, допис, бот, особистий чат. */
  destination: DestinationLabel;
  landingTitle: string;
  landingDescription: string;
  telegramUrl: string;
  privacyPolicyUrl: string;
  linkMode: 'LANDING_PAGE' | 'SHORTLINK';
  clickId?: string;
  apiOrigin?: string;
  /**
   * S3-13: публічні ID рекламних тегів клієнта. Заповнюються лише для
   * увімкнених інтеграцій і лише якщо людина дала згоду для цієї платформи.
   */
  adTags?: { metaPixelId?: string; ga4MeasurementId?: string };
}

function baseStyles() {
  return `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #f8fafc;
      color: #1e293b;
      min-height: 100vh;
      line-height: 1.6;
    }
    .wrap { max-width: 640px; margin: 0 auto; padding: 2rem 1.5rem 3rem; }
    .badge {
      display: inline-block;
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #0369a1;
      background: #e0f2fe;
      padding: 0.25rem 0.6rem;
      border-radius: 999px;
      margin-bottom: 1rem;
    }
    h1 { font-size: 1.75rem; font-weight: 700; color: #0f172a; margin-bottom: 0.75rem; }
    .lead { font-size: 1.05rem; color: #475569; margin-bottom: 1.5rem; }
    .card {
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      padding: 1.5rem;
      margin-bottom: 1.25rem;
    }
    .card h2 { font-size: 1rem; margin-bottom: 0.75rem; color: #0f172a; }
    .card ul { padding-left: 1.25rem; color: #475569; font-size: 0.95rem; }
    .card li { margin-bottom: 0.35rem; }
    .notice {
      background: #f0f9ff;
      border: 1px solid #bae6fd;
      border-radius: 12px;
      padding: 1rem 1.25rem;
      font-size: 0.9rem;
      color: #0c4a6e;
      margin-bottom: 1.25rem;
    }
    .cta {
      display: block;
      width: 100%;
      text-align: center;
      padding: 1rem 1.5rem;
      background: #2563eb;
      color: #fff !important;
      border-radius: 12px;
      text-decoration: none;
      font-weight: 600;
      font-size: 1.05rem;
      margin-top: 0.5rem;
    }
    .cta:hover { background: #1d4ed8; }
    .footer {
      margin-top: 2rem;
      font-size: 0.8rem;
      color: #94a3b8;
    }
    .footer a { color: #64748b; }
    .no-js-note { font-size: 0.8rem; color: #64748b; margin-top: 0.75rem; }
  `;
}

const META_PIXEL_ID = /^\d{10,20}$/;
const GA4_MEASUREMENT_ID = /^G-[A-Z0-9]{4,}$/;

/**
 * S3-13: рекламні теги клієнта на сторінці переходу. Вони ставлять cookies
 * _fbp / _ga, за якими Meta і GA4 точно зіставляють підписку з візитом.
 * ID перевіряються регулярками — у HTML не потрапляє нічого, крім цифр і G-коду.
 */
function adTagsHead(ctx: LandingPageContext): string {
  const parts: string[] = [];
  const pixel = ctx.adTags?.metaPixelId;
  if (pixel && META_PIXEL_ID.test(pixel)) {
    parts.push(`<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixel}');fbq('track','PageView');</script>`);
  }
  const ga = ctx.adTags?.ga4MeasurementId;
  if (ga && GA4_MEASUREMENT_ID.test(ga)) {
    parts.push(`<script async src="https://www.googletagmanager.com/gtag/js?id=${ga}"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${ga}');</script>`);
  }
  return parts.join('\n  ');
}

/**
 * Спільний скрипт сторінок: маячок «відкрив Telegram» (S2-10) і передача
 * рекламних cookies кліку (S3-13). Обидва — sendBeacon, не затримують перехід.
 */
function openTelegramScript(ctx: LandingPageContext, autoGo?: { url: string; delayMs: number }): string {
  if (!ctx.clickId || !ctx.apiOrigin) return '';
  const api = escapeHtml(ctx.apiOrigin.replace(/\/$/, ''));
  const clickId = escapeHtml(ctx.clickId);
  const json = (v: string | null) => JSON.stringify(v).replace(/</g, '\\u003c');
  // Телефон: спершу відкриваємо застосунок напряму (tg://), без вебсторінки t.me.
  // Якщо за 2,5 с сторінка досі видима, на t.me НЕ переводимо: Chrome і Safari
  // на iPhone питають «Відкрити інший додаток?», і поки питання на екрані,
  // сторінка видима. Людина, що відповіла пізніше, раніше рахувалась як «не
  // дійшла». Тепер показуємо кнопку й чекаємо ще до 60 с. На компʼютері одразу
  // t.me: діалог браузера закрився б запасним переходом.
  const go = autoGo
    ? `var web=${json(autoGo.url)}, app=${json(telegramAppUrl(autoGo.url))};
  setTimeout(function(){
    identity();
    var mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    // Вбудований браузер Telegram: людина вже в Telegram, тож «дійшов» — факт.
    // t.me він відкриває сам і закриває браузер, а tg:// лишив би згорнуту смужку.
    var inTelegram=!!(window.TelegramWebviewProxy||window.TelegramWebview||/Telegram/i.test(navigator.userAgent));
    if (inTelegram) {
      ping('inapp');
      // Закривати вкладку скриптом не пробуємо: смужку це не прибирало, а браузер
      // Telegram на iPhone після нього не давав закрити вкладку.
      location.replace(web);
    } else if (app && mobile) {
      // S2-10: застосунок відкрився — браузер ховає сторінку. Це і є «дійшов».
      // Якщо за 2,5 с сторінка досі видима — показуємо кнопку (вона веде на t.me
      // і сама ставить позначку) і далі чекаємо відповіді на питання браузера.
      var settled=false;
      var reached=function(){ if (settled) return; settled=true; ping('app'); };
      document.addEventListener('visibilitychange', function(){ if (document.hidden) reached(); });
      window.addEventListener('pagehide', reached);
      location.href=app;
      setTimeout(function(){ if (!settled) document.documentElement.className+=' ctg-show'; }, 2500);
      setTimeout(function(){ settled=true; }, 60000);
    } else {
      location.replace(web);
    }
  }, ${Math.max(0, Math.round(autoGo.delayMs))});`
    : '';
  return `<script>
(function(){
  var api='${api}', clickId='${clickId}';
  function ping(via){ try { navigator.sendBeacon(api+'/api/tracking/open/'+clickId+(via?'?via='+via:'')); } catch(e) {} }
  function cookie(n){ var m=document.cookie.match('(?:^|; )'+n+'=([^;]*)'); return m?decodeURIComponent(m[1]):null; }
  function identity(){
    try {
      var d={}, fbp=cookie('_fbp'), ga=cookie('_ga');
      if (fbp) d.fbp=fbp;
      if (ga) { var p=ga.split('.'); if (p.length>=4) d.gaClientId=p[2]+'.'+p[3]; }
      var gs=document.cookie.match(/(?:^|; )_ga_[A-Z0-9]+=([^;]*)/);
      if (gs) { var s=decodeURIComponent(gs[1]).match(/[.$]s?(\\d{9,11})/); if (s) d.gaSessionId=s[1]; }
      if (!d.fbp && !d.gaClientId) return;
      navigator.sendBeacon(api+'/api/tracking/identity/'+clickId, new Blob([JSON.stringify(d)], {type:'application/json'}));
    } catch(e) {}
  }
  document.querySelectorAll('a.cta').forEach(function(a){ a.addEventListener('click', function(){ identity(); ping('button'); }); });
  ${go}
})();
</script>`;
}

/**
 * Пряме посилання в застосунок Telegram для https://t.me/… — щоб на телефоні
 * не показувалась проміжна вебсторінка t.me. null — формат не впізнали
 * (тоді лишаємось на звичайному t.me).
 */
export function telegramAppUrl(httpsUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(httpsUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || (url.hostname !== 't.me' && url.hostname !== 'telegram.me')) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  const [first, second] = parts;
  const enc = encodeURIComponent;
  if (first.startsWith('+')) return `tg://join?invite=${enc(first.slice(1))}`;
  if (first === 'joinchat' && second) return `tg://join?invite=${enc(second)}`;
  // Допис приватного каналу: t.me/c/<id>/<post>.
  if (first === 'c' && second && /^\d+$/.test(second)) {
    const post = parts[2];
    return post && /^\d+$/.test(post)
      ? `tg://privatepost?channel=${second}&post=${post}`
      : null;
  }
  if (!/^[a-zA-Z][a-zA-Z0-9_]{3,}$/.test(first)) return null;
  const params = new URLSearchParams({ domain: first });
  if (second && /^\d+$/.test(second)) params.set('post', second);
  const start = url.searchParams.get('start');
  if (start && /^[a-zA-Z0-9_-]{1,64}$/.test(start)) params.set('start', start);
  return `tg://resolve?${params.toString()}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Link-preview crawlers must be able to build a readable card without being
 * counted as a person. The page deliberately has no Telegram CTA or redirect:
 * a crawler must not consume a per-click invite or create attribution data.
 */
export function renderTrackingPreviewPage(title: string, description: string, badge = 'Telegram-канал'): string {
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);

  return `<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle} — Telegram</title>
  <meta name="description" content="${safeDescription}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${safeTitle}">
  <meta property="og:description" content="${safeDescription}">
  <meta name="robots" content="noindex,nofollow">
  <style>${baseStyles()}</style>
</head>
<body>
  <div class="wrap">
    <span class="badge">${escapeHtml(badge)}</span>
    <h1>${safeTitle}</h1>
    <p class="lead">${safeDescription}</p>
  </div>
</body>
</html>`;
}

/**
 * Швидка сторінка (S3-14): людина не має її бачити. Екран порожній, поки
 * вантажаться теги реклами й відкривається Telegram; кнопка з’являється лише
 * якщо переходу так і не сталося (CSS-затримка — працює і без JS).
 */
export function renderRedirectPage(ctx: LandingPageContext, delaySeconds: number): string {
  const channel = escapeHtml(ctx.destination.title);
  const telegramUrl = escapeHtml(ctx.telegramUrl);
  const privacyUrl = escapeHtml(ctx.privacyPolicyUrl);
  const delay = Math.max(0, Math.min(delaySeconds, 10));
  // Meta refresh лише без JS: з JS він спрацював би у фоні вже після відкриття
  // застосунку й підмінив сторінку на t.me.
  const fallbackDelay = delay + 2;
  const revealAfter = delay + 3;

  return `<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${channel} — Telegram</title>
  <meta name="robots" content="noindex,nofollow">
  <meta name="theme-color" content="#ffffff">
  ${adTagsHead(ctx)}
  <style>${baseStyles()}
    body { background: #fff; display: flex; align-items: center; justify-content: center; }
    .wrap { text-align: center; opacity: 0; visibility: hidden; animation: reveal 0.2s ease ${revealAfter}s forwards; }
    @keyframes reveal { to { opacity: 1; visibility: visible; } }
    @media (prefers-reduced-motion: reduce) { .wrap { animation-duration: 0s; } }
    .ctg-show .wrap { opacity: 1; visibility: visible; animation: none; }
  </style>
  <noscript>
    <meta http-equiv="refresh" content="${fallbackDelay};url=${telegramUrl}">
    <style>.wrap { opacity: 1; visibility: visible; animation: none; }</style>
  </noscript>
</head>
<body>
  <div class="wrap">
    <h1>${channel}</h1>
    <p class="lead">Telegram не відкрився автоматично.</p>
    <a class="cta" href="${telegramUrl}" rel="noopener noreferrer">Перейти до Telegram</a>
    <div class="footer"><a href="${privacyUrl}">Політика конфіденційності</a></div>
  </div>
  ${openTelegramScript(ctx, { url: ctx.telegramUrl, delayMs: delay * 1000 })}
</body>
</html>`;
}

/**
 * Telegram Landing Page — manual CTA mode (autoRedirect disabled).
 */
export function renderLandingPage(ctx: LandingPageContext): string {
  const title = escapeHtml(ctx.landingTitle);
  const description = escapeHtml(ctx.landingDescription);
  const channel = escapeHtml(ctx.channelTitle);
  const telegramUrl = escapeHtml(ctx.telegramUrl);
  const privacyUrl = escapeHtml(ctx.privacyPolicyUrl);
  const isChannel = ctx.destination.kind === 'channel' || ctx.destination.kind === 'post';
  const username = isChannel && ctx.channelUsername ? `@${escapeHtml(ctx.channelUsername)}` : '';
  const aboutChannel = isChannel
    ? `
    <div class="card">
      <h2>Про канал</h2>
      <ul>
        <li>Канал: <strong>${channel}</strong></li>
        <li>Підписка відбувається <strong>тільки вручну</strong> в Telegram</li>
        <li>Ми <strong>не додаємо</strong> вас автоматично</li>
        <li>Натискайте кнопку нижче, щоб відкрити канал у Telegram</li>
      </ul>
    </div>
`
    : '';

  return `<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — Telegram</title>
  <meta name="description" content="${description}">
  <meta name="robots" content="index,follow">
  <style>${baseStyles()}</style>
  ${adTagsHead(ctx)}
</head>
<body>
  <div class="wrap">
    <span class="badge">${escapeHtml(ctx.destination.badge)}</span>
    <h1>${title}</h1>
    ${username ? `<p class="lead">${username}</p>` : ''}
    <p class="lead">${description}</p>
${aboutChannel}
    <div class="notice">
      Ми фіксуємо джерело переходу, щоб ${isChannel ? 'власник каналу' : 'автор посилання'} розумів ефективність реклами.
      Події можуть передаватися в рекламні системи лише за наявності дозволених ідентифікаторів та відповідних підстав.
    </div>

    <a class="cta" href="${telegramUrl}" rel="noopener noreferrer">
      ${escapeHtml(ctx.destination.cta)}
    </a>
    <p class="no-js-note">Автоматичного переходу немає — ви самі обираєте, коли перейти.</p>

    <div class="footer">
      <a href="${privacyUrl}">Політика конфіденційності</a>
      · ClearTG Analytics UA
    </div>
  </div>
  ${openTelegramScript(ctx)}
</body>
</html>`;
}

/**
 * Tracking shortlink — influencer / organic / Telegram placements only.
 * Same static HTML for all user agents. No auto-redirect.
 */
export function renderShortlinkPage(ctx: LandingPageContext): string {
  const channel = escapeHtml(ctx.destination.title);
  const telegramUrl = escapeHtml(ctx.telegramUrl);
  const privacyUrl = escapeHtml(ctx.privacyPolicyUrl);

  return `<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${channel} — Telegram</title>
  <meta name="robots" content="index,follow">
  <style>${baseStyles()}</style>
  ${adTagsHead(ctx)}
</head>
<body>
  <div class="wrap">
    <h1>${channel}</h1>
    <div class="notice">
      ${
        ctx.destination.kind === 'channel' || ctx.destination.kind === 'post'
          ? `Ми фіксуємо джерело переходу, щоб власник каналу розумів ефективність реклами.
      Підписка відбувається тільки вручну в Telegram. Ми не додаємо вас автоматично.`
          : 'Ми фіксуємо джерело переходу, щоб автор посилання розумів ефективність реклами.'
      }
    </div>
    <a class="cta" href="${telegramUrl}" rel="noopener noreferrer">Перейти до Telegram</a>
    <div class="footer">
      <a href="${privacyUrl}">Політика конфіденційності</a>
    </div>
  </div>
  ${openTelegramScript(ctx)}
</body>
</html>`;
}

/**
 * П.10 з ТЗ: канал, з якого прибрали нашого бота (або зняли потрібні права) —
 * людина не повинна впертись у мовчазний збій чи мертве посилання виду
 * `t.me/channel`. Клік все одно фіксується (recordClick вже це зробив до
 * виклику цієї сторінки) — рекламодавець не втрачає дані про сам факт кліку,
 * тільки не отримує робочого переходу в Telegram.
 */
/**
 * Посилання не існує або його вимкнули. Раніше тут був голий JSON
 * «Tracking link not found» — люди з реклами бачили технічну помилку.
 */
export function renderLinkNotFoundPage(): string {
  return `<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Посилання не працює</title>
  <meta name="robots" content="noindex,nofollow">
  <style>${baseStyles()}
    body { display: flex; align-items: center; justify-content: center; }
    .wrap { text-align: center; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Посилання не працює</h1>
    <p class="lead">
      Схоже, воно застаріло або автор його вимкнув. Перевірте, чи посилання скопійоване повністю,
      або напишіть тому, хто його надіслав.
    </p>
  </div>
</body>
</html>`;
}

export function renderChannelUnavailablePage(channelTitle: string): string {
  const channel = escapeHtml(channelTitle);

  return `<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${channel} — тимчасово недоступно</title>
  <meta name="robots" content="noindex,nofollow">
  <style>${baseStyles()}
    body { display: flex; align-items: center; justify-content: center; }
    .wrap { text-align: center; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>${channel} тимчасово недоступний</h1>
    <p class="lead">
      Ми не можемо зараз відкрити цей канал у Telegram. Найімовірніше, тимчасова технічна
      проблема на боці каналу — спробуйте перейти пізніше або зверніться до організатора реклами.
    </p>
    <p class="no-js-note">Ваш перехід за посиланням зафіксовано.</p>
  </div>
</body>
</html>`;
}
