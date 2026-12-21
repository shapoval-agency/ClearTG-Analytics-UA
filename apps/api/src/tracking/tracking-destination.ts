/**
 * Як назвати те, куди веде посилання: на прев'ю в Telegram і на сторінці переходу.
 * Раніше там завжди стояв канал, навіть коли посилання вело в особистий чат чи в бота.
 */
export interface DestinationLabel {
  /** channel і post — канал клієнта; решта веде не в канал. */
  kind: 'channel' | 'post' | 'bot' | 'personal' | 'external';
  title: string;
  /** Опис для прев'ю посилання (og:description). */
  preview: string;
  badge: string;
  cta: string;
}

export interface DestinationLinkFields {
  destinationMode: string;
  destinationUrl: string | null;
  channel: { title: string };
  botConnection?: { botUsername: string } | null;
}

/** «@name» з https://t.me/name (без шляху й параметрів), інакше null. */
export function telegramHandle(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /^https:\/\/t\.me\/([A-Za-z0-9_]{4,32})\/?(?:\?.*)?$/.exec(url.trim());
  return match ? `@${match[1]}` : null;
}

export function describeDestination(link: DestinationLinkFields): DestinationLabel {
  const channel = link.channel.title;

  switch (link.destinationMode) {
    case 'PERSONAL_CHAT': {
      const handle = telegramHandle(link.destinationUrl);
      return {
        kind: 'personal',
        title: handle ?? 'Особистий чат у Telegram',
        preview: handle ? `Перехід в особистий чат ${handle} у Telegram.` : 'Перехід в особистий чат у Telegram.',
        badge: 'Особистий чат',
        cta: 'Написати в Telegram',
      };
    }
    case 'BOT_START':
    case 'CLIENT_BOT_START': {
      const username =
        link.destinationMode === 'CLIENT_BOT_START'
          ? link.botConnection?.botUsername
          : process.env.TELEGRAM_BOT_USERNAME;
      const handle = username ? `@${username}` : null;
      return {
        kind: 'bot',
        title: handle ?? 'Telegram-бот',
        preview: handle ? `Перехід до бота ${handle} у Telegram.` : 'Перехід до бота в Telegram.',
        badge: 'Telegram-бот',
        cta: 'Відкрити бота в Telegram',
      };
    }
    case 'PUBLIC_POST':
      return {
        kind: 'post',
        title: channel,
        preview: `Перехід до допису в Telegram-каналі «${channel}».`,
        badge: 'Telegram-канал',
        cta: 'Відкрити допис у Telegram',
      };
    case 'EXTERNAL_URL':
      return {
        kind: 'external',
        title: telegramHandle(link.destinationUrl) ?? 'Telegram',
        preview: 'Перехід у Telegram.',
        badge: 'Telegram',
        cta: 'Перейти до Telegram',
      };
    default:
      return {
        kind: 'channel',
        title: channel,
        preview: `Перехід до Telegram-каналу «${channel}».`,
        badge: 'Telegram-канал',
        cta: 'Відкрити канал у Telegram',
      };
  }
}
