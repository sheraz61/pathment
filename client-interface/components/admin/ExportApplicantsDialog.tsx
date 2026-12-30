'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { applicationApi, type ApplicantExportPreview, type ExportFormat } from '@/lib/services/intake-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { EXPORT_PRESETS, choosePeople, columnsOf, matchingPreset, presetFor, type ExportPerson, type ExportScope, type ExportScore } from '@/lib/assessments/applicant-export';

const chip = (on: boolean) => `rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-brand-400 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 text-slate-600 hover:border-slate-300'}`;
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/**
 * Export applicants: who, which data, a look at the first rows, then the file.
 *
 * It opens on the people the page's filters show (or the ticked ones) and on
 * the data that fits where the intake is. What can be ticked comes from the
 * server, because it follows the intake's own form and assessment.
 */
export function ExportApplicantsDialog({
  cohortId, cohortName, everyone, visibleIds, selectedIds, onScoresSheet, onClose,
}: {
  cohortId: string;
  cohortName: string;
  everyone: ExportPerson[];
  /** The rows the page's filters show, in the page's order. */
  visibleIds: string[];
  selectedIds: string[];
  /** The CSV that carries edited scores back in. */
  onScoresSheet: (ids: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<ExportScope>(selectedIds.length ? 'selected' : 'visible');
  const [step, setStep] = useState('all');
  const [score, setScore] = useState<ExportScore>('all');
  const [format, setFormat] = useState<ExportFormat>('xlsx');
  const [columns, setColumns] = useState<string[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [sheet, setSheet] = useState(0);
  const [data, setData] = useState<ApplicantExportPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<'file' | 'scores' | null>(null);

  const base = useMemo(() => choosePeople(everyone, { scope, visibleIds, selectedIds }), [everyone, scope, visibleIds, selectedIds]);
  const ids = useMemo(() => choosePeople(everyone, { scope, visibleIds, selectedIds, step, score }).map((p) => p.id), [everyone, scope, visibleIds, selectedIds, step, score]);
  const steps = useMemo(() => {
    const count = new Map<string, { label: string; n: number }>();
    for (const p of base) count.set(p.step, { label: p.stepLabel, n: (count.get(p.step)?.n ?? 0) + 1 });
    const submitted = base.filter((p) => p.submitted).length;
    return [
      { value: 'all', label: 'All steps' },
      ...(submitted ? [{ value: 'has_submitted', label: `Everyone who submitted (${submitted})` }] : []),
      ...[...count].map(([value, s]) => ({ value, label: `${s.label} (${s.n})` })),
    ];
  }, [base]);
  const graded = everyone.some((p) => p.pass);

  const idsKey = ids.join(',');
  const columnsKey = columns?.join('\n');
  useEffect(() => {
    if (!ids.length) { setLoading(false); setError(''); return; }
    let live = true;
    setLoading(true);
    // A short wait, so ticking several boxes asks once.
    const timer = setTimeout(() => {
      applicationApi.previewApplicantExport(cohortId, { ids, columns: columns ?? [], format })
        .then((res) => {
          if (!live) return;
          const next = res.data;
          setError('');
          if (!columns) { setData(next); setColumns(columnsOf(next.groups, presetFor(choosePeople(everyone, { scope, visibleIds, selectedIds, step, score })))); return; }
          setData(next);
          setSheet((s) => (s < next.sheets.length ? s : 0));
          setLoading(false);
        })
        .catch((e) => { if (live) { setError(extractApiErrorMessage(e, 'Could not load the preview')); setLoading(false); } });
    }, columns ? 250 : 0);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cohortId, idsKey, columnsKey, format]);

  const picked = new Set(columns ?? []);
  const groups = data?.groups ?? [];
  const usable = groups.filter((g) => g.available).flatMap((g) => g.columns.map((c) => c.key)).filter((k) => picked.has(k));
  const preset = matchingPreset(groups, picked);
  const toggle = (keys: string[], on: boolean) => setColumns((now) => { const next = new Set(now ?? []); for (const k of keys) { if (on) next.add(k); else next.delete(k); } return [...next]; });
  const table = data?.sheets[sheet];
  const problem = !ids.length ? 'Nobody matches. Change who to include.' : data && columns && !usable.length ? 'Choose at least one column.' : '';

  const save = async (kind: 'file' | 'scores') => {
    setSaving(kind);
    try {
      if (kind === 'scores') await onScoresSheet(ids);
      else { await applicationApi.downloadApplicantExport(cohortId, cohortName, { ids, columns: usable, format }); toast.success(`Exported ${people(ids.length)}`); onClose(); }
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Export failed. Try again')); }
    finally { setSaving(null); }
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !saving) onClose(); }}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <div className="border-b border-slate-200 px-5 py-4 pr-12">
          <DialogTitle className="text-base font-semibold text-slate-900">Export applicants</DialogTitle>
          <DialogDescription className="text-sm text-slate-500">{cohortName}</DialogDescription>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
          <section aria-labelledby="export-who">
            <h3 id="export-who" className="mb-2 text-sm font-semibold text-slate-900">Who</h3>
            <div className="flex flex-wrap items-center gap-2">
              {([
                ['selected', `Selected (${selectedIds.length})`, selectedIds.length > 0],
                ['visible', `Shown on the page (${visibleIds.length})`, true],
                ['all', `Everyone (${everyone.length})`, everyone.length !== visibleIds.length],
              ] as [ExportScope, string, boolean][]).filter(([, , show]) => show).map(([key, name]) => (
                <button key={key} type="button" aria-pressed={scope === key} onClick={() => { setScope(key); setStep('all'); setScore('all'); }} className={chip(scope === key)}>{name}</button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {steps.length > 2 && <SelectMenu value={step} onChange={setStep} options={steps} ariaLabel="Step" className="w-60" />}
              {graded && (
                <SelectMenu value={score} onChange={(v) => setScore(v as ExportScore)} ariaLabel="Score" className="w-40"
                  options={[{ value: 'all', label: 'Any score' }, { value: 'pass', label: 'Passed' }, { value: 'fail', label: 'Failed' }]} />
              )}
              <span className="text-sm font-medium text-slate-900" aria-live="polite">{people(ids.length)}</span>
            </div>
          </section>

          <section aria-labelledby="export-what">
            <h3 id="export-what" className="mb-2 text-sm font-semibold text-slate-900">What</h3>
            <div className="mb-2 flex flex-wrap gap-2">
              {EXPORT_PRESETS.map((p) => (
                <button key={p.key} type="button" disabled={!data} aria-pressed={preset === p.key} onClick={() => setColumns(columnsOf(groups, p.key))} className={chip(preset === p.key)}>{p.label}</button>
              ))}
            </div>
            <ul className="divide-y divide-slate-100 border-y border-slate-100">
              {groups.map((g) => {
                const keys = g.columns.map((c) => c.key);
                const on = g.available ? keys.filter((k) => picked.has(k)).length : 0;
                return (
                  <li key={g.key} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <Checkbox id={`export-${g.key}`} disabled={!g.available} checked={on === 0 ? false : on === keys.length ? true : 'indeterminate'} onCheckedChange={(v) => toggle(keys, v === true)} />
                      <label htmlFor={`export-${g.key}`} className={`flex-1 text-sm ${g.available ? 'cursor-pointer text-slate-800' : 'text-slate-400'}`}>{g.label}</label>
                      {g.sensitive && g.available && <span className="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">Sensitive</span>}
                      {g.available ? (
                        <button type="button" aria-expanded={open === g.key} onClick={() => setOpen(open === g.key ? null : g.key)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-600 hover:bg-slate-100">
                          {on} of {keys.length} columns <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open === g.key ? 'rotate-180' : ''}`} aria-hidden="true" />
                        </button>
                      ) : <span className="px-2 text-xs text-slate-500">No data yet</span>}
                    </div>
                    {open === g.key && g.available && (
                      <div className="mt-2 grid gap-x-4 gap-y-1.5 pl-7 sm:grid-cols-2">
                        {g.columns.map((c) => (
                          <label key={c.key} className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
                            <Checkbox className="mt-0.5" checked={picked.has(c.key)} onCheckedChange={(v) => toggle([c.key], v === true)} />
                            <span className="line-clamp-2" title={c.label}>{c.label}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-labelledby="export-look">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h3 id="export-look" className="text-sm font-semibold text-slate-900">Preview</h3>
              {loading && <Loader2 className="h-4 w-4 animate-spin text-brand-600" aria-label="Loading the preview" />}
              {!problem && (data?.sheets.length ?? 0) > 1 && (
                <div className="ml-auto flex gap-2">
                  {data?.sheets.map((s, i) => <button key={s.name} type="button" aria-pressed={sheet === i} onClick={() => setSheet(i)} className={chip(sheet === i)}>{s.name}</button>)}
                </div>
              )}
            </div>
            {problem || error ? <p role="alert" className="rounded-lg bg-slate-50 px-3 py-4 text-sm text-slate-600">{problem || error}</p> : table ? (
              <>
                <div className="overflow-x-auto rounded-lg border border-slate-200" tabIndex={0} role="region" aria-label={`First rows of ${table.name}`}>
                  <table className={`min-w-full text-left text-xs ${loading ? 'text-slate-400' : 'text-slate-700'}`}>
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>{table.columns.map((c) => <th key={c.key} scope="col" className="max-w-56 truncate px-3 py-2 font-medium" title={c.header}>{c.header}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {table.rows.map((r, i) => (
                        <tr key={i}>{r.map((v, j) => <td key={j} className="max-w-56 truncate px-3 py-2" title={String(v)}>{table.columns[j].type === 'percent' && typeof v === 'number' ? `${Math.round(v * 100)}%` : v}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1.5 text-xs text-slate-500">First {table.rows.length} of {table.total} rows, {table.columns.length} columns. Long text is cut here, not in the file.</p>
              </>
            ) : <div className="h-40 animate-pulse rounded-lg bg-slate-100" />}
          </section>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-slate-200 px-5 py-4">
          <fieldset className="flex gap-4 text-sm text-slate-700">
            <legend className="sr-only">File type</legend>
            {(['xlsx', 'csv'] as const).map((f) => (
              <label key={f} className="flex cursor-pointer items-center gap-1.5">
                <input type="radio" name="export-format" checked={format === f} onChange={() => setFormat(f)} className="accent-brand-600" /> {f === 'xlsx' ? 'Excel' : 'CSV'}
              </label>
            ))}
          </fieldset>
          <button type="button" onClick={() => save('scores')} disabled={!!saving || !ids.length} title="A CSV you can edit and bring back with Import scores" className="text-sm text-slate-600 underline underline-offset-2 hover:text-brand-700 disabled:opacity-50">
            {saving === 'scores' ? 'Downloading…' : 'Scores sheet for import'}
          </button>
          <button type="button" onClick={() => save('file')} disabled={!!saving || !!problem || !columns} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {saving === 'file' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Export {people(ids.length)}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
