'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';

import { useAuth } from '@/lib/context/AuthContext';
import { useClan } from '@/lib/context/ClanContext';
import { workspacePath } from '@/lib/services/workspace-scope';
import { clanToOpen, notificationHref, type LinkedNotification, type Portal } from '@/lib/utils/notification-link';

/**
 * Open what a notification is about, in the clan it is about.
 *
 * Shared by the bell and the full list. The clan is switched first: a page reads
 * the picker when it mounts, so a mentor with two clans used to land on the
 * right page showing the wrong people.
 */
export function useOpenNotification(portal: Portal | null) {
  const router = useRouter();
  const { availableRoles } = useAuth();
  const { clans, activeClanId, setActiveClanId, menteeClans, menteeScope, setMenteeScope } = useClan();

  return useCallback((notification: LinkedNotification): boolean => {
    const href = notificationHref(notification, portal, availableRoles ?? []);
    if (!href) return false;

    const clan = clanToOpen(
      notification,
      href,
      { mentor: clans, mentee: menteeClans },
      { mentor: activeClanId, mentee: menteeScope },
    );
    if (clan?.portal === 'mentor') setActiveClanId(clan.clanId);
    if (clan?.portal === 'mentee') setMenteeScope(clan.clanId);

    router.push(workspacePath(href));
    return true;
  }, [router, portal, availableRoles, clans, activeClanId, setActiveClanId, menteeClans, menteeScope, setMenteeScope]);
}
