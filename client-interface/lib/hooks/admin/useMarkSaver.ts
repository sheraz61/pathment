'use client';

import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { applicationApi } from '@/lib/services/intake-api';
import type { AnswerMarks } from '@/lib/assessments/marking';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

export interface Marked { marks: AnswerMarks; status: string; totalScore?: number | string | null }
export interface MarkChange { points?: number; note?: string }

/**
 * Saving marks, the same way wherever answers are marked: shown at once, then
 * saved in the order they were given, so a quick change of mind never lands first.
 * `patch` changes the submission on screen (and does nothing if it is not there).
 */
export function useMarkSaver(patch: (submissionId: string, change: (s: Marked) => Partial<Marked>) => void, onScored?: () => void) {
  // How many saves are on their way, by submission.
  const [pending, setPending] = useState<Record<string, number>>({});
  const queue = useRef<Record<string, Promise<void>>>({});
  const waiting = useRef<Record<string, number>>({});
  // What the server holds, to go back to when a save fails.
  const stored = useRef<Record<string, AnswerMarks>>({});

  /** Call with what the server sent whenever submissions are loaded. */
  const loaded = useCallback((submissionId: string, marks: AnswerMarks) => { stored.current[submissionId] = marks; }, []);

  const save = useCallback((submissionId: string, questionId: string, data: MarkChange) => {
    const count = (by: number) => {
      waiting.current[submissionId] = (waiting.current[submissionId] || 0) + by;
      setPending({ ...waiting.current });
    };
    patch(submissionId, (s) => ({ marks: { ...s.marks, [questionId]: { ...s.marks[questionId], ...data } } }));
    count(1);
    queue.current[submissionId] = (queue.current[submissionId] || Promise.resolve()).then(async () => {
      try {
        const saved = await applicationApi.markAnswer(submissionId, questionId, data);
        stored.current[submissionId] = saved.marks;
        count(-1);
        // With another save behind it, the screen is already ahead of this answer.
        const last = !waiting.current[submissionId];
        patch(submissionId, () => ({ ...(last ? { marks: saved.marks } : {}), status: saved.status, totalScore: saved.totalScore }));
        if (last && saved.left === 0 && data.points !== undefined) onScored?.();
      } catch (e) {
        count(-1);
        // A mark that was not saved must not stay on screen looking saved.
        patch(submissionId, (s) => ({ marks: { ...s.marks, [questionId]: stored.current[submissionId]?.[questionId] || {} } }));
        toast.error(`${'points' in data ? 'That mark' : 'That note'} was not saved. ${extractApiErrorMessage(e, 'Please try again')}`);
      }
    });
  }, [patch, onScored]);

  return { save, pending, loaded };
}
