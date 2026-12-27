'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronDown, Loader2, Minus, ShieldCheck, Sparkles, X, XCircle } from 'lucide-react';
import { MarkPad, MarkingGuide } from '@/components/admin/MarkPad';
import { Answer } from '@/components/admin/SubmissionReview';
import { fmtDuration, ProctorSummary } from '@/components/proctoring/ProctorSummary';
import { QuestionText } from '@/components/shared/QuestionText';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { AUTO_MARKED, markingProgress, markOf, type MarkedQuestion } from '@/lib/assessments/marking';
import { promptPlain } from '@/lib/assessments/prompt';
import { attemptRisk, buildTimeline, leaveTotals } from '@/lib/proctoring/review';
import { applicationApi, type CohortReview, type ReviewSubmissionRow } from '@/lib/services/intake-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

type Proctor = Parameters<typeof ProctorSummary>[0]['proctor'];
const num = (v: unknown) => String(Math.round((Number(v) || 0) * 100) / 100);
const RISK_TEXT = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' };

/** How the attempt went, in one line; the pictures and the log open under it. */
function Proctoring({ applicationId, minutes }: { applicationId: string; minutes: number | null }) {
  const [state, setState] = useState<'loading' | 'failed' | Proctor | null>('loading');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    applicationApi.get(applicationId)
      .then((res: unknown) => { if (live) setState((res as { data?: { submission?: { proctor?: Proctor } } })?.data?.submission?.proctor || null); })
      .catch(() => { if (live) setState('failed'); });
    return () => { live = false; };
  }, [applicationId]);

  const took = minutes !== null ? `Took ${minutes} min` : '';
  if (state === 'loading' || state === 'failed' || state === null) {
    const text = state === 'loading' ? 'Loading the proctoring record' : state === 'failed' ? 'The proctoring record could not be loaded' : 'No proctoring record';
    return <p className="px-5 py-3 text-sm text-slate-500">{[text, took].filter(Boolean).join('. ')}.</p>;
  }
  const rows = buildTimeline(state.flags || [], state.snapshots);
  const away = leaveTotals(rows);
  const risk = attemptRisk(rows);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm text-slate-600">
        <span className={`inline-flex items-center gap-1.5 font-medium ${risk === 'high' ? 'text-red-700 dark:text-red-300' : risk === 'medium' ? 'text-amber-800 dark:text-amber-200' : 'text-emerald-700 dark:text-emerald-300'}`}>
          <ShieldCheck className="h-4 w-4" />{RISK_TEXT[risk]}
        </span>
        <span className="flex-1">
          {away.left ? `Left the page ${away.left} time${away.left === 1 ? '' : 's'}, ${fmtDuration(away.awayMs)} in total.` : 'Never left the page.'}{took && ` ${took}.`}
        </span>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline">
          {open ? 'Hide' : 'See'} pictures and log<ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {open && <div className="px-5 pb-4"><ProctorSummary proctor={state} screenRequired submitted /></div>}
    </div>
  );
}

