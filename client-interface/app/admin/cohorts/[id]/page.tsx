'use client';

import { forwardRef, use, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { hasSubmitted, intakeCounts } from '@/lib/assessments/intake-counts';
import { rowActions, type RowAction } from '@/lib/assessments/row-actions';
import { compareValues, nextSort, type ColumnSort, type SortValue } from '@/lib/assessments/applicant-sort';
import { workspacePath } from '@/lib/services/workspace-scope';
import { toast } from 'sonner';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, Upload, Loader2, X, CheckCircle2, XCircle,
  Mail, Phone, Check, Link2, Copy, Power, ClipboardCheck, Pencil, Eye, CopyPlus, FormInput, Plus, Bot,
  Trash2, CalendarRange, Layers, RefreshCw, CheckSquare, Square, Search, Settings, ChevronDown, Columns3,
  FileText, Send, AlertTriangle, PenLine, MoreHorizontal, UserRound, ListChecks, Maximize2, type LucideIcon,
} from 'lucide-react';
import {
  useCohortApplications,
  type Application,
  type ApplicationStatus,
} from '@/lib/hooks/admin';
import { cohortApi, applicationApi } from '@/lib/services/intake-api';
import { assessmentApi, type Assessment } from '@/lib/services/assessment-api';
import { IntakeFormBuilder } from '@/components/admin/IntakeFormBuilder';
import { AssessmentDrawer } from '@/components/admin/AssessmentDrawer';
import { IntakeScoreToolbar } from '@/components/admin/IntakeScoreToolbar';
import { LevelCriteriaEditor } from '@/components/admin/LevelCriteriaEditor';
import { IntakeAutomationPanel } from '@/components/admin/IntakeAutomationPanel';
import { Drawer } from '@/components/shared/Drawer';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { tzList } from '@/components/shared/LocationPicker';
import { DeleteWithPreview } from '@/components/admin/DeleteWithPreview';
import { SelectMenu, type SelectOption } from '@/components/shared/SelectMenu';
import { SendAssessmentButton } from '@/components/admin/SendAssessmentButton';
import { AssessmentTimeRow, SetAssessmentTimeButton, describeTimes, hasOwnTime, intakeZone, type IntakeTimes } from '@/components/admin/AssessmentTimeDialog';
import { SubmissionProctoring, SubmissionReview } from '@/components/admin/SubmissionReview';
import { useMarkSaver, type Marked } from '@/lib/hooks/admin/useMarkSaver';
import { reviewNavigationAction } from '@/lib/utils/review-navigation-keys';
import { RemoveFromIntakePanel } from '@/components/admin/RemoveFromIntakePanel';
import RichTextEditor from '@/components/shared/RichTextEditor';
import { RichContent } from '@/components/shared/RichContent';
import { formatMomentIn, getBrowserTimeZone, isTimeZone, splitInZone, todayInZone, zonedToInstant, zonePlace } from '@/lib/utils/datetime';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { parseCsvToRows } from '@/lib/utils/csv-rows';
import type { IntakeFormField } from '@/lib/config/intakeFields';
import { Kiko } from '@/components/shared/Kiko';
import { shareableUrl } from '@/lib/services/workspace-scope';

/** Same level-key normalization the server uses, so locally-derived keys match
 *  what the server stores (and the assessment pool's level tags line up). */
function normLevels(labels: string[]): { key: string; label: string }[] {
  const seen = new Set<string>();
  const out: { key: string; label: string }[] = [];
  for (const raw of labels) {
    const label = String(raw || '').trim();
    if (!label) continue;
    let key = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || `level-${out.length + 1}`;
    if (seen.has(key)) { let n = 2; while (seen.has(`${key}-${n}`)) n += 1; key = `${key}-${n}`; }
    seen.add(key);
    out.push({ key, label });
  }
  return out;
}

const STATUS_TABS: { key: ApplicationStatus | 'all'; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  // Assigned an assessment but NOT submitted yet (was missing — rows showed this
  // status with no way to filter to them).
  { key: 'assessment_sent', label: 'Not submitted' },
  { key: 'under_review', label: 'Waiting for a decision' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'waitlisted', label: 'Waitlisted' },
  { key: 'withdrawn', label: 'Withdrawn' },
  { key: 'removed', label: 'Removed' },
];

const STATUS_CHIP: Record<ApplicationStatus, string> = {
  pending:         'bg-slate-100 text-slate-600',
  assessment_sent: 'bg-blue-50 text-blue-700',
  under_review:    'bg-amber-50 text-amber-700',
  accepted:        'bg-emerald-50 text-emerald-700',
  rejected:        'bg-rose-50 text-rose-700',
  waitlisted:      'bg-purple-50 text-purple-700',
  withdrawn:       'bg-slate-200 text-slate-500',
  removed:         'bg-slate-200 text-slate-500 line-through',
};

/** The assessment pipeline's steps, as the server names them (assessmentPipelineService). */
const STAGE_META: Record<string, { label: string; cls: string }> = {
  added: { label: 'Added', cls: 'bg-slate-100 text-slate-600' },
  assessment_sent: { label: 'Assessment sent', cls: 'bg-blue-50 text-blue-700' },
  opened: { label: 'Opened', cls: 'bg-sky-50 text-sky-700' },
  in_progress: { label: 'In progress', cls: 'bg-amber-50 text-amber-700' },
  submitted: { label: 'To score', cls: 'bg-violet-50 text-violet-700' },
  reviewed: { label: 'Scored', cls: 'bg-indigo-50 text-indigo-700' },
  accepted: { label: 'Accepted', cls: 'bg-emerald-50 text-emerald-700' },
  programme_invited: { label: 'Invited to programme', cls: 'bg-emerald-50 text-emerald-700' },
  joined: { label: 'Joined', cls: 'bg-emerald-100 text-emerald-800' },
  rejected: { label: 'Rejected', cls: 'bg-rose-50 text-rose-700' },
  withdrawn: { label: 'Withdrawn', cls: 'bg-slate-200 text-slate-500' },
  removed: { label: 'Removed', cls: 'bg-slate-200 text-slate-500 line-through' },
};

function StageChip({ stage }: { stage?: string }) {
  const meta = STAGE_META[stage || 'added'] || STAGE_META.added;
  return <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${meta.cls}`}>{meta.label}</span>;
}

/** A column title that sorts the table: once, reversed, then back to newest first. */
function SortHeader({ label, column, sort, onSort }: { label: string; column: string; sort: ColumnSort; onSort: (key: string) => void }) {
  const dir = sort?.key === column ? sort.dir : null;
  const Icon = dir === 'asc' ? ArrowUp : dir === 'desc' ? ArrowDown : ArrowUpDown;
  return (
    <th aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'} className="px-3 py-3 text-left font-medium">
      <button type="button" onClick={() => onSort(column)} title={`Sort by ${label}`}
        className={`group/sort inline-flex max-w-56 items-center gap-1 rounded hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${dir ? 'text-brand-700' : ''}`}>
        <span className="truncate">{label}</span>
        <Icon className={`h-3.5 w-3.5 shrink-0 ${dir ? '' : 'text-slate-300 group-hover/sort:text-slate-500'}`} aria-hidden="true" />
      </button>
    </th>
  );
}

/** The pipeline, step by step with dates — the steps not reached yet are dimmed. */
function PipelineTimeline({ timeline }: { timeline: { key: string; label: string; at: string | null; count?: number }[] }) {
  const lastReached = timeline.reduce((n, step, i) => (step.at ? i : n), 0);
  return (
    <ol className="space-y-1.5">
      {timeline.map((step, i) => {
        const reached = !!step.at;
        return (
          <li key={step.key} className={`flex items-center gap-2.5 text-xs ${reached ? 'text-slate-700' : 'text-slate-300'}`}>
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${reached ? (i === lastReached ? 'bg-brand-600 ring-4 ring-brand-100 dark:ring-brand-500/20' : 'bg-emerald-500') : 'bg-slate-200'}`} />
            <span className="w-36 shrink-0 font-medium">{step.label}{step.key === 'assessment_sent' && (step.count || 0) > 1 ? ` (${step.count}×)` : ''}</span>
            <span className="tabular-nums">{step.at ? new Date(step.at).toLocaleString() : '—'}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The public apply URL for a slug. Same shape the settings form shows. */
function applyUrlFor(slug: string) {
  return shareableUrl(`/apply/${slug}`);
}

/** "3 Mar – 21 Mar", "Opens 3 Mar", "Until 21 Mar", or "Always open". */
function applyWindowLabel(cohort: any) {
  const fmt = (v?: string | null) =>
    v ? new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : null;
  const from = fmt(cohort?.applyOpensAt);
  const to = fmt(cohort?.applyClosesAt);
  if (from && to) return `${from} – ${to}`;
  if (from) return `Opens ${from}`;
  if (to) return `Until ${to}`;
  return 'Always open';
}

/** The level an applicant counts as for filtering: set, else their own pick, else the recommendation. */
function levelOf(a: Application) {
  return a.level || a.selfSelectedLevel || a.recommendedLevel || '';
}

function fullName(a: Application) {
  return `${a.firstName ?? ''} ${a.lastName ?? ''}`.trim() || a.email;
}

/** Email one person their assessment link, and say what happened. */
async function emailAssessment(app: Application) {
  try {
    const res: { data?: { sent: { email: string; warning?: string }[]; skipped: { email?: string; reason: string }[] } } = await applicationApi.sendAssessment(app.cohortId, [app.id]);
    const out = res?.data;
    const warning = out?.sent[0]?.warning;
    if (!out?.sent.length) toast.error(out?.skipped[0]?.reason || 'Not sent');
    else if (warning) toast.message(`The email to ${app.email} wasn't delivered. Check the address and resend. ${warning.replace(/^Email not delivered /, '')}`);
    else toast.success(`Assessment sent to ${app.email}`);
  } catch (e) {
    toast.error(extractApiErrorMessage(e, 'Could not send the assessment'));
  }
}

const ROW_ACTION: Record<RowAction, { label: string; icon: LucideIcon }> = {
  mark: { label: 'Mark', icon: PenLine },
  review: { label: 'Review', icon: PenLine },
  view: { label: 'View', icon: Eye },
  send: { label: 'Send', icon: Send },
  profile: { label: 'See their profile', icon: UserRound },
  progress: { label: 'Progress and notes', icon: ListChecks },
  full_screen: { label: 'Review in full screen', icon: Maximize2 },
  accept: { label: 'Accept and invite', icon: CheckCircle2 },
  reject: { label: 'Reject', icon: XCircle },
  remove: { label: 'Remove from intake', icon: Trash2 },
};

