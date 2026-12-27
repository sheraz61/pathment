import { hasSubmitted, needsScore, type CountedApplicant } from './intake-counts';

export type RowAction = 'mark' | 'review' | 'view' | 'send' | 'profile' | 'progress' | 'full_screen' | 'accept' | 'reject' | 'remove';

export interface ActionApplicant extends CountedApplicant { assessmentInvitedAt?: string | null }

/**
 * What can be done with one applicant from the table: the next step as the
 * button, everything else in the menu (`change` is what alters where they stand).
 * The same rules as the applicant card, which offers all of these too.
 */
export function rowActions(a: ActionApplicant): { main: RowAction; look: RowAction[]; change: RowAction[] } {
  if (a.status === 'removed' || a.status === 'withdrawn') return { main: 'view', look: [], change: a.status === 'withdrawn' ? ['remove'] : [] };
  const decided = a.status === 'accepted' || a.status === 'rejected';
  if (hasSubmitted(a)) {
    const toMark = needsScore(a);
    return {
      main: toMark && !decided ? 'mark' : 'review',
      look: ['profile', 'progress', 'full_screen'],
      // Nobody is accepted before their paper is read.
      change: decided ? ['remove'] : toMark ? ['reject', 'remove'] : ['accept', 'reject', 'remove'],
    };
  }
  if (decided) return { main: 'view', look: ['progress'], change: ['remove'] };
  return a.assessmentInvitedAt
    ? { main: 'view', look: ['progress'], change: ['send', 'accept', 'reject', 'remove'] }
    : { main: 'send', look: ['profile', 'progress'], change: ['accept', 'reject', 'remove'] };
}
