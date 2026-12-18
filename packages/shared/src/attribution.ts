export type AttributionType =
  | 'EXACT_CLICK_INVITE'
  | 'CAMPAIGN_INVITE'
  | 'PROBABILISTIC'
  | 'ORGANIC'
  | 'UNKNOWN';

export interface ClickCandidate {
  id: string;
  campaignId: string | null;
  trackingLinkId: string;
  clickedAt: Date;
  /**
   * S2-13: чи дійшов клік до Telegram.
   * true — дійшов; false — перехід вимірювався і НЕ відбувся;
   * null/undefined — не вимірювався (миттєвий редирект).
   */
  reached?: boolean | null;
}

/**
 * S2-13: клік, який точно не дійшов до Telegram, не може бути джерелом
 * підписки — його не беремо в розрахункові кандидати. Зі звітів він не
 * зникає: тут лише вибір кандидата для атрибуції. Невиміряні кліки лишаються.
 */
function couldHaveReachedTelegram(click: ClickCandidate): boolean {
  return click.reached !== false;
}

export interface InviteLinkCandidate {
  id: string;
  clickEventId: string | null;
  campaignId: string | null;
  trackingLinkId: string | null;
  createdAt: Date;
}

export interface AttributionInput {
  membershipEventId: string;
  channelId: string;
  subscribedAt: Date;
  attributionWindowMinutes: number;
  inviteLinkUsed?: InviteLinkCandidate | null;
  recentClicks: ClickCandidate[];
}

export interface AttributionResult {
  attributionType: AttributionType;
  confidenceScore: number;
  reason: string;
  clickEventId: string | null;
  campaignId: string | null;
  trackingLinkId: string | null;
  attributionWindowMinutes: number;
}

/**
 * Вікно розрахункової атрибуції (S1-10): клік без персонального invite-посилання
 * може бути джерелом підписки лише протягом 3 діб. Вікно кампанії може зробити
 * його коротшим, але не довшим. Точний клік (крок 1) живе у вікні кампанії.
 */
export const PROBABILISTIC_WINDOW_MINUTES = 3 * 24 * 60;

function minutesBetween(a: Date, b: Date): number {
  return Math.abs(a.getTime() - b.getTime()) / (1000 * 60);
}

function withinWindow(
  clickTime: Date,
  subscribeTime: Date,
  windowMinutes: number,
): boolean {
  const diff = subscribeTime.getTime() - clickTime.getTime();
  return diff >= 0 && diff <= windowMinutes * 60 * 1000;
}