function QuestionLink({ q, n, state, points, current, onPick }: {
  q: MarkedQuestion; n: number; state: 'todo' | 'done' | 'right' | 'wrong' | 'blank'; points: string; current: boolean; onPick: () => void;
}) {
  const icon = state === 'done' || state === 'right' ? <Check className="h-3.5 w-3.5" /> : state === 'wrong' ? <X className="h-3.5 w-3.5" /> : state === 'blank' ? <Minus className="h-3.5 w-3.5" /> : null;
  const label = { todo: 'No mark yet', done: 'Marked', right: 'Correct', wrong: 'Wrong', blank: 'No answer' }[state];
  return (
    <button type="button" aria-current={current ? 'true' : undefined} onClick={onPick} title={promptPlain(q.prompt)}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm ${current ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-50 dark:hover:bg-white/5'}`}>
      <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${current ? 'bg-white/20' : state === 'todo' ? 'border border-dashed border-amber-400' : state === 'wrong' ? 'bg-rose-100 text-rose-700' : state === 'blank' ? 'bg-slate-100 text-slate-500' : 'bg-emerald-100 text-emerald-700'}`}>
        {icon}<span className="sr-only">{label}</span>
      </span>
      <span className="min-w-0 flex-1 truncate">Question {n}</span>
      <span className="shrink-0 text-xs tabular-nums opacity-80">{points}</span>
    </button>
  );
}

/** One applicant's whole paper: the questions, the answer, and the mark beside it. */
export function ReviewByPerson({ review, submission, name, saving, onSave, onNext, onPrev, nextLabel, onChanged }: {
  review: CohortReview;
  submission: ReviewSubmissionRow;
  name: string;
  saving: boolean;
  onSave: (submissionId: string, questionId: string, data: { points?: number; note?: string }) => void;
  onNext: () => void;
  onPrev: () => void;
  nextLabel: string;
  /** After something changed outside the marks (AI suggestions, a decision). */
  onChanged: () => Promise<void> | void;
}) {
  const confirm = useConfirm();
  const paper = review.assessments.find((a) => a.id === submission.assessmentId);
  const questions = paper?.questions || [];
  const { answers, marks, application } = submission;
  const auto = Number(submission.autoScore) || 0;
  const max = Number(submission.maxScore) || questions.reduce((s, q) => s + (Number(q.points) || 0), 0);
  const p = markingProgress(questions, answers, marks, auto);
  const needed = new Set(p.needed.map((q) => q.id));
  const autoQs = questions.filter((q) => !needed.has(q.id));
  const autoMax = questions.filter((q) => AUTO_MARKED.includes(q.type)).reduce((s, q) => s + (Number(q.points) || 0), 0);

  const [current, setCurrent] = useState<string | null>(() => (p.left[0] || p.needed[0] || questions[0])?.id ?? null);
  const [showAuto, setShowAuto] = useState(p.needed.length === 0);
  const [busy, setBusy] = useState<'ai' | 'accept' | 'reject' | 'score' | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const index = questions.findIndex((q) => q.id === current);
  const q = questions[index];
  const scored = submission.totalScore != null;
  const decided = application.status === 'accepted' || application.status === 'rejected';
  // A total typed by hand or taken from the AI, which the marks don't add up to (yet).
  const otherTotal = scored && (p.left.length > 0 || Number(submission.totalScore) !== p.total);

  const nextUnmarked = () => {
    const rest = p.left.filter((x) => x.id !== current);
    const after = rest.find((x) => questions.indexOf(x) > index) || rest[0];
    if (after) setCurrent(after.id);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, audio, video, [contenteditable="true"], [role="dialog"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const list = p.needed.length ? p.needed : questions;
        const at = list.findIndex((x) => x.id === current);
        const to = list[at + (e.key === 'ArrowDown' ? 1 : -1)];
        if (to) { e.preventDefault(); setCurrent(to.id); }
      } else if (q && needed.has(q.id) && /^[0-9]$/.test(e.key) && Number(q.points) < 10 && Number(e.key) <= Number(q.points)) {
        e.preventDefault();
        onSave(submission.id, q.id, { points: Number(e.key) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const act = async (kind: NonNullable<typeof busy>, run: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(kind);
    try { await run(); toast.success(done); setRejecting(false); await onChanged(); } catch (e) { toast.error(extractApiErrorMessage(e, failed)); } finally { setBusy(null); }
  };
  const accept = async () => {
    const ok = await confirm({ title: `Accept ${name}?`, description: `They are emailed an invitation to the programme now, at ${application.email}.`, confirmLabel: 'Accept and invite' });
    if (ok) await act('accept', () => applicationApi.accept(application.id), 'Accepted. The invitation is on its way.', 'Could not accept the application');
  };

  const minutes = submission.startedAt && submission.submittedAt
    ? Math.max(1, Math.round((new Date(submission.submittedAt).getTime() - new Date(submission.startedAt).getTime()) / 60000)) : null;
  const link = (x: MarkedQuestion) => {
    const pts = num(x.points);
    const mark = marks[x.id]?.points;
    const state = needed.has(x.id) ? (mark != null ? 'done' : 'todo') : markOf(x, answers[x.id]);
    const earned = needed.has(x.id) ? (mark != null ? num(mark) : '–') : state === 'right' ? pts : '0';
    return <li key={x.id}><QuestionLink q={x} n={questions.indexOf(x) + 1} state={state === 'review' ? 'blank' : state} points={`${earned}/${pts}`} current={x.id === current} onPick={() => setCurrent(x.id)} /></li>;
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          <h2 className="truncate text-lg font-semibold text-slate-900">{name}</h2>
          <p className="truncate text-sm text-slate-500">{application.email}{review.assessments.length > 1 && paper ? ` · ${paper.title}` : ''}</p>
        </div>
        {p.needed.length > 0 && (
          <button type="button" disabled={busy !== null} onClick={() => void act('ai', () => applicationApi.aiGradeSubmission(submission.id), 'AI suggestions are ready', 'The AI could not read these answers')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm font-medium text-slate-700 hover:border-slate-300 disabled:opacity-50">
            {busy === 'ai' ? <Loader2 className="h-4 w-4 animate-spin text-brand-600" /> : <Sparkles className="h-4 w-4 text-violet-600" />}{submission.aiDraft ? 'Suggest again' : 'Get AI suggestions'}
          </button>
        )}
        <div className="flex gap-1.5">
          <button type="button" onClick={onPrev} aria-label="Previous person" className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 text-slate-600 hover:border-slate-300"><ArrowLeft className="h-4 w-4" /></button>
          <button type="button" onClick={onNext} aria-label="Next person" className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 text-slate-600 hover:border-slate-300"><ArrowRight className="h-4 w-4" /></button>
        </div>
      </div>

      {paper?.proctored && <div className="border-b border-slate-200"><Proctoring applicationId={application.id} minutes={minutes} /></div>}

      <div className="grid lg:grid-cols-[12rem_minmax(0,1fr)] xl:grid-cols-[13rem_minmax(0,1fr)_18rem]">
        <nav aria-label="Questions" className="border-b border-slate-200 p-3 lg:border-b-0 lg:border-r">
          {p.needed.length > 0 && (
            <>
              <p className="px-2.5 pb-1.5 text-xs font-medium text-slate-500">You mark these</p>
              <ul className="space-y-0.5">{p.needed.map(link)}</ul>
            </>
          )}
          {autoQs.length > 0 && (
            <>
              <button type="button" aria-expanded={showAuto} onClick={() => setShowAuto((v) => !v)}
                className="mt-3 flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-500 hover:bg-slate-50 dark:hover:bg-white/5">
                <span>Already marked <span className="tabular-nums">{num(auto)}/{num(autoMax)}</span></span>
                <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${showAuto ? 'rotate-180' : ''}`} />
              </button>
              {showAuto && <ul className="space-y-0.5">{autoQs.map(link)}</ul>}
            </>
          )}
        </nav>

        {q ? (
          <>
            <div className="min-w-0 space-y-4 p-5">
              <div>
                <p className="mb-1.5 text-xs font-medium text-slate-500">Question {index + 1}{typeof q.config?.section === 'string' && q.config.section ? ` · ${q.config.section}` : ''}</p>
                <QuestionText prompt={q.prompt} />
              </div>
              <div>
                {!AUTO_MARKED.includes(q.type) && <p className="mb-1.5 text-xs font-semibold text-slate-500">Their answer</p>}
                <Answer key={`${submission.id}-${q.id}`} q={q} a={answers[q.id] || {}} />
              </div>
            </div>
            <aside className="space-y-5 border-t border-slate-200 p-5 lg:col-start-2 xl:col-start-auto xl:border-l xl:border-t-0">
              {needed.has(q.id) ? (
                <>
                  <MarkPad key={`${submission.id}-${q.id}`} question={q} mark={marks[q.id]} suggestion={submission.aiDraft?.perQuestion?.[q.id]} onSave={(data) => onSave(submission.id, q.id, data)} />
                  <MarkingGuide question={q} />
                </>
              ) : (
                <p className="text-sm leading-relaxed text-slate-600">{AUTO_MARKED.includes(q.type) ? 'Marked automatically.' : 'Nothing was answered, so this earns 0.'}</p>
              )}
            </aside>
          </>
        ) : <p className="p-8 text-sm text-slate-500">This assessment has no questions.</p>}
      </div>

      {rejecting && (
        <div className="space-y-2 border-t border-slate-200 px-5 py-4">
          <label htmlFor="reject-reason" className="block text-sm font-medium text-slate-900">Reason for rejecting {name}</label>
          <p className="text-xs text-slate-500">The applicant can see this.</p>
          <textarea id="reject-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRejecting(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:border-slate-300">Cancel</button>
            <button type="button" disabled={busy !== null} onClick={() => void act('reject', () => applicationApi.reject(application.id, reason.trim() || undefined), 'Application rejected', 'Could not reject the application')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50">
              {busy === 'reject' && <Loader2 className="h-4 w-4 animate-spin text-white" />}Reject
            </button>
          </div>
        </div>
      )}

      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-b-xl border-t border-slate-200 bg-card px-5 py-3.5">
        <div aria-live="polite" className="min-w-0 flex-1">
          <p className="tabular-nums"><span className="text-xl font-semibold text-slate-900">{num(p.total)}</span><span className="text-sm text-slate-500"> / {num(max)}</span></p>
          <p className="text-xs text-slate-500">
            {saving ? 'Saving' : p.left.length ? `${p.left.length} answer${p.left.length === 1 ? '' : 's'} left to mark` : scored ? 'Final score saved' : 'Ready to save'}
            {otherTotal && `. The saved score is ${num(submission.totalScore)} until every answer has your mark`}
          </p>
        </div>
        {decided ? (
          <span className="text-sm font-medium text-slate-600">{application.status === 'accepted' ? 'Accepted' : 'Rejected'}</span>
        ) : scored && !p.left.length && !rejecting && (
          <>
            <button type="button" disabled={busy !== null || saving} onClick={() => setRejecting(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3.5 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"><XCircle className="h-4 w-4" />Reject</button>
            <button type="button" disabled={busy !== null || saving} onClick={() => void accept()} className="inline-flex items-center gap-1.5 rounded-lg border border-brand-600 px-3.5 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50 disabled:opacity-50">
              {busy === 'accept' ? <Loader2 className="h-4 w-4 animate-spin text-brand-600" /> : <CheckCircle2 className="h-4 w-4" />}Accept
            </button>
          </>
        )}
        {p.left.length > 0 && !(p.left.length === 1 && p.left[0].id === current) ? (
          <button type="button" onClick={nextUnmarked} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">Next answer<ArrowRight className="h-4 w-4" /></button>
        ) : !p.left.length && !scored && p.needed.length === 0 ? (
          <button type="button" disabled={busy !== null} onClick={() => void act('score', () => applicationApi.gradeSubmission(submission.id, { manualScore: 0, totalScore: auto }), 'Score saved', 'Could not save the score')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy === 'score' && <Loader2 className="h-4 w-4 animate-spin text-white" />}Save score
          </button>
        ) : (
          <button type="button" onClick={onNext} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">{nextLabel}<ArrowRight className="h-4 w-4" /></button>
        )}
      </div>
    </div>
  );
}
