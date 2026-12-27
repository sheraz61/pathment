'use client';

import { useState } from 'react';
import { MarkPad, MarkingGuide } from '@/components/admin/MarkPad';
import { Answer } from '@/components/admin/SubmissionReview';
import { QuestionText } from '@/components/shared/QuestionText';
import { needsMark } from '@/lib/assessments/marking';
import { promptPlain } from '@/lib/assessments/prompt';
import type { CohortReview, ReviewSubmissionRow } from '@/lib/services/intake-api';

const PAGE = 10;

/** One question, everybody's answer to it: the fairest way to mark, and the quickest. */
export function ReviewByQuestion({ review, nameOf, onSave, onOpen }: {
  review: CohortReview;
  nameOf: (s: ReviewSubmissionRow) => string;
  onSave: (submissionId: string, questionId: string, data: { points?: number; note?: string }) => void;
  onOpen: (submissionId: string) => void;
}) {
  const items = review.assessments.flatMap((a) => a.questions.map((q, i) => {
    const rows = review.submissions.filter((s) => s.assessmentId === a.id && needsMark(q, s.answers[q.id]));
    return { q, n: i + 1, paper: a.title, rows, marked: rows.filter((s) => s.marks[q.id]?.points != null).length };
  })).filter((x) => x.rows.length > 0);

  const [picked, setPicked] = useState<string | null>(() => (items.find((x) => x.marked < x.rows.length) || items[0])?.q.id ?? null);
  const [count, setCount] = useState(PAGE);
  // Who was still unmarked when this was switched on: a card must not vanish under the cursor as it is marked.
  const [only, setOnly] = useState<Set<string> | null>(null);
  const item = items.find((x) => x.q.id === picked) || items[0];
  if (!item) return <p className="rounded-xl border border-slate-200 bg-card p-8 text-center text-sm text-slate-500">No answers need a person to mark them.</p>;

  const { q } = item;
  const unmarked = () => new Set(item.rows.filter((s) => s.marks[q.id]?.points == null).map((s) => s.id));
  const rows = only ? item.rows.filter((s) => only.has(s.id)) : item.rows;
  const choose = (id: string) => { setPicked(id); setCount(PAGE); setOnly(null); };

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Question" className="flex flex-wrap gap-2">
        {items.map((x) => (
          <button key={x.q.id} type="button" aria-pressed={x.q.id === q.id} onClick={() => choose(x.q.id)} title={promptPlain(x.q.prompt)}
            className={`rounded-lg border px-3 py-2 text-sm font-medium ${x.q.id === q.id ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-card text-slate-700 hover:border-slate-300'}`}>
            {review.assessments.length > 1 ? `${x.paper}: ` : ''}Question {x.n} <span className="tabular-nums opacity-80">{x.marked}/{x.rows.length}</span>
          </button>
        ))}
      </div>

      <div className="grid gap-6 rounded-xl border border-slate-200 bg-card p-5 lg:grid-cols-2">
        <QuestionText prompt={q.prompt} />
        <MarkingGuide question={q} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="tabular-nums text-slate-600">{item.marked} of {item.rows.length} answers marked</p>
        <label className="inline-flex items-center gap-2 text-slate-600">
          <input type="checkbox" checked={!!only} onChange={(e) => { setOnly(e.target.checked ? unmarked() : null); setCount(PAGE); }} className="h-4 w-4 accent-brand-600" />
          Only answers without a mark
        </label>
      </div>

      <ol className="space-y-3">
        {rows.slice(0, count).map((s) => (
          <li key={`${s.id}-${q.id}`} className="grid gap-5 rounded-xl border border-slate-200 bg-card p-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="min-w-0 space-y-2">
              <button type="button" onClick={() => onOpen(s.id)} className="text-sm font-medium text-slate-900 hover:text-brand-700 hover:underline">{nameOf(s)}</button>
              <Answer q={q} a={s.answers[q.id] || {}} />
            </div>
            <MarkPad question={q} mark={s.marks[q.id]} suggestion={s.aiDraft?.perQuestion?.[q.id]} onSave={(data) => onSave(s.id, q.id, data)} />
          </li>
        ))}
      </ol>
      {rows.length === 0 && <p className="rounded-xl border border-slate-200 bg-card p-8 text-center text-sm text-slate-500">Every answer to this question has a mark.</p>}
      {rows.length > count && (
        <button type="button" onClick={() => setCount((n) => n + PAGE)} className="w-full rounded-lg border border-slate-200 bg-card py-2.5 text-sm font-medium text-slate-700 hover:border-slate-300">
          Show {Math.min(PAGE, rows.length - count)} more
        </button>
      )}
    </div>
  );
}