export function attributeSubscription(input: AttributionInput): AttributionResult {
  const {
    subscribedAt,
    attributionWindowMinutes,
    inviteLinkUsed,
    recentClicks,
  } = input;

  const probabilisticWindowMinutes = Math.min(attributionWindowMinutes, PROBABILISTIC_WINDOW_MINUTES);

  const base = {
    attributionWindowMinutes,
    clickEventId: null as string | null,
    campaignId: null as string | null,
    trackingLinkId: null as string | null,
  };

  // 1. Exact click → invite link match
  if (inviteLinkUsed?.clickEventId) {
    const matchedClick = recentClicks.find((c) => c.id === inviteLinkUsed.clickEventId);
    if (matchedClick && withinWindow(matchedClick.clickedAt, subscribedAt, attributionWindowMinutes)) {
      return {
        ...base,
        attributionType: 'EXACT_CLICK_INVITE',
        confidenceScore: 0.98,
        reason: 'Invite link was created for a specific click and used within attribution window',
        clickEventId: matchedClick.id,
        campaignId: matchedClick.campaignId ?? inviteLinkUsed.campaignId,
        trackingLinkId: matchedClick.trackingLinkId ?? inviteLinkUsed.trackingLinkId,
      };
    }
  }

  // 2a. Standalone invite link (Тип 2 з ТЗ) — самостійне посилання "під джерело",
  // не прив'язане до жодного кліку/tracking-посилання. Telegram сам повідомляє
  // нам, яке саме invite-посилання використали при вступі (chat_member.invite_link) —
  // це факт, а не розрахунок, тому джерело (campaignId) відоме зі стовідсотковою
  // певністю. Розрахунок (нижче, крок 2b) потрібен лише тоді, коли інвайт
  // все ж прив'язаний до конкретного tracking-посилання і ми намагаємось
  // додатково вгадати конкретний клік — тут вгадувати нічого.
  if (inviteLinkUsed && !inviteLinkUsed.clickEventId && !inviteLinkUsed.trackingLinkId) {
    return {
      ...base,
      attributionType: 'CAMPAIGN_INVITE',
      confidenceScore: 1,
      reason: 'Standalone invite link created for this source; Telegram reported this exact invite link on join — deterministic, not calculated',
      campaignId: inviteLinkUsed.campaignId,
    };
  }

  // 2b. Campaign-level invite link, ще прив'язаний до tracking-посилання
  // (no specific click)
  if (inviteLinkUsed && !inviteLinkUsed.clickEventId) {
  const campaignClicks = recentClicks.filter(
      (c) =>
        couldHaveReachedTelegram(c) &&
        c.campaignId &&
        inviteLinkUsed.campaignId &&
        c.campaignId === inviteLinkUsed.campaignId &&
        withinWindow(c.clickedAt, subscribedAt, probabilisticWindowMinutes),
    );

    if (campaignClicks.length > 0) {
      const best = campaignClicks.sort(
        (a, b) => subscribedAt.getTime() - a.clickedAt.getTime() - (subscribedAt.getTime() - b.clickedAt.getTime()),
      )[0];

      return {
        ...base,
        attributionType: 'CAMPAIGN_INVITE',
        confidenceScore: 0.82,
        attributionWindowMinutes: probabilisticWindowMinutes,
        reason: 'Campaign invite link used; matched to nearest click in same campaign',
        clickEventId: best.id,
        campaignId: best.campaignId,
        trackingLinkId: best.trackingLinkId,
      };
    }

    if (inviteLinkUsed.campaignId) {
      return {
        ...base,
        attributionType: 'CAMPAIGN_INVITE',
        confidenceScore: 0.65,
        reason: 'Campaign invite link used but no matching click found in window',
        campaignId: inviteLinkUsed.campaignId,
        trackingLinkId: inviteLinkUsed.trackingLinkId,
      };
    }
  }

  // 3. Probabilistic: клік у 3-добовому вікні.
  // Кліки, вже зараховані іншим підпискам, сюди не потрапляють: їх відсіює
  // AttributionService, тож один клік дає щонайбільше одну підписку.
  const eligibleClicks = recentClicks
    .filter(
      (c) =>
        couldHaveReachedTelegram(c) &&
        withinWindow(c.clickedAt, subscribedAt, probabilisticWindowMinutes),
    )
    .sort((a, b) => minutesBetween(a.clickedAt, subscribedAt) - minutesBetween(b.clickedAt, subscribedAt));

  // S1-10: «неоднозначні випадки не вгадуються». Якщо кандидати ведуть на
  // різні посилання, обрати одне з них означало б вигадати джерело.
  const candidateLinks = new Set(eligibleClicks.map((c) => c.trackingLinkId));
  if (candidateLinks.size > 1) {
    return {
      ...base,
      attributionWindowMinutes: probabilisticWindowMinutes,
      attributionType: 'UNKNOWN',
      confidenceScore: 0.1,
      reason: `Ambiguous: ${eligibleClicks.length} candidate clicks from ${candidateLinks.size} different tracking links in window — source not guessed`,
    };
  }

  if (eligibleClicks.length > 0) {
    const best = eligibleClicks[0];
    const minutesAgo = minutesBetween(best.clickedAt, subscribedAt);
    const windowRatio = minutesAgo / probabilisticWindowMinutes;

    let confidence: number;
    if (windowRatio < 0.05) confidence = 0.72;
    else if (windowRatio < 0.2) confidence = 0.58;
    else if (windowRatio < 0.5) confidence = 0.42;
    else confidence = 0.28;

    if (eligibleClicks.length > 3) {
      confidence = Math.max(0.2, confidence - 0.1);
    }

    return {
      ...base,
      attributionWindowMinutes: probabilisticWindowMinutes,
      attributionType: 'PROBABILISTIC',
      confidenceScore: confidence,
      reason: `Probabilistic match: nearest click ${Math.round(minutesAgo)} min before subscription (${eligibleClicks.length} candidates)`,
      clickEventId: best.id,
      campaignId: best.campaignId,
      trackingLinkId: best.trackingLinkId,
    };
  }

  // 4. No ad clicks — organic
  if (recentClicks.length === 0) {
    return {
      ...base,
      attributionType: 'ORGANIC',
      confidenceScore: 0.5,
      reason: 'No tracked ad clicks found for this channel in attribution window',
    };
  }

  // 5. Unknown
  return {
    ...base,
    attributionType: 'UNKNOWN',
    confidenceScore: 0.1,
    reason: 'Could not determine subscription source with sufficient data',
  };
}

const ATTRIBUTION_TYPE_LABELS: Record<AttributionType, string> = {
  EXACT_CLICK_INVITE: 'Точне (invite з кліку)',
  CAMPAIGN_INVITE: 'Кампанія (invite)',
  PROBABILISTIC: 'Ймовірне (найближчий клік)',
  ORGANIC: 'Органіка',
  UNKNOWN: 'Невідомо',
};

export function attributionTypeLabel(type: AttributionType | string): string {
  return ATTRIBUTION_TYPE_LABELS[type as AttributionType] ?? type;
}
