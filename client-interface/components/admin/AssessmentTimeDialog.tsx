'use client';

import { useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { Clock, Loader2, Mail } from 'lucide-react';
import { applicationApi } from '@/lib/services/intake-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { formatMomentIn, getViewerTimeZone, isTimeZone, splitInZone, todayInZone, zonedToInstant, zonePlace } from '@/lib/utils/datetime';

/** The intake's own times, which everyone has unless they were given another. */
export interface IntakeTimes {
  timezone?: string | null;
  assessmentOpensAt?: string | null;
  assessmentDeadline?: string | null;
  applyClosesAt?: string | null;
}
export interface TimedApplicant {
  id: string;
  name: string;
  assessmentOpensAt?: string | null;
  assessmentDeadline?: string | null;
}

export const intakeZone = (cohort?: IntakeTimes | null) => (isTimeZone(cohort?.timezone) ? cohort.timezone : 'UTC');
export const hasOwnTime = (a: Pick<TimedApplicant, 'assessmentOpensAt' | 'assessmentDeadline'>) => Boolean(a.assessmentOpensAt && a.assessmentDeadline);

/** "Monday 28 December, 2:00 PM. Last start 3:00 PM." The day is repeated only when it differs. */
export function describeTimes(opensAt: string | Date | null | undefined, startBy: string | Date | null | undefined, zone: string): string {
  const opens = formatMomentIn(opensAt, zone);
  const last = formatMomentIn(startBy, zone);
  if (!opens && !last) return 'Open any time';
  if (!opens) return `Until ${last}`;
  if (!last) return `From ${opens}`;
  const [day] = opens.split(', ');
  return `${opens}. Last start ${last.startsWith(`${day}, `) ? last.slice(day.length + 2) : last}`;
}

const FIELD = 'w-full rounded-lg border border-slate-300 bg-card px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-50 [color-scheme:light] dark:[color-scheme:dark]';

interface ChangeResult {
  changed: { id: string }[];
  skipped: { name?: string; email?: string; reason: string }[];
  emailed: { sent: { warning?: string }[]; skipped: { reason: string }[] } | null;
}

/**
 * A different assessment time for some applicants. Everybody else keeps the
 * intake's. Times are typed in the intake's timezone, like its own settings.
 */
export function AssessmentTimeDialog({ cohortId, cohort, applicants, onClose, onDone }: {
  cohortId: string;
  cohort: IntakeTimes;
  applicants: TimedApplicant[];
  onClose: () => void;
  onDone: () => void;
}) {
  const zone = intakeZone(cohort);
  const one = applicants.length === 1 ? applicants[0] : null;
  const anyOwn = applicants.some(hasOwnTime);
  // One person's current time; for several, the intake's, to be changed.
  const from = one && hasOwnTime(one) ? one : cohort;
  const first = splitInZone(from.assessmentOpensAt, zone);
  const last = splitInZone(from.assessmentDeadline, zone);
  const [opensDate, setOpensDate] = useState(first.date);
  const [opensTime, setOpensTime] = useState(first.time);
  const [endDate, setEndDate] = useState(last.date);
  const [endTime, setEndTime] = useState(last.time);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);

  const opensAt = opensDate && opensTime ? zonedToInstant(opensDate, opensTime, zone) : null;
  const startBy = endDate && endTime ? zonedToInstant(endDate, endTime, zone) : null;
  const problem = !opensAt || !startBy ? null
    : opensAt >= startBy ? 'It must open before the last time to start.'
      : startBy <= new Date() ? 'That time has already passed.' : null;
  const mine = getViewerTimeZone();
  const who = one ? one.name : `${applicants.length} applicants`;

  // The last start is nearly always the same day, so it follows until it is set apart.
  const changeOpensDate = (date: string) => {
    if (!endDate || endDate === opensDate) setEndDate(date);
    setOpensDate(date);
  };
  const close = () => { if (!busy) onClose(); };

  const save = async (clear: boolean) => {
    if (busy || (!clear && (problem || !opensAt || !startBy))) return;
    setBusy(clear ? 'clear' : 'save');
    try {
      const res: { data?: ChangeResult } = await applicationApi.setAssessmentTime(cohortId, applicants.map((a) => a.id), clear
        ? { clear: true }
        : { opensDate, opensTime, startByDate: endDate, startByTime: endTime });
      const { changed = [], skipped = [], emailed = null } = res?.data ?? {};
      const failed = emailed ? emailed.skipped.length + emailed.sent.filter((x) => x.warning).length : 0;
      const reached = emailed ? emailed.sent.length - (failed - emailed.skipped.length) : 0;
      if (changed.length) toast.success(`${clear ? 'Back on the intake’s time' : 'New time saved'} for ${changed.length === 1 && one ? one.name : `${changed.length} applicant${changed.length === 1 ? '' : 's'}`}${reached ? '. New link emailed' : ''}`);
      if (failed) toast.error(`${failed} email${failed === 1 ? '' : 's'} could not be sent. The new time is saved. Check the address, then use Resend assessment.`);
      if (skipped.length) toast.message(`${skipped.length} not changed: ${[...new Set(skipped.map((x) => x.reason))].slice(0, 3).join('; ')}`);
      onDone();
      onClose();
    } catch (err) {
      toast.error(extractApiErrorMessage(err, 'Could not change the time'));
      setBusy(null);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={close} />
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void save(false); }} role="dialog" aria-modal="true" aria-labelledby="own-time-title" noValidate
        className="relative z-10 max-h-full w-full max-w-md overflow-y-auto rounded-2xl bg-card p-6 shadow-xl">
        <h3 id="own-time-title" className="text-lg font-semibold text-slate-900">Assessment time for {who}</h3>
        <p className="mt-1 text-sm text-slate-500">Only {one ? 'they get' : 'these applicants get'} this time. Everyone else keeps the intake’s: {describeTimes(cohort.assessmentOpensAt, cohort.assessmentDeadline || cohort.applyClosesAt, zone)}.</p>

        <fieldset disabled={!!busy} className="mt-5 space-y-4">
          <div>
            <label htmlFor="own-opens-date" className="mb-1.5 block text-sm font-medium text-slate-900">Opens</label>
            <div className="grid grid-cols-[1fr_8rem] gap-2">
              <input id="own-opens-date" type="date" autoFocus required min={todayInZone(zone)} value={opensDate} onChange={(e) => changeOpensDate(e.target.value)} className={FIELD} />
              <input type="time" required aria-label="Opening time" value={opensTime} onChange={(e) => setOpensTime(e.target.value)} className={FIELD} />
            </div>
          </div>
          <div>
            <label htmlFor="own-end-date" className="mb-1.5 block text-sm font-medium text-slate-900">Last time to start</label>
            <div className="grid grid-cols-[1fr_8rem] gap-2">
              <input id="own-end-date" type="date" required min={opensDate || todayInZone(zone)} value={endDate} onChange={(e) => setEndDate(e.target.value)} className={FIELD} />
              <input type="time" required aria-label="Last time to start" value={endTime} onChange={(e) => setEndTime(e.target.value)} className={FIELD} />
            </div>
          </div>
          <p role={problem ? 'alert' : undefined} className={`text-xs ${problem ? 'text-rose-600' : 'text-slate-500'}`}>
            {problem || (
              <>
                Times are in {zonePlace(zone)} time.
                {opensAt && startBy && mine !== zone && <> For you ({zonePlace(mine)}): {describeTimes(opensAt, startBy, mine)}.</>}
              </>
            )}
          </p>
          <div className="flex items-start gap-2.5 rounded-lg bg-slate-50 px-3 py-2.5 text-sm text-slate-700 dark:bg-white/5">
            <Mail className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
            <p>{one ? 'They get an email' : 'Each gets an email'} with the new time and a new link. Their old links stop working.</p>
          </div>
        </fieldset>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          {anyOwn && (
            <button type="button" onClick={() => void save(true)} disabled={!!busy} className="mr-auto inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50">
              {busy === 'clear' && <Loader2 className="h-4 w-4 animate-spin" />}Use the intake’s time
            </button>
          )}
          <button type="button" onClick={close} disabled={!!busy} className="rounded-xl border border-slate-200 bg-card px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={!!busy || !!problem || !opensAt || !startBy} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}Save and send email
          </button>
        </div>
      </form>
    </div>, document.body);
}

