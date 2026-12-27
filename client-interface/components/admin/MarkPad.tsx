'use client';

import { useId, useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import type { AnswerMark, MarkedQuestion } from '@/lib/assessments/marking';

export interface AiSuggestion { suggestedPoints?: number; note?: string | null }

/** Past this many points a row of buttons is harder to hit than a number box. */
const MAX_BUTTONS = 20;

/** Give one answer its points: a button for each, the AI's suggestion, and a private note. */
export function MarkPad({ question, mark, suggestion, onSave }: {
  question: MarkedQuestion;
  mark?: AnswerMark;
  suggestion?: AiSuggestion;
  onSave: (data: { points?: number; note?: string }) => void;
}) {
  const id = useId();
  const max = Number(question.points) || 0;
  const points = mark?.points ?? null;
  const [note, setNote] = useState(mark?.note || '');
  const [typed, setTyped] = useState(points != null ? String(points) : '');
  const steps = Array.from({ length: Math.floor(max) + 1 }, (_, i) => i);
  if (max % 1) steps.push(max);
  const suggested = suggestion?.suggestedPoints;
  const typedOk = typed !== '' && Number(typed) >= 0 && Number(typed) <= max && Number.isInteger(Number(typed) * 2);

  return (
    <div className="space-y-3">
      <p className="flex items-baseline justify-between text-sm font-medium text-slate-900">
        <span>Your mark</span>
        <span aria-live="polite" className="tabular-nums text-slate-600">{points != null ? `${points} / ${max}` : `out of ${max}`}</span>
      </p>
      {max <= MAX_BUTTONS ? (
        <div role="group" aria-label={`Points out of ${max}`} className="flex flex-wrap gap-1.5">
          {steps.map((n) => (
            <button key={n} type="button" aria-pressed={points === n} aria-label={`${n} out of ${max}`} onClick={() => onSave({ points: n })}
              className={`h-9 min-w-9 rounded-lg border px-1.5 text-sm font-medium tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${points === n
                ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-card text-slate-700 hover:border-brand-300 hover:bg-brand-50'}`}>
              {n}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <input type="number" min={0} max={max} step="0.5" value={typed} aria-label={`Points out of ${max}`} onChange={(e) => setTyped(e.target.value)}
            className="w-24 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-500" />
          <button type="button" disabled={!typedOk} onClick={() => onSave({ points: Number(typed) })}
            className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">Save mark</button>
        </div>
      )}
      {suggested != null && (
        <div className="rounded-lg bg-violet-50 px-3 py-2.5 text-sm text-violet-800 dark:bg-violet-500/10 dark:text-violet-200">
          <p className="flex items-center gap-1.5 font-medium"><Sparkles className="h-3.5 w-3.5 shrink-0" />AI suggests {suggested} of {max}</p>
          {suggestion?.note && <p className="mt-0.5 leading-relaxed">{suggestion.note}</p>}
          {points === suggested
            ? <p className="mt-1.5 inline-flex items-center gap-1 text-xs"><Check className="h-3.5 w-3.5" />Same as your mark</p>
            : (
              <button type="button" onClick={() => onSave({ points: suggested })}
                className="mt-2 rounded-md border border-violet-300 bg-card px-2.5 py-1 text-xs font-medium text-violet-800 hover:bg-violet-100 dark:border-violet-500/40 dark:text-violet-200">
                Use this mark
              </button>
            )}
        </div>
      )}
      <div>
        <label htmlFor={`${id}-note`} className="mb-1 block text-xs text-slate-500">Note for your team (optional)</label>
        <textarea id={`${id}-note`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)}
          onBlur={() => { if (note.trim() !== (mark?.note || '')) onSave({ note: note.trim() }); }}
          className="w-full resize-y rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
      </div>
    </div>
  );
}

/** What earns the points, always in view while marking. */
export function MarkingGuide({ question }: { question: MarkedQuestion }) {
  if (!question.rubric) return null;
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-slate-500">How to mark this</p>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-600">{question.rubric}</p>
    </div>
  );
}