/** The next step for one person as a button, and the rest in a menu. */
function RowActions({ app, busy, onPick }: { app: Application; busy: boolean; onPick: (action: RowAction) => void }) {
  const { main, look, change } = rowActions(app);
  const Main = ROW_ACTION[main].icon;
  const item = (key: RowAction) => {
    const Icon = ROW_ACTION[key].icon;
    return (
      <DropdownMenuItem key={key} variant={key === 'reject' || key === 'remove' ? 'destructive' : 'default'} onSelect={() => onPick(key)} className="cursor-pointer gap-2.5 px-2.5 py-2">
        <Icon className="h-4 w-4" />{key === 'send' ? (app.assessmentInvitedAt ? 'Send the assessment again' : 'Send the assessment') : ROW_ACTION[key].label}
      </DropdownMenuItem>
    );
  };
  return (
    <div className="flex items-center gap-1">
      <button type="button" disabled={busy} onClick={() => onPick(main)} aria-label={`${ROW_ACTION[main].label} ${fullName(app)}`}
        className={`inline-flex min-w-21 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${main === 'mark' || main === 'send'
          ? 'border-brand-600 bg-brand-600 text-white hover:bg-brand-700' : 'border-slate-200 bg-card text-slate-700 hover:border-brand-300 hover:text-brand-700'}`}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Main className="h-3.5 w-3.5" />}{ROW_ACTION[main].label}
      </button>
      {look.length + change.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger disabled={busy} aria-label={`More actions for ${fullName(app)}`}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 data-[state=open]:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50">
            <MoreHorizontal className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {look.map(item)}
            {look.length > 0 && change.length > 0 && <DropdownMenuSeparator />}
            {change.map(item)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** Whether an element's content is wider than it, so it scrolls sideways. */
function useOverflows() {
  const [overflows, setOverflows] = useState(false);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const measure = () => setOverflows(el.scrollWidth > el.clientWidth + 1);
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, []);
  return [ref, overflows] as const;
}

/** Where the card opens: a tab, or straight at a decision. */
interface CardStart { tab?: CardTab; asking?: 'reject' | 'remove' }
type CardTab = 'profile' | 'assessment' | 'proctoring' | 'progress';

/** One applicant: who they are, what they answered, how the attempt went, and where they stand. */
function ApplicationDrawer({
  app, start, cohort, fields, place: listPlace, onStep, onClose, onUpdate, onAccept, onReject, levels, levelLabel, onRemoved, onUpdated,
}: {
  app: Application;
  start?: CardStart;
  /** For the assessment times everyone in the intake shares. */
  cohort: IntakeTimes;
  /** The intake's form, for the questions behind their answers. */
  fields?: { key: string; label: string }[];
  /** Where they stand in the list the card was opened from: 1 to `total`. */
  place: { at: number; total: number };
  /** To the person before (-1) or after (1). Undefined when there is nobody there. */
  onStep: { back?: () => void; next?: () => void };
  onClose: () => void;
  /** Every level this intake offers, so the placement panel can set any of them. */
  levels: { key: string; label: string }[];
  /** After a change made here (e.g. the assessment was sent), so the list reloads. */
  onUpdated?: () => void;
  /** After the applicant was taken out of the intake. */
  onRemoved: () => void;
  /** Level key → the admin's own label, for the placement panel. */
  levelLabel: (k: string) => string;
  onUpdate: (id: string, data: { status?: string; assessmentScore?: number; reviewerNotes?: string; decisionReason?: string }) => Promise<void>;
  onAccept: (id: string) => Promise<void>;
  onReject: (id: string, reason?: string) => Promise<void>;
}) {
  const [score, setScore] = useState(app.assessmentScore != null ? String(app.assessmentScore) : '');
  const [notes, setNotes] = useState(app.reviewerNotes ?? '');
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(start?.asking === 'reject');
  const [rejectReason, setRejectReason] = useState('');
  const [decReason, setDecReason] = useState(app.decisionReason ?? '');
  const decided = app.status === 'accepted' || app.status === 'rejected' || app.status === 'removed';
  const removed = app.status === 'removed';
  const [removing, setRemoving] = useState(start?.asking === 'remove');
  const stopRemoving = useCallback(() => setRemoving(false), []);
  const removeButton = (
    <button onClick={() => setRemoving(true)} disabled={busy}
      title="Take them out of the intake. This undoes their pool places, invitation and, if they joined, their clan and enrollment"
      className="mr-auto inline-flex items-center gap-1.5 px-3 py-2 text-sm text-slate-500 hover:text-rose-700 rounded-lg">
      <Trash2 className="w-4 h-4" /> Remove from intake
    </button>
  );

  // The submission, timeline and removal. Kept with whose it is: a slow answer
  // for the last person must never show under this one's name.
  const [loadedDetail, setDetail] = useState<{ id: string; data: any } | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const detail = loadedDetail?.id === app.id ? loadedDetail.data : null;
  const patchMarks = useCallback((submissionId: string, change: (s: Marked) => Partial<Marked>) => {
    setDetail((d) => {
      const sub = d?.data?.submission;
      return d && sub?.id === submissionId ? { ...d, data: { ...d.data, submission: { ...sub, ...change({ ...sub, marks: sub.marks || {} }) } } } : d;
    });
  }, []);
  /** The last mark writes the score, which moves them a step on; what is on screen being marked stays put. */
  const afterScored = () => {
    applicationApi.get(app.id).then((res: any) => {
      const got = res?.data;
      if (got) setDetail((d) => (d?.id === app.id ? { ...d, data: { ...d.data, stage: got.stage, timeline: got.timeline } } : d));
    }).catch(() => {});
    onUpdated?.();
  };
  const { save: saveMark, pending, loaded: marksLoaded } = useMarkSaver(patchMarks, afterScored);
  const reloadDetail = useCallback(() => {
    setFailedId(null);
    applicationApi.get(app.id).then((res: any) => {
      const data = res?.data || null;
      if (data?.submission) marksLoaded(data.submission.id, data.submission.marks || {});
      // Someone else may be open by now.
      if (shownId.current === app.id) setDetail({ id: app.id, data });
    }).catch(() => setFailedId(app.id));
  }, [app.id, marksLoaded]);
  const shownId = useRef(app.id);
  useEffect(() => { shownId.current = app.id; reloadDetail(); }, [app.id, reloadDetail]);

  // Everything typed or half done belongs to one person, so it goes when the next one opens.
  const [forId, setForId] = useState(app.id);
  if (forId !== app.id) {
    setForId(app.id);
    setScore(app.assessmentScore != null ? String(app.assessmentScore) : '');
    setNotes(app.reviewerNotes ?? '');
    setDecReason(app.decisionReason ?? '');
    setRejecting(false); setRejectReason(''); setRemoving(false);
  }

  // A tab chosen by hand is kept from person to person.
  const [tab, setTab] = useState<CardTab | null>(start?.tab ?? null);
  const hasPaper = detail ? !!(detail.submission && detail.assessment) : hasSubmitted(app);
  const hasProctoring = detail ? hasPaper && !!detail.assessment.proctored : hasPaper && tab === 'proctoring';
  const tabs: { key: CardTab; label: string }[] = [
    { key: 'profile', label: 'Profile' },
    ...(hasPaper ? [{ key: 'assessment' as const, label: 'Assessment' }] : []),
    ...(hasProctoring ? [{ key: 'proctoring' as const, label: 'Proctoring' }] : []),
    { key: 'progress', label: 'Progress and notes' },
  ];
  const wantedTab: CardTab = tab ?? (removed ? 'progress' : hasSubmitted(app) ? 'assessment' : 'profile');
  const shownTab = tabs.some((t) => t.key === wantedTab) ? wantedTab : 'profile';
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { bodyRef.current?.parentElement?.scrollTo({ top: 0 }); }, [app.id, shownTab]);

  /** Notes save when their box is left; leaving the card or the person counts as that. */
  const leaveBox = () => (document.activeElement as HTMLElement | null)?.blur?.();
  const step = (go?: () => void) => { if (go && !busy) { leaveBox(); go(); } };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('audio, video')) return;
      // Only while this card is what is on top (not a question or a picture over it).
      const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
      if (dialogs[dialogs.length - 1] !== bodyRef.current?.closest('[role="dialog"]')) return;
      const action = reviewNavigationAction(e, target);
      if (!action) return;
      e.preventDefault();
      step(action === 'next' ? onStep.next : onStep.back);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  const responses = app.responses ?? {};
  // In the form's own order and words; anything the form no longer asks comes last.
  const questionOf = new Map((fields || []).map((f) => [f.key, f.label]));
  const place = new Map((fields || []).map((f, i) => [f.key, i]));
  const entries = Object.entries(responses).filter(([k]) => !['email', 'role', 'firstname', 'lastname'].includes(k.toLowerCase()))
    .sort(([a], [b]) => (place.get(a) ?? 999) - (place.get(b) ?? 999));

  const [sending, setSending] = useState(false);
  const sendAssessment = async () => {
    setSending(true);
    await emailAssessment(app);
    setSending(false);
    reloadDetail();
    onUpdated?.();
  };
  const closedForPipeline = ['removed', 'rejected', 'withdrawn', 'accepted'].includes(app.status);
  const submittedAlready = detail ? !!detail.submission && detail.submission.status !== 'in_progress' : hasSubmitted(app);
  const unscored = submittedAlready && (detail ? detail.submission.totalScore == null : app.assessmentScore == null);
  const notesChanged = notes.trim() !== (app.reviewerNotes ?? '').trim();
  const loadingPart = failedId === app.id ? (
    <div role="alert" className="py-10 text-center text-sm text-slate-600">
      <p>This part could not be loaded.</p>
      <button type="button" onClick={reloadDetail} className="mt-2 font-medium text-brand-600 hover:underline">Try again</button>
    </div>
  ) : <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-label="Loading" /></div>;
  const stepButton = 'inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

  return (
    <Drawer
      open
      onClose={() => { leaveBox(); onClose(); }}
      width="xl"
      title={fullName(app)}
      headerMeta={(
        <div className="-mb-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-medium ${STATUS_CHIP[app.status]}`}>{app.status.replace(/_/g, ' ')}</span>
              <span className="inline-flex min-w-0 items-center gap-1 break-all"><Mail className="w-3 h-3 shrink-0" />{app.email}</span>
              {app.phone && <span className="inline-flex items-center gap-1"><Phone className="w-3 h-3" />{app.phone}</span>}
            </div>
            {listPlace.total > 1 && (
              <div className="flex items-center gap-2">
                <button type="button" disabled={!onStep.back || busy} onClick={() => step(onStep.back)} title="Previous applicant (left arrow key)" className={stepButton}><ArrowLeft className="h-4 w-4" />Previous</button>
                <span aria-live="polite" className="whitespace-nowrap text-xs tabular-nums text-slate-500">{listPlace.at} of {listPlace.total}</span>
                <button type="button" disabled={!onStep.next || busy} onClick={() => step(onStep.next)} title="Next applicant (right arrow key)" className={stepButton}>Next<ArrowRight className="h-4 w-4" /></button>
              </div>
            )}
          </div>
          <nav aria-label="Applicant" className="mt-3 flex gap-5 overflow-x-auto [scrollbar-width:none]">
            {tabs.map((t) => (
              <button key={t.key} type="button" aria-current={shownTab === t.key ? 'true' : undefined} onClick={() => setTab(t.key)}
                className={`shrink-0 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${shownTab === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-900'}`}>
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      )}
      footer={removing ? (
        <RemoveFromIntakePanel applicationId={app.id} name={fullName(app)} onCancel={stopRemoving}
          onRemoved={() => { setRemoving(false); reloadDetail(); onRemoved(); }} />
      ) : removed ? undefined : decided ? (
        <div className="flex w-full">{removeButton}</div>
      ) : (
        <div className="w-full">
          {rejecting ? (
            <div className="space-y-2">
              <label className="block text-sm font-medium text-slate-700">Reason for rejection <span className="text-slate-400 font-normal">(only your team sees this)</span></label>
              <textarea value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} rows={3} placeholder="e.g. A strong application, but we filled every spot at this level for this round." className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-rose-500" />
              <div className="flex justify-end gap-2">
                <button onClick={() => setRejecting(false)} disabled={busy} className="px-4 py-2 text-sm border border-slate-200 text-slate-600 rounded-lg hover:bg-slate-50">Cancel</button>
                <button onClick={() => run(() => onReject(app.id, rejectReason.trim() || undefined))} disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-rose-600 hover:bg-rose-700 text-white rounded-lg disabled:opacity-50">
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />} Confirm rejection
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-end gap-2">
              {removeButton}
              <button onClick={() => setRejecting(true)} disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm border border-rose-200 text-rose-700 hover:bg-rose-50 rounded-lg">
                <XCircle className="w-4 h-4" /> Reject
              </button>
              {/* A paper nobody has scored yet: reading it comes before inviting them. */}
              {unscored ? (shownTab === 'assessment'
                ? <span className="hidden text-sm text-slate-500 sm:inline">Mark their answers to accept them</span>
                : <button type="button" onClick={() => setTab('assessment')} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-brand-600 hover:bg-brand-700 text-white rounded-lg"><PenLine className="w-4 h-4" /> Mark answers</button>
              ) : <button onClick={() => run(() => onAccept(app.id))} disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-brand-600 hover:bg-brand-700 text-white rounded-lg">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />} Accept & invite
              </button>}
            </div>
          )}
        </div>
      )}
    >
      <div ref={bodyRef} className="space-y-5">
        {shownTab === 'profile' && (
          <>
          {(app.level || app.programPreference || app.user) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
              {app.level && <span className="inline-flex items-center gap-1"><Layers className="w-3 h-3" />{levelLabel(app.level) || app.level}</span>}
              {app.programPreference && <span>Wants: {app.programPreference}</span>}
              {app.user && <span className="text-emerald-600">Registered</span>}
            </div>
          )}

          {/* Intake answers */}
          <div>
            <p className="text-sm font-medium text-slate-700 mb-2">Application details</p>
            {entries.length === 0 ? (
              <p className="text-sm text-slate-400">No additional fields.</p>
            ) : (
              <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {entries.map(([k, v]) => (
                  <div key={k} className="grid gap-x-4 gap-y-0.5 px-3.5 py-2.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                    <dt className="text-xs leading-relaxed text-slate-500">{questionOf.get(k) || <span className="capitalize">{k.replace(/_/g, ' ')}</span>}</dt>
                    <dd className="whitespace-pre-wrap break-words text-sm text-slate-800">{String(v ?? '') || '-'}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>

          {/* Level placement — evidence-backed, with the proof for each criterion */}
          {app.levelEvidence && (
            <LevelEvidencePanel key={app.id} app={app} levels={levels} levelLabel={levelLabel} onApplied={() => { reloadDetail(); onUpdated?.(); }} />
          )}
          </>
        )}

        {shownTab === 'assessment' && (detail?.submission && detail?.assessment ? (
          <SubmissionReview key={detail.submission.id} reviewHref={reviewPath(app.cohortId, app.id)} assessment={detail.assessment} submission={detail.submission}
            saving={!!pending[detail.submission.id]} onMark={(questionId, data) => saveMark(detail.submission.id, questionId, data)}
            onChanged={() => { reloadDetail(); onUpdated?.(); }} />
        ) : loadingPart)}

        {shownTab === 'proctoring' && (detail?.submission
          ? <SubmissionProctoring key={detail.submission.id} submission={detail.submission} onChanged={() => { reloadDetail(); onUpdated?.(); }} />
          : loadingPart)}

        {shownTab === 'progress' && (
          <>
          {!detail && loadingPart}
          {/* The assessment pipeline: where they are, when each step happened, send / resend. */}
          {detail?.timeline && (
            <div className="rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium text-slate-700">Progress</p>
                  <StageChip stage={detail.stage} />
                </div>
                {!closedForPipeline && !submittedAlready && (
                  <button onClick={sendAssessment} disabled={sending}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-xs font-medium disabled:opacity-50">
                    {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    {app.assessmentInvitedAt ? 'Resend assessment' : 'Send assessment'}
                  </button>
                )}
              </div>
              <PipelineTimeline timeline={detail.timeline} />
              {!submittedAlready && !closedForPipeline && (
                <AssessmentTimeRow key={app.id} cohortId={app.cohortId} cohort={cohort} canChange={detail.stage !== 'in_progress'}
                  applicant={{ id: app.id, name: fullName(app), assessmentOpensAt: app.assessmentOpensAt, assessmentDeadline: app.assessmentDeadline }}
                  onDone={() => { reloadDetail(); onUpdated?.(); }} />
              )}
              {app.assessmentInvitedAt && !submittedAlready && !closedForPipeline && (
                <p className="mt-2 text-[11px] text-slate-400">Resending emails them a new link. Changing their time also turns off their old links.</p>
              )}
            </div>
          )}

          {/* Removed: who, when, why, and what it undid. */}
          {removed && (
            <div className="rounded-xl border border-slate-300 bg-slate-50 dark:bg-white/5 p-4 text-sm">
              <p className="font-medium text-slate-800">Removed from the intake</p>
              {detail?.removal ? (
                <>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {detail.removal.by ? `By ${detail.removal.by}` : 'By an admin'} · {new Date(detail.removal.at).toLocaleString()}
                  </p>
                  {detail.removal.reason && <p className="mt-2 text-slate-700 whitespace-pre-wrap">{detail.removal.reason}</p>}
                  {detail.removal.undone && (
                    <ul className="mt-2 list-disc pl-4 text-xs text-slate-500 space-y-0.5">
                      {(detail.removal.undone.pools || []).map((p: { poolName: string; tasksCancelled: number }) => (
                        <li key={p.poolName}>Withdrawn from {p.poolName}{p.tasksCancelled ? ` (${p.tasksCancelled} task${p.tasksCancelled === 1 ? '' : 's'} cancelled)` : ''}</li>
                      ))}
                      {detail.removal.undone.invite && <li>Sign-up invitation revoked</li>}
                      {(detail.removal.undone.clans || []).length > 0 && <li>Removed from {detail.removal.undone.clans.join(', ')}{detail.removal.undone.tasksCancelled ? ` (${detail.removal.undone.tasksCancelled} task${detail.removal.undone.tasksCancelled === 1 ? '' : 's'} cancelled)` : ''}</li>}
                      {detail.removal.undone.enrollmentsDropped > 0 && <li>Programme enrollment dropped</li>}
                    </ul>
                  )}
                </>
              ) : <p className="mt-1 text-xs text-slate-400">Loading who removed them…</p>}
            </div>
          )}

          {/* Rejection reason — editable after a decision; only the team sees it. */}
          {app.status === 'rejected' && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/60 dark:bg-rose-500/10 p-4">
              <label className="block text-sm font-medium text-slate-700 mb-1">Rejection reason <span className="text-slate-400 font-normal">(only your team sees this)</span></label>
              <textarea value={decReason} onChange={(e) => setDecReason(e.target.value)} rows={3} placeholder="Add or edit your team's note." className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-rose-500 bg-card" />
              <div className="mt-2 flex justify-end">
                <button onClick={() => run(() => onUpdate(app.id, { decisionReason: decReason.trim() }))} disabled={busy} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-rose-600 hover:bg-rose-700 text-white rounded-lg disabled:opacity-50">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}Save reason</button>
              </div>
            </div>
          )}

          {/* Review */}
          {!decided && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-4">
              <p className="text-sm font-medium text-slate-700">Review</p>
              <div className={submittedAlready ? '' : 'grid grid-cols-2 gap-3'}>
                {/* A submission is scored on the Assessment tab. A second box here could save an older score over it. */}
                {!submittedAlready && (
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">Assessment score</label>
                    <input type="number" min={0} max={100} step="0.5" value={score} onChange={(e) => setScore(e.target.value)} className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
                  </div>
                )}
                <div className="flex items-end">
                  <select value={app.status} onChange={(e) => run(() => onUpdate(app.id, { status: e.target.value }))} disabled={busy} className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500">
                    <option value="pending">Pending</option>
                    <option value="assessment_sent">Assessment sent</option>
                    <option value="under_review">Under review</option>
                    <option value="waitlisted">Waitlisted</option>
                  </select>
                </div>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Reviewer notes. They save when you leave the box.</p>
                <textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => { if (notesChanged) void onUpdate(app.id, { reviewerNotes: notes }); }} rows={3} aria-label="Reviewer notes" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm resize-none focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              {!submittedAlready && (
                <button
                  onClick={() => run(() => onUpdate(app.id, { assessmentScore: score === '' ? undefined : Number(score) }))}
                  disabled={busy || score === ''}
                  className="inline-flex items-center gap-1.5 text-sm text-brand-600 hover:text-brand-700 disabled:opacity-50"
                >
                  <Check className="w-4 h-4" /> Save score
                </button>
              )}
            </div>
          )}
          </>
        )}
      </div>
    </Drawer>
  );
}

/** One titled block of the settings form. Every group of fields gets one, so
 *  a new field has an obvious home and the form stays scannable as it grows. */
function SettingsSection({ icon: Icon, title, hint, action, children }: {
  icon: LucideIcon; title: string; hint?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-card p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <Icon className="h-4 w-4 shrink-0 text-brand-600" />
            {title}
          </h3>
          {hint && <p className="mt-1 text-xs leading-relaxed text-slate-500">{hint}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** Does this moment read the same on the admin's own clock? */
const sameClock = (at: Date, tz: string) => formatMomentIn(at, tz) === formatMomentIn(at);

export interface IntakePanelHandle { save: () => void }

/** Admissions settings: program schedule + capacity, the public link + apply
 *  window, applicant levels, the form, and the level-aware assessment pool.
 *
 *  Rendered inside a drawer, so it draws no card of its own and no title: the
 *  drawer supplies both, and its sticky footer supplies Save — which used to
 *  sit at the very bottom of a long page, below everything it saves. */
const IntakePanel = forwardRef<IntakePanelHandle, { cohortId: string; cohort: any; onChange: () => void; onBusyChange?: (busy: boolean) => void }>(
function IntakePanel({ cohortId, cohort, onChange, onBusyChange }, ref) {
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [otherCohorts, setOtherCohorts] = useState<{ id: string; name: string }[]>([]);
  const [required, setRequired] = useState<boolean>(Boolean(cohort?.assessmentRequired));
  // When applicants meet the assessment: right after the form, or only once we send it.
  const [assessmentMode, setAssessmentMode] = useState<'after_form' | 'on_invite'>(cohort?.assessmentMode === 'on_invite' ? 'on_invite' : 'after_form');
  // Applicant-facing intro, shown at the top of the public apply form.
  const [description, setDescription] = useState<string>(cohort?.description || '');
  const [seats, setSeats] = useState<string>(cohort?.capacity != null ? String(cohort.capacity) : '');
  const [maxApps, setMaxApps] = useState<string>(cohort?.maxApplications != null ? String(cohort.maxApplications) : '');
  // Every date below is typed and shown in the INTAKE's timezone (the one saved
  // with them, else the admin's own), whoever is looking.
  // Keyed on the values, not the cohort object: a background refresh that changed
  // nothing must not wipe what is being typed.
  const { timezone: savedZone, applyOpensAt, applyClosesAt, assessmentOpensAt, assessmentDeadline } = cohort || {};
  const stored = useMemo(() => {
    const zone = isTimeZone(savedZone) ? savedZone : getBrowserTimeZone();
    return {
      zone,
      opens: splitInZone(applyOpensAt, zone),
      closes: splitInZone(applyClosesAt, zone),
      assessOpens: splitInZone(assessmentOpensAt, zone),
      assessDeadline: splitInZone(assessmentDeadline, zone),
    };
  }, [savedZone, applyOpensAt, applyClosesAt, assessmentOpensAt, assessmentDeadline]);
  const [tz, setTz] = useState<string>(stored.zone);
  const [opensDate, setOpensDate] = useState<string>(stored.opens.date);
  const [opensTime, setOpensTime] = useState<string>(stored.opens.time);
  const [closesDate, setClosesDate] = useState<string>(stored.closes.date);
  const [closesTime, setClosesTime] = useState<string>(stored.closes.time);
  const [assessOpensDate, setAssessOpensDate] = useState<string>(stored.assessOpens.date);
  const [assessOpensTime, setAssessOpensTime] = useState<string>(stored.assessOpens.time);
  const [assessDeadlineDate, setAssessDeadlineDate] = useState<string>(stored.assessDeadline.date);
  const [assessDeadlineTime, setAssessDeadlineTime] = useState<string>(stored.assessDeadline.time);
  const [levelLabels, setLevelLabels] = useState<string[]>((cohort?.levels || []).map((l: any) => l.label));
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [pool, setPool] = useState<{ assessmentId: string; level: string | null }[]>([]);
  const [formFields, setFormFields] = useState<IntakeFormField[]>(cohort?.intakeFormSchema || []);
  const [showPreview, setShowPreview] = useState(false);
  const [cloneFrom, setCloneFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderTarget, setBuilderTarget] = useState<string | null>(null);

  // The drawer's footer owns the Save button, so it needs a way in and a way
  // to know when to disable itself.
  useImperativeHandle(ref, () => ({ save: () => { void saveSettings(); } }));
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  const zoneOptions = useMemo(() => [...new Set([tz, getBrowserTimeZone(), 'UTC', ...tzList()])].map((z) => ({ value: z, label: z.replace(/_/g, ' ') })), [tz]);
  // Today (in the intake's timezone) as YYYY-MM-DD — the floor for the apply window. You can't open
  // applications in the past, and close must be today-or-later and on/after open.
  const todayStr = todayInZone(tz);
  // What the assessment times mean, said back before they are saved.
  const assessOpensInstant = assessOpensDate ? zonedToInstant(assessOpensDate, assessOpensTime || '00:00', tz) : null;
  const assessEndsInstant = assessDeadlineDate ? zonedToInstant(assessDeadlineDate, assessDeadlineTime || '23:59', tz)
    : closesDate ? zonedToInstant(closesDate, closesTime || '23:59', tz) : null;
  const windowBroken = !!assessOpensInstant && !!assessEndsInstant && assessOpensInstant >= assessEndsInstant;
  const closesMin = [opensDate, todayStr].filter(Boolean).sort().pop() as string;
  const levelOptions = normLevels(levelLabels);
  const publishedAssessments = assessments.filter((a) => a.status === 'published');
  const titleById = (id: string) => assessments.find((a) => a.id === id)?.title || 'assessment';

  const reloadPool = () => cohortApi.getAssessments(cohortId)
    .then((res) => setPool((res?.data?.pool || []).map((p) => ({ assessmentId: p.assessmentId, level: p.level }))))
    .catch(() => {});

  useEffect(() => { assessmentApi.list().then(setAssessments).catch(() => {}); }, []);
  useEffect(() => { reloadPool(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [cohortId]);
  useEffect(() => {
    cohortApi.list().then((res: any) => {
      const list = (res?.data?.cohorts || []).filter((c: any) => c.id !== cohortId).map((c: any) => ({ id: c.id, name: c.name }));
      setOtherCohorts(list);
    }).catch(() => {});
  }, [cohortId]);
  useEffect(() => {
    setRequired(Boolean(cohort?.assessmentRequired));
    setAssessmentMode(cohort?.assessmentMode === 'on_invite' ? 'on_invite' : 'after_form');
    setDescription(cohort?.description || '');
    setSeats(cohort?.capacity != null ? String(cohort.capacity) : '');
    setMaxApps(cohort?.maxApplications != null ? String(cohort.maxApplications) : '');
    setTz(stored.zone);
    setOpensDate(stored.opens.date); setOpensTime(stored.opens.time);
    setClosesDate(stored.closes.date); setClosesTime(stored.closes.time);
    setAssessOpensDate(stored.assessOpens.date); setAssessOpensTime(stored.assessOpens.time);
    setAssessDeadlineDate(stored.assessDeadline.date); setAssessDeadlineTime(stored.assessDeadline.time);
    setLevelLabels((cohort?.levels || []).map((l: any) => l.label));
    setFormFields(cohort?.intakeFormSchema || []);
  }, [cohort?.assessmentRequired, cohort?.assessmentMode, cohort?.description, cohort?.capacity, cohort?.maxApplications, stored, cohort?.levels, cohort?.intakeFormSchema]);

  const enabled = Boolean(cohort?.publicEnabled && cohort?.publicSlug);
  const applyUrl = cohort?.publicSlug && typeof window !== 'undefined' ? shareableUrl(`/apply/${cohort.publicSlug}`) : '';
  const isOpen = cohort?.status === 'open';

  const toggleLink = async () => {
    setBusy(true);
    try {
      if (enabled) { await cohortApi.disablePublicLink(cohortId); toast.success('Public link disabled'); }
      else { await cohortApi.enablePublicLink(cohortId); toast.success('Public link enabled'); }
      onChange();
    } catch { toast.error('Could not update the link'); }
    finally { setBusy(false); }
  };

  const updatePool = (i: number, patch: Partial<{ assessmentId: string; level: string | null }>) =>
    setPool((prev) => prev.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));

  const saveSettings = async () => {
    // Apply window must be today-or-later, and close on/after open (the date
    // inputs also enforce this, but a typed value could slip past the picker).
    // A date already saved may be in the past by now: that isn't a mistake.
    if (opensDate && opensDate < todayStr && opensDate !== stored.opens.date) { toast.error('Apply opens can’t be in the past'); return; }
    if (closesDate && closesDate < todayStr && closesDate !== stored.closes.date) { toast.error('Apply closes can’t be in the past'); return; }
    const openAt = opensDate ? `${opensDate}T${opensTime || '00:00'}` : '';
    const closeAt = closesDate ? `${closesDate}T${closesTime || '23:59'}` : '';
    if (openAt && closeAt && closeAt < openAt) { toast.error('Apply closes must be after Apply opens'); return; }
    if (assessOpensDate && assessOpensDate < todayStr && assessOpensDate !== stored.assessOpens.date) { toast.error('The assessment can’t open in the past'); return; }
    if (assessDeadlineDate && assessDeadlineDate < todayStr && assessDeadlineDate !== stored.assessDeadline.date) { toast.error('The last time to start the assessment can’t be in the past'); return; }
    if (!assessOpensDate && assessOpensTime) { toast.error('Choose the date the assessment opens'); return; }
    if (windowBroken) { toast.error(assessDeadlineDate ? 'The assessment must open before the last time to start it' : 'Applications close before the assessment opens. Set a last time to start'); return; }
    setBusy(true);
    try {
      await cohortApi.update(cohortId, {
        // Empty rich-text still emits markup like "<p></p>" — store null when there's
        // no actual text so the apply form doesn't render a blank block.
        description: description.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() ? description : null,
        capacity: seats === '' ? null : Number(seats),
        maxApplications: maxApps === '' ? null : Number(maxApps),
        timezone: tz,
        // Send the calendar dates (+ optional times) + zone; the server stores the
        // precise instants. No time → opens at start-of-day, closes at end-of-day.
        applyOpensDate: opensDate || null,
        applyOpensTime: opensTime || null,
        applyClosesDate: closesDate || null,
        applyClosesTime: closesTime || null,
        assessmentOpensDate: assessOpensDate || null,
        assessmentOpensTime: assessOpensTime || null,
        assessmentDeadlineDate: assessDeadlineDate || null,
        assessmentDeadlineTime: assessDeadlineTime || null,
        assessmentRequired: required,
        assessmentMode,
        levels: levelLabels.map((l) => ({ label: l })).filter((l) => l.label.trim()),
        // Drop blank options so empty choices never reach the apply form.
        intakeFormSchema: formFields.map((f) => (
          f.options ? { ...f, options: f.options.map((o) => o.trim()).filter(Boolean) } : f
        )),
      });
      // Save the assessment pool (level tags dropped if their level no longer exists).
      const validKeys = new Set(levelOptions.map((o) => o.key));
      const items = pool
        .filter((p) => p.assessmentId)
        .map((p) => ({ assessmentId: p.assessmentId, level: p.level && validKeys.has(p.level) ? p.level : null }));
      await cohortApi.setAssessments(cohortId, items);
      toast.success('Admissions settings saved');
      onChange();
      reloadPool();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not save settings')); }
    finally { setBusy(false); }
  };

  // Build a brand-new assessment (added to the pool) or edit one in the pool.
  const openNewBuilder = () => { setBuilderTarget(null); setBuilderOpen(true); };
  const openEditBuilder = (id: string) => { setBuilderTarget(id); setBuilderOpen(true); };

  const onAssessmentSaved = async (a: Assessment) => {
    await assessmentApi.list().then(setAssessments).catch(() => {});
    // A freshly-built assessment joins the pool (level-less) so it's not lost.
    setPool((prev) => prev.some((p) => p.assessmentId === a.id) ? prev : [...prev, { assessmentId: a.id, level: null }]);
  };

  const onAssessmentDeleted = async () => {
    if (builderTarget) setPool((prev) => prev.filter((p) => p.assessmentId !== builderTarget));
    await assessmentApi.list().then(setAssessments).catch(() => {});
  };

  const doClone = async () => {
    if (!cloneFrom) return;
    setBusy(true);
    try {
      await cohortApi.cloneIntake(cohortId, cloneFrom);
      toast.success('Copied form + assessment from the selected cohort');
      setCloneFrom('');
      onChange();
    } catch { toast.error('Could not copy intake'); }
    finally { setBusy(false); }
  };

  const field = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500';

  return (
    <div className="space-y-4">
      <SettingsSection
        icon={FileText}
        title="The intake"
        hint="What applicants read at the top of the apply form, and how many you are taking."
      >
        <RichTextEditor
          content={description}
          onChange={setDescription}
          placeholder="What is this intake about? Who is it for, what will they get, and any expectations."
          minHeight="110px"
        />
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Seats <span className="font-normal text-slate-400">(how many you&apos;ll enroll)</span></label>
            <input type="number" min={1} value={seats} onChange={(e) => setSeats(e.target.value)} placeholder="Unlimited" className={field} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Application limit <span className="font-normal text-slate-400">(blank = unlimited)</span></label>
            <input type="number" min={1} value={maxApps} onChange={(e) => setMaxApps(e.target.value)} placeholder="Unlimited" className={field} />
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        icon={Link2}
        title="Public application link"
        hint="A shareable link anyone can apply through, and the window it accepts applications in."
        action={(
          <button
            onClick={toggleLink}
            disabled={busy}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${enabled ? 'border border-slate-200 text-slate-700 hover:bg-slate-100' : 'bg-brand-600 text-white hover:bg-brand-700'}`}
          >
            <Power className="w-4 h-4" /> {enabled ? 'Disable' : 'Enable link'}
          </button>
        )}
      >
        {enabled ? (
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">{applyUrl}</code>
            <button onClick={() => { navigator.clipboard?.writeText(applyUrl); toast.success('Link copied'); }} className="p-2 rounded-lg border border-slate-200 hover:bg-slate-100" aria-label="Copy link"><Copy className="w-4 h-4" /></button>
          </div>
        ) : (
          <p className="text-sm text-slate-500">Enable to mint a shareable link anyone can apply through.</p>
        )}

        {enabled && !isOpen && (
          <p className="mt-2 text-xs rounded-lg bg-amber-50 text-amber-800 px-3 py-2">
            The link only accepts applications while the cohort status is <strong>Open</strong> (currently {cohort?.status}).
          </p>
        )}

        <div className="grid sm:grid-cols-2 gap-4 pt-3">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Apply opens</label>
            <div className="flex gap-2">
              <input type="date" min={todayStr} value={opensDate} onChange={(e) => setOpensDate(e.target.value)} className={`${field} flex-1 [color-scheme:light] dark:[color-scheme:dark]`} />
              <input type="time" value={opensTime} onChange={(e) => setOpensTime(e.target.value)} title="Time (default start of day)" className={`${field} w-28 [color-scheme:light] dark:[color-scheme:dark]`} />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">Apply closes</label>
            <div className="flex gap-2">
              <input type="date" min={closesMin} value={closesDate} onChange={(e) => setClosesDate(e.target.value)} className={`${field} flex-1 [color-scheme:light] dark:[color-scheme:dark]`} />
              <input type="time" value={closesTime} onChange={(e) => setClosesTime(e.target.value)} title="Time (default end of day)" className={`${field} w-28 [color-scheme:light] dark:[color-scheme:dark]`} />
            </div>
          </div>
        </div>
        <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-slate-400"><CalendarRange className="w-3 h-3" /> Times are in <strong className="font-medium">{tz}</strong>. Leave a time blank to default to start-of-day (opens) / end-of-day 11:59&nbsp;PM (closes).</p>
      </SettingsSection>

      {/* Clone from another cohort */}
      {otherCohorts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
          <CopyPlus className="w-4 h-4 text-slate-400" />
          <span className="text-xs text-slate-600">Reuse setup from</span>
          <select value={cloneFrom} onChange={(e) => setCloneFrom(e.target.value)} className="flex-1 min-w-40 border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="">another cohort…</option>
            {otherCohorts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button onClick={doClone} disabled={!cloneFrom || busy} className="px-3 py-1.5 rounded-lg border border-slate-200 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50">Copy</button>
        </div>
      )}

      <SettingsSection
        icon={Layers}
        title="Applicant levels"
        hint="Add levels (e.g. Beginner, Level 1) and the apply form asks applicants to pick one, and it decides which assessment they get. Leave empty for no level question."
      >
        <div className="space-y-2">
          {levelLabels.map((label, i) => (
            <div key={i} className="flex items-center gap-2">
              <input value={label} onChange={(e) => setLevelLabels((prev) => prev.map((l, idx) => (idx === i ? e.target.value : l)))} placeholder={`Level ${i + 1}`} className={field} />
              <button onClick={() => setLevelLabels((prev) => prev.filter((_, idx) => idx !== i))} aria-label="Remove level" className="p-2 text-slate-400 hover:text-rose-500"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          <button onClick={() => setLevelLabels((prev) => [...prev, ''])} className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-700 hover:text-brand-800"><Plus className="w-3.5 h-3.5" /> Add level</button>
        </div>

        {/* What qualifies someone for each level — drives the AI level check. */}
        {(cohort?.levels?.length ?? 0) > 1 && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
            <button
              onClick={() => setCriteriaOpen((v) => !v)}
              aria-expanded={criteriaOpen}
              className="flex w-full items-center gap-2 text-left"
            >
              <h4 className="text-sm font-medium text-slate-900">Level criteria</h4>
              <span className="text-xs text-slate-500">what qualifies someone for each level</span>
              <ChevronDown className={`ml-auto w-4 h-4 text-slate-400 transition-transform ${criteriaOpen ? 'rotate-180' : ''}`} />
            </button>
            {criteriaOpen && (
              <div className="mt-3">
                <LevelCriteriaEditor cohortId={cohortId} />
              </div>
            )}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        icon={Bot}
        title="Automation"
        hint="What happens to an applicant without anyone pressing anything: the AI review, and the selection pools they go into."
      >
        <IntakeAutomationPanel cohortId={cohortId} programId={cohort?.programId} hasLevels={(cohort?.levels?.length ?? 0) > 1} />
      </SettingsSection>

      <SettingsSection
        icon={FormInput}
        title="Application form"
        hint={<>Name and email are always collected. Profile fields carry straight to the mentee&apos;s profile; custom questions are kept for your review.</>}
        action={(
          <button onClick={() => setShowPreview(true)} className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-800">
            <Eye className="h-3.5 w-3.5" /> Preview
          </button>
        )}
      >
        <IntakeFormBuilder value={formFields} onChange={setFormFields} />
      </SettingsSection>

      <SettingsSection
        icon={ClipboardCheck}
        title="Assessments"
        hint={<>Attach one or more <em>published</em> assessments. Applicants get <strong>one at random</strong> from the pool matching their level (or the &ldquo;Everyone&rdquo; pool when they have no level).</>}
        action={(
          <button onClick={openNewBuilder} disabled={busy} className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-700 hover:text-brand-800">
            <Plus className="h-3.5 w-3.5" /> Create &amp; build
          </button>
        )}
      >
        <div className="space-y-2">
          {pool.map((row, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select value={row.assessmentId} onChange={(e) => updatePool(i, { assessmentId: e.target.value })} className={`${field} flex-1 min-w-48`}>
                <option value="">Pick an assessment…</option>
                {publishedAssessments.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
                {/* Keep an already-selected, now-unpublished one visible. */}
                {row.assessmentId && !publishedAssessments.some((a) => a.id === row.assessmentId) && <option value={row.assessmentId}>{titleById(row.assessmentId)} (unpublished)</option>}
              </select>
              {levelOptions.length > 0 && (
                <select value={row.level ?? ''} onChange={(e) => updatePool(i, { level: e.target.value || null })} className={`${field} w-40`}>
                  <option value="">Everyone</option>
                  {levelOptions.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
                </select>
              )}
              {row.assessmentId && <button onClick={() => openEditBuilder(row.assessmentId)} aria-label="Edit assessment" className="p-2 text-slate-400 hover:text-brand-600"><Pencil className="w-4 h-4" /></button>}
              <button onClick={() => setPool((prev) => prev.filter((_, idx) => idx !== i))} aria-label="Remove" className="p-2 text-slate-400 hover:text-rose-500"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          <button onClick={() => setPool((prev) => [...prev, { assessmentId: '', level: null }])} className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-700 hover:text-brand-800"><Plus className="w-3.5 h-3.5" /> Add assessment</button>
        </div>
        <label className="mt-3 inline-flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} disabled={pool.length === 0} className="accent-brand-600" />
          Required before review
        </label>

        {/* When they take it: straight after applying, or when we email it to them. */}
        <div className="mt-3">
          <span className="block text-xs font-medium text-slate-500 mb-1.5">When applicants take it</span>
          <div className="grid gap-2 sm:grid-cols-2">
            {([
              ['after_form', 'Right after the form', 'They see the assessment as soon as they apply.'],
              ['on_invite', 'Only when we send it', 'Nothing until you press "Send assessment". Use it for imported lists, or to shortlist first. Each gets their level\'s assessment by email.'],
            ] as const).map(([val, label, hint]) => (
              <button key={val} type="button" onClick={() => setAssessmentMode(val)} disabled={pool.length === 0}
                className={`text-left rounded-lg border p-2.5 disabled:opacity-50 ${assessmentMode === val ? 'border-brand-400 bg-brand-50 dark:bg-brand-500/10' : 'border-slate-200 hover:border-slate-300'}`}>
                <span className="block text-sm font-medium text-slate-800">{label}</span>
                <span className="block text-[11px] text-slate-500 mt-0.5">{hint}</span>
              </button>
            ))}
          </div>
        </div>

        {/* When it can be taken: opens at, last time to start, and whose clock that is. */}
        <fieldset className="mt-4 border-t border-slate-100 pt-4">
          <legend className="sr-only">When the assessment can be taken</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ['Assessment opens', 'optional', assessOpensDate, setAssessOpensDate, assessOpensTime, setAssessOpensTime, todayStr, 'start of day'],
              ['Last time to start', 'optional, defaults to Apply closes', assessDeadlineDate, setAssessDeadlineDate, assessDeadlineTime, setAssessDeadlineTime, [assessOpensDate, todayStr].filter(Boolean).sort().pop(), 'end of day'],
            ] as const).map(([label, note, date, setDate, time, setTime, min, fallback]) => (
              <div key={label}>
                <span className="block text-xs font-medium text-slate-500 mb-1">{label} <span className="text-slate-400 font-normal">({note})</span></span>
                <div className="grid grid-cols-[minmax(0,1fr)_8.5rem] gap-2">
                  <input type="date" aria-label={`${label}, date`} min={min} value={date} onChange={(e) => setDate(e.target.value)} className={`${field} [color-scheme:light] dark:[color-scheme:dark]`} />
                  <input type="time" aria-label={`${label}, time`} value={time} onChange={(e) => setTime(e.target.value)} title={`Time (default ${fallback})`} className={`${field} [color-scheme:light] dark:[color-scheme:dark]`} />
                </div>
              </div>
            ))}
          </div>
          <div className="mt-3 sm:max-w-xs">
            <span className="block text-xs font-medium text-slate-500 mb-1">Timezone of this intake</span>
            <SelectMenu value={tz} onChange={setTz} options={zoneOptions} ariaLabel="Timezone of this intake" className="w-full" />
          </div>
          {windowBroken ? (
            <p role="alert" className="mt-3 text-xs text-rose-600">{assessDeadlineDate ? 'The assessment must open before the last time to start it.' : 'Applications close before the assessment opens. Set a last time to start.'}</p>
          ) : (
            <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2.5 text-xs leading-relaxed text-slate-600 dark:bg-white/5">
              {assessOpensInstant ? (
                <p>{`Opens ${formatMomentIn(assessOpensInstant, tz)} in ${zonePlace(tz)}${sameClock(assessOpensInstant, tz) ? '' : `, which is ${formatMomentIn(assessOpensInstant)} for you`}. Until then applicants see a countdown in their own time and no questions.`}</p>
              ) : <p>No opening time: applicants can start as soon as they have the link.</p>}
              {assessEndsInstant && <p className="mt-1">{`Closes ${formatMomentIn(assessEndsInstant, tz)} in ${zonePlace(tz)}. On a timed assessment, anyone who began before then still gets their full time. On an untimed one, this is the last moment to submit.`}</p>}
              <p className="mt-1">The timezone also applies to the application dates above.</p>
            </div>
          )}
        </fieldset>

        <p className="mt-3 text-xs text-slate-400">Build reusable assessments in the <Link href="/admin/assessments" className="text-brand-600">Assessments library</Link>.</p>
      </SettingsSection>

      {/* Save lives in the drawer's sticky footer, not down here. */}

      <AssessmentDrawer
        open={builderOpen}
        assessmentId={builderTarget}
        onClose={() => setBuilderOpen(false)}
        onSaved={onAssessmentSaved}
        onDeleted={onAssessmentDeleted}
        zClass="z-[60]"
      />

      <Drawer
        open={showPreview}
        onClose={() => setShowPreview(false)}
        width="md"
        /* Above the settings drawer this one is opened from. */
        zClass="z-[60]"
        title="Application preview"
        subtitle="Exactly what an applicant sees on the apply page."
      >
        <ApplyFormPreview
          description={description}
          fields={formFields}
          levels={levelOptions}
          hasAssessment={pool.some((p) => p.assessmentId)}
          required={required}
          assessmentMode={assessmentMode}
        />
      </Drawer>
    </div>
  );
});
IntakePanel.displayName = 'IntakePanel';

/** Read-only mock of exactly what an applicant will see on the apply page. */
function ApplyFormPreview({ description, fields, levels, hasAssessment, required, assessmentMode = 'after_form' }: { description?: string; fields: IntakeFormField[]; levels: { key: string; label: string }[]; hasAssessment: boolean; required: boolean; assessmentMode?: string }) {
  const hasDesc = !!description && !!description.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  const Row = ({ label, req, children }: { label: string; req?: boolean; children: React.ReactNode }) => (
    <div>
      <label className="block text-xs font-medium text-slate-600 mb-1">{label}{req && <span className="text-rose-500"> *</span>}</label>
      {children}
    </div>
  );
  const Box = () => <div className="h-8 rounded-lg border border-slate-200 bg-slate-50" />;

  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-canvas p-4 space-y-3">
      <p className="text-[11px] uppercase tracking-wide text-slate-400">Applicant sees</p>
      {hasDesc && <RichContent html={description} className="text-slate-600 border-b border-slate-100 pb-3" />}
      <div className="grid grid-cols-2 gap-3">
        <Row label="First name"><Box /></Row>
        <Row label="Last name"><Box /></Row>
      </div>
      <Row label="Email" req><Box /></Row>
      {levels.length > 0 && (
        <Row label="Your level" req>
          <div className="h-8 rounded-lg border border-slate-200 bg-slate-50 flex items-center px-2 text-xs text-slate-400">{levels.map((l) => l.label).join(' / ')}</div>
        </Row>
      )}
      {fields.map((f) => (
        <Row key={f.key} label={f.label || '(untitled)'} req={f.required}>
          {f.type === 'textarea' ? <div className="h-14 rounded-lg border border-slate-200 bg-slate-50" />
            : f.type === 'checkboxes' ? <div className="text-xs text-slate-500">{(f.options || []).map((o) => `☐ ${o}`).join('   ') || '☐ option'}</div>
            : f.type === 'select' ? <div className="h-8 rounded-lg border border-slate-200 bg-slate-50 flex items-center px-2 text-xs text-slate-400">{(f.options || [])[0] || 'Select…'}</div>
            : f.type === 'yes_no' ? <div className="text-xs text-slate-500">○ Yes &nbsp; ○ No</div>
            : <Box />}
        </Row>
      ))}
      {hasAssessment && (
        <p className="text-xs rounded-lg bg-brand-50 dark:bg-brand-500/15 text-brand-800 px-3 py-2">
          + {required ? 'Required' : 'Optional'} assessment ({assessmentMode === 'on_invite' ? 'sent by email when you choose' : 'one assigned at random after submitting'})
        </p>
      )}
    </div>
  );
}

/** Read-only view of an applicant's assessment answers + manual grading. */
/**
 * Where this applicant is placed, and why.
 *
 * The level is the admin's to set: the review's answer is the default, not the
 * only option, so this is a list of every level the intake has rather than two
 * buttons offering the two the machine happened to consider. The reasoning
 * underneath is one line — what settled it — with the per-criterion evidence
 * folded away, because an admin deciding at speed needs the answer, not the
 * working.
 */
function LevelEvidencePanel({ app, levels, levelLabel, onApplied }: {
  app: Application; levels: { key: string; label: string }[]; levelLabel: (k: string) => string; onApplied: () => void;
}) {
  const ev = app.levelEvidence;
  const confirmed = Boolean(app.levelConfirmedAt);
  const suggested = app.recommendedLevel || app.level || '';
  const [picked, setPicked] = useState(suggested);
  const [busy, setBusy] = useState(false);
  const [showWorking, setShowWorking] = useState(false);
  useEffect(() => { setPicked(app.recommendedLevel || app.level || ''); }, [app.recommendedLevel, app.level]);
  if (!ev) return null;

  const mark = (v: boolean | null) => (v === true ? '✓' : v === false ? '✗' : '?');
  const tone = (v: boolean | null) => (v === true ? 'text-emerald-600' : v === false ? 'text-rose-500' : 'text-slate-400');
  const criteria = Object.entries(ev.criteria || {});
  const met = criteria.filter(([, c]) => c.verdict === true).length;
  const differs = Boolean(app.recommendedLevel && ev.selfSelected && app.recommendedLevel !== ev.selfSelected);
  const options: SelectOption[] = (levels.length ? levels : [{ key: app.level || '', label: levelLabel(app.level || '') }])
    .filter((l) => l.key)
    .map((l) => ({
      value: l.key,
      label: l.label || l.key,
      meta: l.key === app.recommendedLevel ? 'Suggested' : l.key === ev.selfSelected ? 'They picked' : undefined,
    }));

  /** Settle it at whatever the admin chose — the suggestion unless they moved it. */
  const settle = async () => {
    setBusy(true);
    try {
      await applicationApi.confirmLevel(app.id, picked || undefined);
      toast.success(`Placed at ${levelLabel(picked) || picked}`);
      onApplied();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not set the level'));
    } finally { setBusy(false); }
  };

  return (
    <div className={`rounded-xl border p-4 ${confirmed ? 'border-slate-200' : 'border-amber-200 bg-amber-50/60 dark:bg-amber-500/10'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-800">Level placement</p>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${confirmed
          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
          : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200'}`}>
          {confirmed ? 'Settled' : 'Waiting on you'}
        </span>
      </div>

      {/* The whole decision in one line. */}
      <p className="mt-1 text-xs text-slate-600">
        They picked <strong>{levelLabel(ev.selfSelected || '') || ev.selfSelected || '—'}</strong>
        {app.recommendedLevel && <> · the review says <strong>{levelLabel(app.recommendedLevel)}</strong>{differs ? ', which is different' : ', the same'}</>}
        {confirmed && <> · placed at <strong>{levelLabel(app.level || '') || app.level}</strong></>}
      </p>

      {/* Any level, with the review's answer already chosen. */}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-44 flex-1">
          <label className="mb-1 block text-[11px] font-medium text-slate-500">Place them at</label>
          <SelectMenu value={picked} onChange={setPicked} options={options} ariaLabel="Level" searchable={false} />
        </div>
        <button
          onClick={settle}
          disabled={busy || !picked || (confirmed && picked === app.level)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {confirmed ? 'Move them' : 'Confirm'}
        </button>
      </div>
      {!confirmed && (
        <p className="mt-1.5 text-[11px] text-amber-800">
          Nothing is given to them until this is settled, because the level chooses their work.
        </p>
      )}

      {/* Why, in a sentence. The working is behind a toggle. */}
      {ev.reason && <p className="mt-3 text-xs text-slate-700">{ev.reason}</p>}
      {criteria.length > 0 && (
        <button
          type="button"
          onClick={() => setShowWorking((v) => !v)}
          aria-expanded={showWorking}
          className="mt-2 text-[11px] font-medium text-brand-700 hover:text-brand-800"
        >
          {showWorking ? 'Hide the evidence' : `Show the evidence (${met} of ${criteria.length} met)`}
        </button>
      )}
      {showWorking && (
        <div className="mt-2 space-y-1.5 border-t border-slate-200 pt-2">
          {ev.coherence && <p className="flex items-start gap-1 text-xs text-amber-700"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />{ev.coherence}</p>}
          {criteria.map(([key, c]) => (
            <div key={key} className="text-xs">
              <span className={`font-semibold ${tone(c.verdict)}`}>{mark(c.verdict)}</span>{' '}
              <span className="text-slate-700">{key.replace(/_/g, ' ')}</span>
              {c.quote && <p className="ml-4 mt-0.5 italic text-slate-500">&ldquo;{c.quote}&rdquo;</p>}
              {!c.quote && c.note && <p className="ml-4 mt-0.5 text-slate-400">{c.note}</p>}
            </div>
          ))}
        </div>
      )}

      {/* Things that are wrong rather than merely informative stay in plain sight. */}
      {app.levelChangedAfterAssessment && (
        <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs text-rose-800">
          The level moved after they sat their assessment, so their score belongs to a paper written for a different
          level. Read the submission before trusting the score, or send them the right paper.
        </p>
      )}
      {ev.evidenceThin && (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
          None of your {ev.criteriaCount ?? 0} criteria could be judged from what this applicant was asked, so this is a
          fallback placement rather than a finding (Admissions settings → Level criteria).
        </p>
      )}
    </div>
  );
}

/** Inline "Pass ≥ N%" gate for the cohort — an applicant passes when their score
 *  reaches this percent of the assessment max. Blank removes the gate. */
function PassThresholdControl({ cohortId, value, onSaved }: { cohortId: string; value: number | null; onSaved: () => void }) {
  const [v, setV] = useState(value != null ? String(value) : '');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setV(value != null ? String(value) : ''); }, [value]);
  const save = async () => {
    const trimmed = v.trim();
    const n = trimmed === '' ? null : Number(trimmed);
    if (n != null && (!Number.isFinite(n) || n < 0 || n > 100)) { toast.error('Pass % must be 0–100'); return; }
    if ((value ?? null) === n) return;
    setSaving(true);
    try { await cohortApi.update(cohortId, { passThreshold: n }); onSaved(); toast.success(n == null ? 'Pass gate removed' : `Pass set at ${n}%`); }
    catch { toast.error('Could not save pass threshold'); }
    finally { setSaving(false); }
  };
  return (
    <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600" title="Applicants at/above this % of the assessment max are marked PASS">
      <span className="text-slate-500">Pass ≥</span>
      <input
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        inputMode="numeric"
        placeholder="—"
        className="w-9 text-center bg-transparent focus:outline-none"
      />
      <span className="text-slate-500">%</span>
      {saving && <Loader2 className="w-3 h-3 animate-spin" />}
    </div>
  );
}

/** Marking their answers, one by one, on a page of its own. */
const reviewPath = (cohortId: string, applicationId?: string) => workspacePath(`/admin/cohorts/${cohortId}/review${applicationId ? `?application=${applicationId}` : ''}`);
export default function CohortReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const {
    cohort, applications, loading, statusFilter, setStatusFilter,
    passThreshold, refetch, importRows, updateApplication, acceptApplication, rejectApplication,
  } = useCohortApplications(id);

  const [open, setOpen] = useState<Application | null>(null);
  // Who Previous and Next go through: the list as it was when the card opened,
  // so scoring somebody can't drop them from a filtered list mid-way.
  const [queue, setQueue] = useState<string[]>([]);
  const [start, setStart] = useState<CardStart>({});
  const [acting, setActing] = useState<string | null>(null);
  const [tableRef, tableOverflows] = useOverflows();
  const confirm = useConfirm();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Settings open in a drawer now, so the open state is deliberately NOT
  // remembered: a sheet that reopens itself on every visit is in the way.
  const router = useRouter();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const intakeRef = useRef<IntakePanelHandle>(null);
  // Range selection. `lastIndex` is the anchor for shift-click: click one row,
  // shift-click another, and everything between them toggles as a block — the
  // natural "from this to this" without dragging. Indices are into `filtered`
  // (the full ordered list), so a range spans pages, not just what's on screen.
  const lastIndexRef = useRef<number | null>(null);
  const toggleOne = (rowId: string, index?: number, shiftKey = false) => {
    if (shiftKey && lastIndexRef.current != null && typeof index === 'number') {
      const [lo, hi] = [lastIndexRef.current, index].sort((a, b) => a - b);
      const ids = filtered.slice(lo, hi + 1).map((a) => a.id);
      // Match the anchor row's new state across the whole range (select or clear).
      const selecting = !selected.has(rowId);
      setSelected((prev) => {
        const n = new Set(prev);
        for (const rid of ids) selecting ? n.add(rid) : n.delete(rid);
        return n;
      });
    } else {
      setSelected((prev) => { const n = new Set(prev); n.has(rowId) ? n.delete(rowId) : n.add(rowId); return n; });
    }
    if (typeof index === 'number') lastIndexRef.current = index;
  };
  /** Select the first N of the filtered order (what "first 50" means). */
  const selectFirst = (n: number) => setSelected(new Set(filtered.slice(0, n).map((a) => a.id)));
  /** Select an inclusive, 1-based range of the filtered order ("rows 20 to 60"). */
  const selectRange = (from: number, to: number) => {
    const lo = Math.max(1, Math.min(from, to));
    const hi = Math.min(filtered.length, Math.max(from, to));
    setSelected(new Set(filtered.slice(lo - 1, hi).map((a) => a.id)));
  };
  // Pass/fail from the cohort threshold (percent of the applicant's max score).
  const passOf = (a: Application): 'pass' | 'fail' | null => {
    if (passThreshold == null || a.maxScore == null || !a.maxScore || a.assessmentScore == null) return null;
    return (Number(a.assessmentScore) / a.maxScore) * 100 >= passThreshold ? 'pass' : 'fail';
  };

  // ── Filters (all client-side: the whole cohort is already loaded) ──────────
  const [query, setQuery] = useState('');
  const [scoreFilter, setScoreFilter] = useState<'all' | 'scored' | 'unscored' | 'pass' | 'fail'>('all');
  const [levelFit, setLevelFit] = useState<'all' | 'mismatch' | 'match' | 'unchecked'>('all');
  const [levelFilter, setLevelFilter] = useState<string>('all');
  // Where a human stands on them: accepted or not, level confirmed or not.
  const [decisionFilter, setDecisionFilter] = useState<'all' | 'accepted' | 'not_accepted' | 'confirmed' | 'unconfirmed'>('all');
  const [stageFilter, setStageFilter] = useState<string>('all');
  // Set by clicking a column title. Null is the resting order: newest first.
  const [sort, setSort] = useState<ColumnSort>(null);

  // Live count per status tab, from the FULL set (not the filtered view).
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: applications.length };
    for (const a of applications) counts[a.status] = (counts[a.status] || 0) + 1;
    return counts;
  }, [applications]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = applications.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      // Every applicant at that level, reviewed or not, accepted or not: the
      // level they are treated as, else the one they picked themselves, else
      // the one "Check levels" recommended (the "→ Beginner" chip).
      if (levelFilter !== 'all' && levelOf(a) !== levelFilter) return false;
      if (decisionFilter === 'accepted' && a.status !== 'accepted') return false;
      if (decisionFilter === 'not_accepted' && a.status === 'accepted') return false;
      if (decisionFilter === 'confirmed' && !a.levelConfirmedAt) return false;
      if (decisionFilter === 'unconfirmed' && a.levelConfirmedAt) return false;
      if (stageFilter === 'has_submitted' ? !hasSubmitted(a) : stageFilter !== 'all' && (a.stage || 'added') !== stageFilter) return false;
      if (scoreFilter === 'scored' && a.assessmentScore == null) return false;
      if (scoreFilter === 'unscored' && a.assessmentScore != null) return false;
      if (scoreFilter === 'pass' && passOf(a) !== 'pass') return false;
      if (scoreFilter === 'fail' && passOf(a) !== 'fail') return false;
      if (levelFit === 'mismatch' && !(a.recommendedLevel && a.recommendedLevel !== a.level)) return false;
      if (levelFit === 'match' && !(a.recommendedLevel && a.recommendedLevel === a.level)) return false;
      if (levelFit === 'unchecked' && a.recommendedLevel) return false;
      if (q) {
        const hay = `${a.firstName || ''} ${a.lastName || ''} ${a.email}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const levels = (cohort?.levels || []).map((l) => l.key);
    // Steps and statuses follow the order of the process, not the alphabet.
    const placeIn = (list: string[], key?: string | null) => { const at = list.indexOf(key || ''); return at < 0 ? null : at; };
    const valueOf = (a: Application, key: string): SortValue => {
      if (key === 'name') return fullName(a);
      if (key === 'wants') return a.programPreference;
      if (key === 'email') return a.email;
      if (key === 'phone') return a.phone;
      if (key === 'applied') return new Date(a.createdAt).getTime();
      if (key === 'level') return placeIn(levels, a.level || a.selfSelectedLevel);
      if (key === 'stage') return placeIn(Object.keys(STAGE_META), a.stage || 'added');
      if (key === 'status') return placeIn(STATUS_TABS.map((t) => t.key), a.status);
      if (key === 'score') return a.assessmentScore == null ? null : Number(a.assessmentScore);
      const v = (a.responses || {})[key.slice(5)] as unknown;
      return v == null || typeof v === 'number' ? v : typeof v === 'string' ? v.trim() : JSON.stringify(v);
    };
    return [...rows].sort((a, b) => (
      (sort && compareValues(valueOf(a, sort.key), valueOf(b, sort.key), sort.dir))
      || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    ));
  }, [applications, statusFilter, levelFilter, decisionFilter, stageFilter, scoreFilter, levelFit, query, sort, passThreshold, cohort]); // eslint-disable-line react-hooks/exhaustive-deps

  // Headline numbers for the cohort (always the full set, not the filter).
  const stats = useMemo(() => {
    const passed = applications.filter((a) => passOf(a) === 'pass').length;
    const accepted = applications.filter((a) => a.status === 'accepted').length;
    const levelMismatch = applications.filter((a) => a.recommendedLevel && a.recommendedLevel !== a.level).length;
    return { total: applications.length, ...intakeCounts(applications), passed, accepted, levelMismatch };
  }, [applications, passThreshold]); // eslint-disable-line react-hooks/exhaustive-deps

  // Paginate the filtered view — 305 rows in one DOM table is needlessly heavy.
  const PAGE_SIZE = 25;
  const [page, setPage] = useState(1);
  // A new order also drops the shift-click anchor: it pointed at a row number.
  useEffect(() => { setPage(1); lastIndexRef.current = null; }, [statusFilter, levelFilter, decisionFilter, stageFilter, scoreFilter, levelFit, query, sort]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page]);
  const filteredIds = useMemo(() => filtered.map((a) => a.id), [filtered]);
  const exportPeople = useMemo(() => applications.map((a) => {
    const step = STAGE_META[a.stage || 'added'] ? a.stage || 'added' : 'added';
    return { id: a.id, step, stepLabel: STAGE_META[step].label, submitted: hasSubmitted(a), scored: a.assessmentScore != null, pass: passOf(a) };
  }), [applications, passThreshold]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── "Select" menu: bulk-select without clicking each row ──────────────────
  const [selMenuOpen, setSelMenuOpen] = useState(false);
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const applyRange = () => {
    const f = parseInt(rangeFrom, 10), t = parseInt(rangeTo, 10);
    if (Number.isNaN(f) || Number.isNaN(t)) return;
    selectRange(f, t);
    setSelMenuOpen(false);
  };
  const quickCounts = [25, 50, 100, 200].filter((n) => n < filtered.length);

  // ── Configurable columns ──────────────────────────────────────────────────
  // Built-ins plus every field on the cohort's own intake form, so you can show
  // exactly what you triage on (e.g. GitHub, city, years of experience).
  const availableColumns = useMemo(() => {
    const base = [
      { key: 'wants', label: 'Wants' },
      ...((cohort?.levels?.length ?? 0) > 0 ? [{ key: 'level', label: 'Level' }] : []),
      { key: 'stage', label: 'Step' },
      { key: 'status', label: 'Status' },
      { key: 'score', label: 'Score' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'applied', label: 'Applied on' },
    ];
    const formFields = ((cohort?.intakeFormSchema as { key: string; label: string }[] | undefined) || [])
      .filter((f) => f && f.key && f.label)
      .map((f) => ({ key: `resp:${f.key}`, label: f.label }));
    // Anything present in the data but not on the form (imported columns).
    const seen = new Set([...base.map((c) => c.key), ...formFields.map((c) => c.key)]);
    const extra: { key: string; label: string }[] = [];
    for (const a of applications) {
      for (const k of Object.keys(a.responses || {})) {
        const key = `resp:${k}`;
        if (!seen.has(key)) { seen.add(key); extra.push({ key, label: k }); }
      }
    }
    return [...base, ...formFields, ...extra];
  }, [cohort, applications]);

  const DEFAULT_COLS = ['wants', 'level', 'stage', 'status', 'score'];
  const [visibleCols, setVisibleCols] = useState<string[]>(DEFAULT_COLS);
  const [colsOpen, setColsOpen] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = localStorage.getItem(`pathment-cohort-cols:${id}`);
    if (saved) { try { setVisibleCols(JSON.parse(saved)); } catch { /* keep defaults */ } }
  }, [id]);
  const toggleCol = (key: string) => {
    // Never leave the list ordered by a column that can no longer be seen.
    if (sort?.key === key && visibleCols.includes(key)) setSort(null);
    setVisibleCols((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      if (typeof window !== 'undefined') localStorage.setItem(`pathment-cohort-cols:${id}`, JSON.stringify(next));
      return next;
    });
  };
  // Keep the admin's chosen order stable (as listed in availableColumns).
  const shownColumns = useMemo(
    () => availableColumns.filter((c) => visibleCols.includes(c.key)),
    [availableColumns, visibleCols]
  );

  /** One cell's content for a row. */
  const renderCell = (a: Application, key: string) => {
    if (key === 'wants') return a.programPreference || '-';
    if (key === 'email') return a.email;
    if (key === 'phone') return a.phone || '-';
    if (key === 'applied') return a.createdAt ? new Date(a.createdAt).toLocaleDateString() : '-';
    if (key === 'level') {
      return (
        <div className="flex items-center gap-1.5">
          <span>{(a.level || a.selfSelectedLevel) ? levelLabel(a.level || a.selfSelectedLevel) : '—'}</span>
          {a.recommendedLevel && a.recommendedLevel !== a.level && (
            <span title={a.levelEvidence?.reason || ''} className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
              → {levelLabel(a.recommendedLevel)}
            </span>
          )}
          {a.recommendedLevel && a.recommendedLevel === a.level && (
            <span title="Recommendation matches what they picked" className="text-emerald-600 text-[10px] font-semibold">✓</span>
          )}
        </div>
      );
    }
    if (key === 'status') {
      return <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${STATUS_CHIP[a.status]}`}>{a.status.replace(/_/g, ' ')}</span>;
    }
    if (key === 'stage') {
      return (
        <div>
          <StageChip stage={a.stage} />
          {hasOwnTime(a) && <p className="mt-1 w-40 text-[11px] text-amber-700 dark:text-amber-400" title="Their own assessment time, not the intake’s">{describeTimes(a.assessmentOpensAt, a.assessmentDeadline, intakeZone(cohort))}</p>}
        </div>
      );
    }
    if (key === 'score') {
      return (
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="text-slate-700">{a.assessmentScore != null ? `${Number(a.assessmentScore)}${a.maxScore ? `/${Number(a.maxScore)}` : ''}` : '-'}</span>
          {passOf(a) === 'pass' && <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-semibold">PASS</span>}
          {passOf(a) === 'fail' && <span className="px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-semibold">FAIL</span>}
          {a.aiOverall != null && <span title="The AI's overall opinion of this applicant, out of 100. It is not part of the score." className="w-full whitespace-nowrap text-[10px] font-medium text-violet-600">AI fit {a.aiOverall}%</span>}
        </div>
      );
    }
    if (key.startsWith('resp:')) {
      const v = (a.responses || {})[key.slice(5)];
      if (v == null || v === '') return '-';
      const text = typeof v === 'string' ? v : JSON.stringify(v);
      return /^https?:\/\//.test(text)
        ? <a href={text} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="whitespace-nowrap text-brand-600 underline">{text.length > 40 ? `${text.slice(0, 40)}…` : text}</a>
        : <span title={text}>{text.length > 60 ? `${text.slice(0, 60)}…` : text}</span>;
    }
    return '-';
  };

  // Select-all acts on what you're actually looking at (the filtered set).
  const allSelected = filteredIds.length > 0 && filteredIds.every((fid) => selected.has(fid));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(filteredIds));
  const [importing, setImporting] = useState(false);
  // Rows held back by the application cap — offer a one-click "import anyway".
  const [capHeld, setCapHeld] = useState<{ rows: Record<string, string>[]; skipped: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const runImport = async (rows: Record<string, string>[], allowExceed = false) => {
    setImporting(true);
    const report = await importRows(rows, allowExceed);
    setImporting(false);
    const capSkips = (report?.skipped || []).filter((s) => /application cap/i.test(s.reason)).length;
    if (!allowExceed && capSkips > 0) setCapHeld({ rows, skipped: capSkips });
    else setCapHeld(null);
  };

  const handleFile = (file: File) => {
    if (!file.name.endsWith('.csv')) { toast.error('Please upload a .csv file'); return; }
    const reader = new FileReader();
    reader.onload = async (e) => {
      const rows = parseCsvToRows(e.target?.result as string);
      if (rows.length === 0) { toast.error('No rows found. Ensure the CSV has a header row with an "email" column.'); return; }
      await runImport(rows);
    };
    reader.readAsText(file);
  };

  // Level key → label, for the applications table.
  const levelLabel = (key?: string | null) => (cohort?.levels || []).find((l) => l.key === key)?.label || key || '—';

  // Keep the open drawer in sync with refetched data.
  const liveOpen = open ? applications.find((a) => a.id === open.id) ?? open : null;
  const people = liveOpen ? queue.flatMap((qid) => applications.find((a) => a.id === qid) ?? []) : [];
  const openAt = liveOpen ? people.findIndex((a) => a.id === liveOpen.id) : -1;
  const openCard = (a: Application, at: CardStart = {}) => { setQueue(filteredIds); setStart(at); setOpen(a); };
  const act = async (a: Application, action: RowAction) => {
    if (action === 'mark' || action === 'review') return openCard(a, { tab: 'assessment' });
    if (action === 'view') return openCard(a);
    if (action === 'profile' || action === 'progress') return openCard(a, { tab: action });
    if (action === 'reject' || action === 'remove') return openCard(a, { asking: action });
    if (action === 'full_screen') return router.push(reviewPath(id, a.id));
    // The two that send an email ask first.
    const ok = await confirm(action === 'accept'
      ? { title: `Accept ${fullName(a)}?`, description: `They are emailed an invitation to the programme now, at ${a.email}.`, confirmLabel: 'Accept and invite' }
      : { title: `Send ${fullName(a)} the assessment?`, description: `Their private link is emailed now, to ${a.email}.`, confirmLabel: 'Send the email' });
    if (!ok) return;
    setActing(a.id);
    try {
      if (action === 'accept') await acceptApplication(a.id);
      else { await emailAssessment(a); await refetch(); }
    } finally { setActing(null); }
  };
  const goTo = (to?: Application) => to && (() => {
    setOpen(to);
    // The table behind turns to their page, so closing the card leaves you where you got to.
    const row = filteredIds.indexOf(to.id);
    if (row >= 0) setPage(Math.floor(row / PAGE_SIZE) + 1);
  });

  return (
    <div className="space-y-6">
      <div>
        <Link href="/admin/cohorts" className="inline-flex items-center gap-2 text-slate-600 hover:text-slate-900 mb-4">
          <ArrowLeft className="w-5 h-5" /> Back to cohorts
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-slate-900">{cohort?.name ?? 'Cohort'}</h1>
            <p className="text-slate-600 text-sm">{cohort?.program?.name ?? ''}</p>
          </div>
          <div className="flex items-center gap-2">
            {cohort && (
              <select
                value={cohort.status}
                onChange={(e) => cohortApi.update(id, { status: e.target.value }).then(refetch).catch(() => toast.error('Could not update status'))}
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="planning">Planning</option>
                <option value="open">Open</option>
                <option value="closed">Closed</option>
                <option value="running">Running</option>
                <option value="completed">Completed</option>
              </select>
            )}
            <button onClick={() => fileRef.current?.click()} disabled={importing} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700 disabled:bg-brand-400">
              {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} Import CSV
            </button>
            <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); if (fileRef.current) fileRef.current.value = ''; }} />
          </div>
        </div>
      </div>

      {/* Admissions settings — a summary you can read at a glance, and a drawer
          to change it in. It used to be a long form inline on this page, which
          pushed the applicant list below the fold and grew every time a field
          was added. The facts most often checked are here, so the usual visit
          needs no drawer at all. */}
      {cohort && (() => { const linkLive = Boolean(cohort.publicEnabled && cohort.publicSlug); return (
        <div className="rounded-2xl border border-slate-200 bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-sm font-medium text-slate-900">
                <Settings className="h-4 w-4 text-slate-400" /> Admissions settings
              </h2>
              <p className="mt-1 text-xs text-slate-500">How people apply to this intake, and what they are asked.</p>
            </div>
            <button
              onClick={() => setSettingsOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              <Pencil className="h-3.5 w-3.5" /> Edit settings
            </button>
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
            {([
              // Same rule the form uses: a slug can exist while the link is off,
              // and saying "On" for a link nobody can apply through would lie.
              ['Public link', linkLive ? 'On' : 'Off', linkLive ? 'text-emerald-700' : 'text-slate-400'],
              ['Apply window', applyWindowLabel(cohort), 'text-slate-700'],
              ['Seats', cohort.capacity != null ? String(cohort.capacity) : 'Unlimited', 'text-slate-700'],
              ['Levels', (cohort.levels?.length ?? 0) > 0 ? `${cohort.levels?.length}` : 'None', 'text-slate-700'],
              [
                'Assessment',
                cohort.assessmentRequired ? 'Required' : 'Optional',
                cohort.assessmentRequired ? 'text-slate-700' : 'text-slate-400',
              ],
            ] as const).map(([label, value, tone]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[11px] uppercase tracking-wide text-slate-400">{label}</dt>
                <dd className={`mt-0.5 truncate text-sm font-medium ${tone}`}>{value}</dd>
              </div>
            ))}
          </dl>

          {linkLive && (
            <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-3">
              <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                {applyUrlFor(String(cohort.publicSlug))}
              </code>
              <button
                onClick={() => { navigator.clipboard?.writeText(applyUrlFor(String(cohort.publicSlug))); toast.success('Link copied'); }}
                className="shrink-0 rounded-lg border border-slate-200 p-2 hover:bg-slate-100"
                aria-label="Copy application link"
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      ); })()}

      {/*
        Deleting the intake. Down here on purpose: the preview is the point,
        and it belongs where somebody has already read what this intake is
        rather than next to the buttons they press every day.
      */}
      {cohort && (
        <div className="rounded-2xl border border-slate-200 p-5">
          <p className="text-sm font-medium text-slate-800">Danger zone</p>
          <p className="mt-0.5 mb-3 text-xs text-slate-500">
            Deleting an intake takes its applications and their assessment attempts with it. Accounts, enrollments
            and clan memberships that came out of it are left alone.
          </p>
          <DeleteWithPreview
            what="intake"
            label="Delete this intake"
            load={() => cohortApi.deletionPreview(id)}
            remove={(force) => cohortApi.remove(id, force)}
            onDeleted={() => router.push(workspacePath('/admin/cohorts'))}
          />
        </div>
      )}

      {cohort && (
        <Drawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          width="xl"
          title="Admissions settings"
          subtitle={cohort.name}
          footer={(dismiss) => (
            <>
              <button onClick={dismiss} className="rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">Cancel</button>
              <button
                onClick={() => intakeRef.current?.save()}
                disabled={settingsBusy}
                className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {settingsBusy && <Loader2 className="h-4 w-4 animate-spin" />} Save settings
              </button>
            </>
          )}
        >
          <IntakePanel
            ref={intakeRef}
            cohortId={id}
            cohort={cohort}
            onChange={refetch}
            onBusyChange={setSettingsBusy}
          />
        </Drawer>
      )}

      {capHeld && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
          <span className="text-amber-800">{capHeld.skipped} row{capHeld.skipped === 1 ? '' : 's'} skipped. The cohort is at its application cap.</span>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={() => setCapHeld(null)} className="px-3 py-1.5 rounded-lg text-amber-800 hover:bg-amber-100 text-xs font-medium">Dismiss</button>
            <button onClick={() => runImport(capHeld.rows, true)} disabled={importing} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
              {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Import anyway (exceed cap)
            </button>
          </div>
        </div>
      )}

      {/* Headline numbers for the whole cohort */}
      {applications.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-8 gap-2">
          {[
            { label: 'Applicants', value: stats.total, tone: 'text-slate-900' },
            { label: 'Not submitted', value: stats.notSubmitted, tone: 'text-blue-700' },
            { label: 'Submitted', value: stats.submitted, tone: 'text-slate-900' },
            { label: 'To score', value: stats.toScore, tone: 'text-amber-700' },
            { label: 'Scored', value: stats.scored, tone: 'text-slate-900' },
            { label: passThreshold != null ? `Passed (≥${passThreshold}%)` : 'Passed', value: passThreshold != null ? stats.passed : '—', tone: 'text-emerald-700' },
            { label: 'Accepted', value: stats.accepted, tone: 'text-emerald-700' },
            { label: 'Level mismatch', value: stats.levelMismatch, tone: stats.levelMismatch ? 'text-amber-700' : 'text-slate-900' },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-slate-200 bg-card px-3 py-2">
              <p className="text-[11px] text-slate-500">{s.label}</p>
              <p className={`text-lg font-semibold tabular-nums ${s.tone}`}>{s.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Filter tabs — each with a live count from the full cohort */}
      <div className="flex flex-wrap items-center gap-0 border-b border-slate-200">
        {STATUS_TABS.map((t) => {
          const n = statusCounts[t.key] || 0;
          return (
            <button
              key={t.key}
              onClick={() => setStatusFilter(t.key)}
              className={`-mb-px border-b-2 px-3.5 py-2 text-sm font-medium transition-colors inline-flex items-center gap-1.5 ${statusFilter === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'} ${n === 0 && t.key !== 'all' ? 'opacity-40' : ''}`}
            >
              {t.label}
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${statusFilter === t.key ? 'bg-brand-100 text-brand-700' : 'bg-slate-100 text-slate-500'}`}>{n}</span>
            </button>
          );
        })}
        <div className="ml-auto mb-1 flex flex-wrap items-center gap-2">
          {selected.size > 0 && (
            <button onClick={() => setSelected(new Set())} className="text-xs text-slate-500 hover:text-slate-800">Clear ({selected.size})</button>
          )}
          <div className="relative">
            <button
              onClick={() => setSelMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:border-brand-300 hover:text-brand-700"
            >
              <CheckSquare className="w-3.5 h-3.5" /> Select
              {selected.size > 0 && <span className="tabular-nums text-brand-600">· {selected.size}</span>}
              <ChevronDown className="w-3 h-3" />
            </button>
            {selMenuOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setSelMenuOpen(false)} />
                <div className="absolute right-0 z-30 mt-1 w-60 rounded-lg border border-slate-200 bg-card shadow-lg p-1.5">
                  <p className="px-2 pt-1 pb-1.5 text-[11px] text-slate-400">
                    Selects from the {filtered.length} matching the current filters &amp; sort
                  </p>
                  <button onClick={() => { setSelected(new Set(filteredIds)); setSelMenuOpen(false); }} className="w-full text-left px-2 py-1.5 rounded-md text-sm text-slate-700 hover:bg-slate-100">
                    All {filtered.length}
                  </button>
                  {quickCounts.map((n) => (
                    <button key={n} onClick={() => { selectFirst(n); setSelMenuOpen(false); }} className="w-full text-left px-2 py-1.5 rounded-md text-sm text-slate-700 hover:bg-slate-100">
                      First {n}
                    </button>
                  ))}
                  <div className="mt-1 border-t border-slate-100 px-2 pt-2 pb-1">
                    <p className="text-[11px] text-slate-400 mb-1.5">Rows, by position in the list</p>
                    <div className="flex items-center gap-1.5">
                      <input
                        value={rangeFrom} onChange={(e) => setRangeFrom(e.target.value.replace(/\D/g, ''))}
                        onKeyDown={(e) => e.key === 'Enter' && applyRange()}
                        placeholder="20" inputMode="numeric"
                        className="w-14 rounded-md border border-slate-200 px-2 py-1 text-sm text-center bg-card focus:outline-none focus:ring-2 focus:ring-brand-500"
                      />
                      <span className="text-xs text-slate-400">to</span>
                      <input
                        value={rangeTo} onChange={(e) => setRangeTo(e.target.value.replace(/\D/g, ''))}
                        onKeyDown={(e) => e.key === 'Enter' && applyRange()}
                        placeholder="60" inputMode="numeric"
                        className="w-14 rounded-md border border-slate-200 px-2 py-1 text-sm text-center bg-card focus:outline-none focus:ring-2 focus:ring-brand-500"
                      />
                      <button onClick={applyRange} className="ml-auto rounded-md bg-brand-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-700">Go</button>
                    </div>
                  </div>
                  <p className="px-2 pt-2 pb-0.5 text-[11px] text-slate-400">Tip: shift-click two rows to select the range between them.</p>
                </div>
              </>
            )}
          </div>
          {passThreshold != null && applications.some((a) => passOf(a) === 'pass') && (
            <button
              onClick={() => setSelected(new Set(applications.filter((a) => passOf(a) === 'pass').map((a) => a.id)))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
            >
              <CheckSquare className="w-3.5 h-3.5" /> Select passed
            </button>
          )}
          {stats.submitted > 0 && (
            <Link href={reviewPath(id)} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700">
              <PenLine className="w-3.5 h-3.5" /> Review answers{stats.toScore ? ` (${stats.toScore})` : ''}
            </Link>
          )}
          <PassThresholdControl cohortId={id} value={passThreshold} onSaved={refetch} />
          {/* Selected applicants → each gets their level's assessment by email. */}
          <SendAssessmentButton cohortId={id} applicationIds={[...selected]} onDone={() => { setSelected(new Set()); refetch(); }} />
          {cohort && (
            <SetAssessmentTimeButton cohortId={id} cohort={cohort} onDone={() => { setSelected(new Set()); refetch(); }}
              applicants={applications.filter((a) => selected.has(a.id)).map((a) => ({ id: a.id, name: fullName(a), assessmentOpensAt: a.assessmentOpensAt, assessmentDeadline: a.assessmentDeadline }))} />
          )}
          {/*
            There is no "add to a pool" here any more. An applicant reaches a
            selection round by being ACCEPTED into the intake the round is
            attached to — one road in, which is what stopped unreviewed people
            appearing in rounds with work.
          */}
          <IntakeScoreToolbar cohortId={id} cohortName={cohort?.name || 'cohort'} levels={Array.isArray(cohort?.levels) ? cohort.levels : []} selectedIds={[...selected]} visibleIds={filteredIds} everyone={exportPeople} onDone={() => { setSelected(new Set()); refetch(); }} />
          <button
            onClick={() => refetch()}
            disabled={loading}
            title="Refresh applicants"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Search + score / level */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-56">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name or email…"
            className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>
        <select value={scoreFilter} onChange={(e) => setScoreFilter(e.target.value as typeof scoreFilter)} className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
          <option value="all">Any score</option>
          <option value="scored">Scored</option>
          <option value="unscored">Not scored</option>
          <option value="pass">Passed</option>
          <option value="fail">Failed</option>
        </select>
        {(cohort?.levels?.length ?? 0) > 0 && (
          <select value={levelFit} onChange={(e) => setLevelFit(e.target.value as typeof levelFit)} className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="all">Any level fit</option>
            <option value="mismatch">Level mismatch</option>
            <option value="match">Level confirmed</option>
            <option value="unchecked">Not level-checked</option>
          </select>
        )}
        {(cohort?.levels?.length ?? 0) > 0 && (
          <select value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)} className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="all">All levels</option>
            {(cohort?.levels || []).map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
          </select>
        )}
        <select value={decisionFilter} onChange={(e) => setDecisionFilter(e.target.value as typeof decisionFilter)} aria-label="Decision" className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
          <option value="all">Any decision</option>
          <option value="accepted">Accepted</option>
          <option value="not_accepted">Not accepted</option>
          <option value="confirmed">Level confirmed</option>
          <option value="unconfirmed">Level not confirmed</option>
        </select>
        <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)} aria-label="Filter by step" className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
          <option value="all">All steps</option>
          {stats.submitted > 0 && <option value="has_submitted">Everyone who submitted ({stats.submitted})</option>}
          {Object.entries(STAGE_META).map(([k, m]) => {
            const n = applications.filter((a) => (a.stage || 'added') === k).length;
            return n ? <option key={k} value={k}>{m.label} ({n})</option> : null;
          })}
        </select>
        <span className="text-xs text-slate-500 tabular-nums">
          {filtered.length} of {applications.length}
        </span>
        <div className="relative">
          <button
            onClick={() => setColsOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:border-brand-300 hover:text-brand-700"
          >
            <Columns3 className="w-4 h-4" /> Columns
          </button>
          {colsOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setColsOpen(false)} />
              <div className="absolute right-0 z-30 mt-1 w-64 max-h-72 overflow-y-auto rounded-lg border border-slate-200 bg-card shadow-lg p-1">
                <p className="px-2 py-1.5 text-[11px] text-slate-400">Show columns, including anything from your intake form</p>
                {availableColumns.map((c) => (
                  <button
                    key={c.key}
                    onClick={() => toggleCol(c.key)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-slate-50"
                  >
                    {visibleCols.includes(c.key)
                      ? <CheckSquare className="w-3.5 h-3.5 text-brand-600 shrink-0" />
                      : <Square className="w-3.5 h-3.5 text-slate-300 shrink-0" />}
                    <span className="truncate text-slate-700">{c.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        {(query || scoreFilter !== 'all' || levelFilter !== 'all' || decisionFilter !== 'all' || statusFilter !== 'all' || levelFit !== 'all') && (
          <button onClick={() => { setQuery(''); setScoreFilter('all'); setLevelFilter('all'); setDecisionFilter('all'); setStatusFilter('all'); setLevelFit('all'); }} className="text-xs text-slate-500 hover:text-slate-800 underline">Clear filters</button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-brand-600" /></div>
      ) : filtered.length === 0 ? (
        <div className="bg-card rounded-2xl border border-slate-200 py-16 text-center">
          <Kiko mood={applications.length === 0 ? 'wink' : 'thinking'} size={88} animated className="mx-auto mb-2" />
          <p className="text-slate-600">
            {applications.length === 0
              ? 'No applications here yet - import a CSV to bring applicants in.'
              : 'No applicants match these filters.'}
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-card">
          {/* Any number of columns can be shown: the table scrolls sideways, and the row's action stays in view. */}
          <div ref={tableRef} className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="w-10 px-3 py-3 text-right font-medium text-slate-400 tabular-nums">#</th>
                <th className="w-10 px-3 py-3">
                  <button onClick={toggleAll} title="Select all" className="text-slate-400 hover:text-brand-600 align-middle">
                    {allSelected ? <CheckSquare className="w-4 h-4 text-brand-600" /> : <Square className="w-4 h-4" />}
                  </button>
                </th>
                <SortHeader label="Applicant" column="name" sort={sort} onSort={(key) => setSort((cur) => nextSort(cur, key))} />
                {shownColumns.map((c) => (
                  <SortHeader key={c.key} label={c.label} column={c.key} sort={sort} onSort={(key) => setSort((cur) => nextSort(cur, key))} />
                ))}
                <th className={`relative right-0 sm:sticky bg-slate-50 px-3 py-3 text-left font-medium ${tableOverflows ? 'sm:shadow-[inset_1px_0_0_var(--color-slate-200)]' : ''}`}>Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((a, i) => {
                const globalIndex = (page - 1) * PAGE_SIZE + i;
                return (
                <tr key={a.id} className={`group hover:bg-slate-50 cursor-pointer ${selected.has(a.id) ? 'bg-brand-50/40' : ''}`} onClick={() => openCard(a)}>
                  <td className="px-3 py-3 text-right text-xs text-slate-400 tabular-nums">{globalIndex + 1}</td>
                  <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={(e) => toggleOne(a.id, globalIndex, e.shiftKey)}
                      title="Click to select · Shift-click to select a range"
                      className="text-slate-400 hover:text-brand-600 align-middle"
                    >
                      {selected.has(a.id) ? <CheckSquare className="w-4 h-4 text-brand-600" /> : <Square className="w-4 h-4" />}
                    </button>
                  </td>
                  <td className="px-3 py-3">
                    <p className="font-medium text-slate-900">{fullName(a)}</p>
                    <p className="text-xs text-slate-500">{a.email}</p>
                  </td>
                  {shownColumns.map((c) => (
                    <td key={c.key} className="px-3 py-3 text-slate-600 max-w-xs">{renderCell(a, c.key)}</td>
                  ))}
                  <td onClick={(e) => e.stopPropagation()} className={`relative right-0 cursor-default sm:sticky bg-card px-3 py-3 group-hover:bg-slate-50 ${tableOverflows ? 'sm:shadow-[inset_1px_0_0_var(--color-slate-200)]' : ''}`}>
                    <RowActions app={a} busy={acting === a.id} onPick={(action) => void act(a, action)} />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          {pageCount > 1 && (
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-sm">
              <span className="text-slate-500 tabular-nums">
                {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filtered.length)} of {filtered.length}
              </span>
              <div className="flex items-center gap-1">
                <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40 hover:border-brand-300">Previous</button>
                <span className="px-2 text-slate-500 tabular-nums">{page} / {pageCount}</span>
                <button onClick={() => setPage((p) => Math.min(pageCount, p + 1))} disabled={page === pageCount} className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 disabled:opacity-40 hover:border-brand-300">Next</button>
              </div>
            </div>
          )}
        </div>
      )}

      {liveOpen && (
        <ApplicationDrawer
          app={liveOpen}
          start={start}
          cohort={cohort || {}}
          fields={cohort?.intakeFormSchema as { key: string; label: string }[] | undefined}
          place={{ at: openAt + 1, total: people.length }}
          onStep={{ back: goTo(people[openAt - 1]), next: openAt < 0 ? undefined : goTo(people[openAt + 1]) }}
          onClose={() => setOpen(null)}
          onUpdate={updateApplication}
          onAccept={acceptApplication}
          onReject={rejectApplication}
          levels={(cohort?.levels || []) as { key: string; label: string }[]}
          levelLabel={levelLabel}
          onRemoved={() => { void refetch(); }}
          onUpdated={() => { void refetch(); }}
        />
      )}
    </div>
  );
}