/** The toolbar's way in, for whoever is selected in the list. */
export function SetAssessmentTimeButton({ cohortId, cohort, applicants, onDone }: { cohortId: string; cohort: IntakeTimes; applicants: TimedApplicant[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  if (!applicants.length) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:border-brand-300 hover:text-brand-700">
        <Clock className="h-3.5 w-3.5" /> Set time ({applicants.length})
      </button>
      {open && <AssessmentTimeDialog cohortId={cohortId} cohort={cohort} applicants={applicants} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

/** In one applicant's panel: when they can take it, whether that is theirs alone, and the way to change it. */
export function AssessmentTimeRow({ cohortId, cohort, applicant, canChange, onDone }: { cohortId: string; cohort: IntakeTimes; applicant: TimedApplicant; canChange: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const zone = intakeZone(cohort);
  const own = hasOwnTime(applicant);
  const from = own ? applicant : cohort;
  return (
    <div className="mt-3 flex items-start gap-2.5 border-t border-slate-100 pt-3">
      <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-slate-800">{describeTimes(from.assessmentOpensAt, own ? from.assessmentDeadline : cohort.assessmentDeadline || cohort.applyClosesAt, zone)}</p>
        <p className="text-xs text-slate-500">{zonePlace(zone)} time. {own ? <span className="font-medium text-amber-700 dark:text-amber-400">Their own time, not the intake’s</span> : 'Same as everyone in this intake'}</p>
      </div>
      {canChange && <button type="button" onClick={() => setOpen(true)} className="shrink-0 text-xs font-medium text-brand-700 hover:underline dark:text-brand-400">{own ? 'Change' : 'Give a different time'}</button>}
      {open && <AssessmentTimeDialog cohortId={cohortId} cohort={cohort} applicants={[applicant]} onClose={() => setOpen(false)} onDone={onDone} />}
    </div>
  );
}
