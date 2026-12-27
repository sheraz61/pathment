'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { ReviewByPerson } from '@/components/admin/ReviewByPerson';
import { ReviewByQuestion } from '@/components/admin/ReviewByQuestion';
import { applicationApi, type CohortReview, type ReviewSubmissionRow } from '@/lib/services/intake-api';
import type { AnswerMarks } from '@/lib/assessments/marking';
import { workspacePath } from '@/lib/services/workspace-scope';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

const nameOf = (s: ReviewSubmissionRow) => [s.application.firstName, s.application.lastName].filter(Boolean).join(' ') || s.application.email;
const toScore = (s: ReviewSubmissionRow) => s.totalScore == null;

/** Marking an intake's assessments: person by person, or one question across everybody. */
export default function ReviewAnswersPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ application?: string }> }) {
  const { id } = use(params);
  const { application: wanted } = use(searchParams);
  const [review, setReview] = useState<CohortReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'person' | 'question'>('person');
  const [openId, setOpenId] = useState<string | null>(null);
  // How many saves are on their way, by submission.
  const [pending, setPending] = useState<Record<string, number>>({});
  const queue = useRef<Record<string, Promise<void>>>({});
  const waiting = useRef<Record<string, number>>({});
  // What the server holds, to go back to when a save fails.
  const stored = useRef<Record<string, AnswerMarks>>({});

  const load = useCallback(async () => {
    try {
      const got = await applicationApi.review(id);
      stored.current = Object.fromEntries(got.submissions.map((s) => [s.id, s.marks]));
      setReview(got);
      // Chosen once: the person on screen must not change because they just got their last mark.
      setOpenId((cur) => cur ?? (got.submissions.find((s) => s.application.id === wanted) || got.submissions.find(toScore) || got.submissions[0])?.id ?? null);
      setError(null);
    } catch (e) { setError(extractApiErrorMessage(e, 'Could not load the submissions')); }
  }, [id, wanted]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the first load
  useEffect(() => { void load(); }, [load]);

  /** Shown at once, then saved in the order it was given, so a quick change of mind never lands first. */
  const save = useCallback((submissionId: string, questionId: string, data: { points?: number; note?: string }) => {
    const patch = (change: (s: ReviewSubmissionRow) => ReviewSubmissionRow) =>
      setReview((r) => r && { ...r, submissions: r.submissions.map((s) => (s.id === submissionId ? change(s) : s)) });
    const count = (by: number) => {
      waiting.current[submissionId] = (waiting.current[submissionId] || 0) + by;
      setPending({ ...waiting.current });
    };
    patch((s) => ({ ...s, marks: { ...s.marks, [questionId]: { ...s.marks[questionId], ...data } } }));
    count(1);
    queue.current[submissionId] = (queue.current[submissionId] || Promise.resolve()).then(async () => {
      try {
        const saved = await applicationApi.markAnswer(submissionId, questionId, data);
        stored.current[submissionId] = saved.marks;
        count(-1);
        // With another save behind it, the screen is already ahead of this answer.
        const last = !waiting.current[submissionId];
        patch((s) => ({ ...s, ...(last ? { marks: saved.marks } : {}), status: saved.status, totalScore: saved.totalScore }));
      } catch (e) {
        count(-1);
        // A mark that was not saved must not stay on screen looking saved.
        patch((s) => ({ ...s, marks: { ...s.marks, [questionId]: stored.current[submissionId]?.[questionId] || {} } }));
        toast.error(`${'points' in data ? 'That mark' : 'That note'} was not saved. ${extractApiErrorMessage(e, 'Please try again')}`);
      }
    });
  }, []);

  const back = (
    <Link href={workspacePath(`/admin/cohorts/${id}`)} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
      <ArrowLeft className="h-4 w-4" />Back to {review?.cohort.name || 'the intake'}
    </Link>
  );
  if (!review) {
    return (
      <div className="space-y-6">
        {back}
        {error ? (
          <div role="alert" className="rounded-xl border border-slate-200 bg-card p-8 text-center">
            <p className="text-sm text-slate-700">{error}</p>
            <button type="button" onClick={() => void load()} className="mt-3 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">Try again</button>
          </div>
        ) : <div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-label="Loading" /></div>}
      </div>
    );
  }

  const rows = review.submissions;
  const scored = rows.filter((s) => !toScore(s)).length;
  const current = rows.find((s) => s.id === openId) || rows[0];
  const at = current ? rows.indexOf(current) : -1;
  // Whoever still needs a score comes first; once nobody does, simply the next one.
  const others = at < 0 ? [] : [...rows.slice(at + 1), ...rows.slice(0, at)];
  const nextToScore = others.find(toScore);
  const step = (to?: ReviewSubmissionRow) => { if (to) { setOpenId(to.id); window.scrollTo({ top: 0 }); } };

  return (
    <div className="space-y-5">
      {back}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Review answers</h1>
          <p className="mt-1 text-sm tabular-nums text-slate-500">
            {scored} of {rows.length} scored{review.running ? `. ${review.running} still answering` : ''}
          </p>
        </div>
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {mode === 'person' && current && (
              <select aria-label="Applicant" value={current.id} onChange={(e) => setOpenId(e.target.value)}
                className="max-w-64 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500">
                {rows.map((s) => <option key={s.id} value={s.id}>{nameOf(s)}{toScore(s) ? '' : ` (${Number(s.totalScore)})`}</option>)}
              </select>
            )}
            <div role="group" aria-label="Mark by" className="flex rounded-lg border border-slate-200 bg-card p-0.5">
              {([['person', 'By person'], ['question', 'By question']] as const).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={mode === key} onClick={() => setMode(key)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium ${mode === key ? 'bg-brand-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}>{label}</button>
              ))}
            </div>
          </div>
        )}
      </div>

      {!current ? (
        <p className="rounded-xl border border-slate-200 bg-card p-8 text-center text-sm text-slate-500">Nobody has submitted an assessment yet.</p>
      ) : mode === 'question' ? (
        <ReviewByQuestion review={review} nameOf={nameOf} onSave={save} onOpen={(sid) => { setOpenId(sid); setMode('person'); window.scrollTo({ top: 0 }); }} />
      ) : (
        <ReviewByPerson key={current.id} review={review} submission={current} name={nameOf(current)} saving={!!pending[current.id]} onSave={save}
          onNext={() => step(nextToScore || others[0])} onPrev={() => step(others[others.length - 1])} nextLabel={nextToScore ? 'Next to score' : 'Next person'} onChanged={load} />
      )}
    </div>
  );
}
