/**
 * An intake's headline numbers, all worked out one way so they always add up:
 * submitted + not submitted = everyone still in the intake, and
 * to score + scored = submitted.
 */
export interface CountedApplicant { status: string; stage?: string; maxScore?: number | string | null; assessmentScore?: number | string | null }

const OUT = ['removed', 'withdrawn'];
const inIntake = (a: CountedApplicant) => !OUT.includes(a.status);
/** Every step before a paper is handed in. */
const BEFORE = ['added', 'assessment_sent', 'opened', 'in_progress'];

/** Handed in, whatever happened next: scored, accepted and rejected people all submitted. */
export const hasSubmitted = (a: CountedApplicant) => inIntake(a) && !BEFORE.includes(a.stage || 'added') && (a.maxScore != null || a.assessmentScore != null);
export const isScored = (a: CountedApplicant) => hasSubmitted(a) && a.assessmentScore != null;
export const needsScore = (a: CountedApplicant) => hasSubmitted(a) && a.assessmentScore == null;

export function intakeCounts(applicants: CountedApplicant[]) {
  const people = applicants.filter(inIntake);
  const submitted = people.filter(hasSubmitted).length;
  const scored = people.filter(isScored).length;
  return { submitted, notSubmitted: people.length - submitted, scored, toScore: submitted - scored };
}
