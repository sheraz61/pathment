/**
 * An applicant's submission as the reviewer reads it: what was marked by itself,
 * what is waiting for a person, and what each question earned. Multiple-choice
 * marking follows the server (assessmentService): every right option and no
 * other, or nothing.
 */

export const AUTO_MARKED = ['mcq', 'multi_select', 'true_false'];

export interface MarkedQuestion {
  id: string;
  type: string;
  prompt: string;
  position: number;
  points?: number | null;
  rubric?: string | null;
  options?: { id: string; label: string }[] | null;
  correctOptionIds?: string[] | null;
  config?: Record<string, unknown> | null;
}

export interface GivenAnswer {
  optionIds?: string[];
  text?: string;
  link?: string;
  fileUrl?: string;
  fileName?: string;
  videoUrl?: string;
  transcript?: string;
  /** What the browser wrote live. Set once `transcript` was written from the recording instead. */
  liveCaptions?: string;
  typedReason?: string;
}

/** `review`: a person has to read it. `blank`: nothing was given, so there is nothing to read. */
export type MarkState = 'right' | 'wrong' | 'review' | 'blank';

export function markOf(q: MarkedQuestion, a: GivenAnswer = {}): MarkState {
  if (AUTO_MARKED.includes(q.type)) {
    const picked = a.optionIds || [];
    if (!picked.length) return 'blank';
    const key = q.correctOptionIds || [];
    if (!key.length) return 'review';
    return new Set(picked).size === new Set(key).size && picked.every((id) => key.includes(id)) ? 'right' : 'wrong';
  }
  return [a.text, a.link, a.fileUrl, a.videoUrl].some((v) => v?.trim()) ? 'review' : 'blank';
}

/** What a reviewer gave one answer. `note` is for staff only. */
export interface AnswerMark { points?: number | null; note?: string | null; by?: string | null; at?: string }
export type AnswerMarks = Record<string, AnswerMark>;

/** A person has to mark this answer: it isn't marked by itself, carries points, and something was given. */
export const needsMark = (q: MarkedQuestion, a?: GivenAnswer) => !AUTO_MARKED.includes(q.type) && (Number(q.points) || 0) > 0 && markOf(q, a) === 'review';

/** How far the marking of one submission is. `total` is what the marks add up to so far. */
export function markingProgress(questions: MarkedQuestion[], answers: Record<string, GivenAnswer>, marks: AnswerMarks, autoScore: number) {
  const needed = questions.filter((q) => needsMark(q, answers[q.id]));
  const left = needed.filter((q) => marks[q.id]?.points == null);
  const given = needed.reduce((sum, q) => sum + (Number(marks[q.id]?.points) || 0), 0);
  return { needed, left, given, total: autoScore + given };
}

export interface MarkingSummary {
  /** Points marked by themselves: earned (the server's figure) and available. */
  autoMax: number;
  right: number;
  autoCount: number;
  /** Points a person gives. */
  reviewMax: number;
  reviewCount: number;
  blankCount: number;
}

export function markingSummary(questions: MarkedQuestion[], answers: Record<string, GivenAnswer>): MarkingSummary {
  const s: MarkingSummary = { autoMax: 0, right: 0, autoCount: 0, reviewMax: 0, reviewCount: 0, blankCount: 0 };
  for (const q of questions) {
    const mark = markOf(q, answers[q.id]);
    const points = Number(q.points) || 0;
    if (AUTO_MARKED.includes(q.type)) { s.autoMax += points; s.autoCount += 1; if (mark === 'right') s.right += 1; }
    else { s.reviewMax += points; if (mark === 'review') s.reviewCount += 1; }
    if (mark === 'blank') s.blankCount += 1;
  }
  return s;
}
