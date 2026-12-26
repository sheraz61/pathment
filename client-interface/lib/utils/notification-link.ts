/**
 * Where a notification leads.
 *
 * The server writes the link, and most of them are right as they stand. What is
 * here is for the rows already sitting in somebody's bell: links to pages that
 * have moved, links into a portal the reader does not have, and links to a list
 * when the row knows the exact thing.
 */
export type Portal = 'admin' | 'mentor' | 'mentee';

export interface LinkedNotification {
  actionUrl?: string | null;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  clanId?: string | null;
}

const HOME: Record<Portal, string> = {
  admin: '/admin/dashboard',
  mentor: '/mentor/dashboard',
  mentee: '/mentee/dashboard',
};

export function portalOfPath(path: string): Portal | null {
  const first = path.split(/[?#]/)[0].split('/')[1];
  return first === 'admin' || first === 'mentor' || first === 'mentee' ? first : null;
}

export function notificationHref(
  notification: LinkedNotification,
  portal: Portal | null,
  roles: readonly string[] = [],
): string | null {
  const url = notification.actionUrl?.trim();
  if (!url) return null;

  const here = portal ?? (roles.find((r) => r in HOME) as Portal | undefined) ?? null;
  const [path, query = ''] = url.split('?');

  // Meeting notices used to point at the front door, which picks a workspace
  // again and lands nowhere in particular.
  if (path === '/') return here ? HOME[here] : null;
  if (path === '/mentee/profile/progress') return '/mentee/gamification';

  const round = path.match(/^\/admin\/clans\/([^/]+)$/);
  if (round && query === 'tab=shortlist') return `/admin/pools/rounds/${round[1]}?tab=selection`;

  const wanted = portalOfPath(path);
  const allowed = !wanted || roles.length === 0 || roles.includes(wanted);

  if (path.endsWith('/community') && notification.relatedEntityType === 'community_post' && notification.relatedEntityId) {
    const reader = (allowed ? wanted : here) ?? wanted;
    return `/${reader}/community?post=${notification.relatedEntityId}`;
  }

  if (!allowed && path === '/admin/top-performers' && here) {
    return here === 'mentor' ? '/mentor/top-performers' : HOME[here];
  }

  return url;
}

/**
 * The clan to switch to before the page opens, or null to leave the picker be.
 *
 * Only a clan they hold: one they have not joined yet, or have left, is not
 * something the picker can show. "All clans" already includes it.
 */
export function clanToOpen(
  notification: LinkedNotification,
  href: string,
  held: { mentor: readonly { id: string }[]; mentee: readonly { id: string }[] },
  current: { mentor: string; mentee: string },
): { portal: 'mentor' | 'mentee'; clanId: string } | null {
  const portal = portalOfPath(href);
  const clanId = notification.clanId;
  if (!clanId || !portal || portal === 'admin') return null;
  if (current[portal] === clanId) return null;
  if (portal === 'mentor' && current.mentor === 'all') return null;
  return held[portal].some((c) => c.id === clanId) ? { portal, clanId } : null;
}
