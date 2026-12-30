/**
 * The export window's choices: who goes in the file, and which data fits the
 * moment. The columns themselves come from the server (applicantExportService).
 */
export interface ExportPerson {
  id: string;
  step: string;
  stepLabel: string;
  submitted: boolean;
  scored: boolean;
  pass: 'pass' | 'fail' | null;
}
export type ExportScope = 'selected' | 'visible' | 'all';
export type ExportScore = 'all' | 'pass' | 'fail';
export interface ExportGroup { key: string; available: boolean; columns: { key: string }[] }

/** The people to export, in the order they are on the page. */
export function choosePeople(everyone: ExportPerson[], { scope, visibleIds, selectedIds, step = 'all', score = 'all' }: {
  scope: ExportScope; visibleIds: string[]; selectedIds: string[]; step?: string; score?: ExportScore;
}): ExportPerson[] {
  const byId = new Map(everyone.map((p) => [p.id, p]));
  const selected = new Set(selectedIds);
  const shown = new Set(visibleIds);
  // Someone ticked and then filtered out is still selected: they go last.
  const order = scope === 'all' ? everyone.map((p) => p.id)
    : scope === 'visible' ? visibleIds
      : [...visibleIds.filter((id) => selected.has(id)), ...selectedIds.filter((id) => !shown.has(id))];
  return order.map((id) => byId.get(id)).filter((p): p is ExportPerson => !!p
    && (step === 'all' || (step === 'has_submitted' ? p.submitted : p.step === step))
    && (score === 'all' || p.pass === score));
}

/** Ready choices. The camera and screen check is in none of them: it is ticked on purpose. */
export const EXPORT_PRESETS = [
  { key: 'before', label: 'Before the assessment', groups: ['profile', 'form'] },
  { key: 'submitted', label: 'Submitted, not reviewed', groups: ['profile', 'form', 'assessment', 'questions'] },
  { key: 'reviewed', label: 'After review', groups: ['profile', 'form', 'assessment', 'questions', 'review'] },
  { key: 'decision', label: 'Final decision', groups: ['profile', 'assessment', 'review'] },
] as const;
export type ExportPreset = (typeof EXPORT_PRESETS)[number]['key'];

/** Where these people are: nobody submitted, nobody scored, or marking has begun. */
export const presetFor = (people: ExportPerson[]): ExportPreset => (
  !people.some((p) => p.submitted) ? 'before' : people.some((p) => p.scored) ? 'reviewed' : 'submitted'
);

export function columnsOf(groups: ExportGroup[], preset: ExportPreset): string[] {
  const wanted: readonly string[] = EXPORT_PRESETS.find((p) => p.key === preset)?.groups ?? [];
  // Kept even where there is no data yet, so choosing other people brings them in.
  return groups.filter((g) => wanted.includes(g.key)).flatMap((g) => g.columns.map((c) => c.key));
}

/** The ready choice that is exactly what is ticked, if there is one. */
export function matchingPreset(groups: ExportGroup[], picked: Set<string>): ExportPreset | null {
  const known = new Set(groups.flatMap((g) => g.columns.map((c) => c.key)));
  const now = [...picked].filter((k) => known.has(k));
  const same = EXPORT_PRESETS.find((p) => { const want = columnsOf(groups, p.key); return want.length > 0 && want.length === now.length && want.every((k) => picked.has(k)); });
  return same?.key ?? null;
}
