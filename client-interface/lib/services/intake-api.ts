import type { AnswerMarks, GivenAnswer, MarkedQuestion } from '@/lib/assessments/marking';
import { apiClient } from './api-client';

/** What approving a selection's levels does (or would do, on a dry run). */
export interface BulkLevelResult {
  toApprove: number;
  changing: number;
  alreadyConfirmed: number;
  byLevel: Record<string, number>;
  skipped: { id: string; reason: string }[];
  dry?: boolean;
  approved?: number;
  failed?: { id: string; reason: string }[];
}

/** One row of a cohort's assessment pool (level-aware, randomly assigned). */
export interface CohortAssessmentItem {
  id: string;
  assessmentId: string;
  level: string | null;
  position: number;
  assessment: { id: string; title: string; status: string } | null;
}

/** Cohorts - a program's intake batch/season. Admin-only. */
export const cohortApi = {
  /** What deleting this intake would take with it. Read-only. */
  deletionPreview: (id: string) =>
    apiClient.get(`/intake/cohorts/${id}/deletion-preview`).then((r: any) => r.data?.data ?? r.data),
  /** Delete it. `force` goes past the "this is not test data" refusal. */
  remove: (id: string, force = false) =>
    apiClient.delete(`/intake/cohorts/${id}`, { params: force ? { force: 'true' } : {} }),

  list: (params?: { programId?: string; status?: string }) =>
    apiClient.get('/intake/cohorts', { params }),
  get: (id: string) => apiClient.get(`/intake/cohorts/${id}`),
  create: (data: {
    programId: string;
    name: string;
    description?: string;
    status?: string;
  }) => apiClient.post('/intake/cohorts', data),
  update: (id: string, data: Record<string, unknown>) =>
    apiClient.patch(`/intake/cohorts/${id}`, data),
  /** Turn the public self-serve intake link on (mints a slug) - returns { cohort, applyUrl }. */
  enablePublicLink: (id: string) => apiClient.post(`/intake/cohorts/${id}/public-link`, {}),
  disablePublicLink: (id: string) => apiClient.delete(`/intake/cohorts/${id}/public-link`),
  /** Copy form + assessment config from another cohort. */
  cloneIntake: (id: string, sourceCohortId: string) =>
    apiClient.post(`/intake/cohorts/${id}/clone-intake`, { sourceCohortId }),
  /** Get-or-create this cohort's assessment (returns { assessment }). */
  ensureAssessment: (id: string) => apiClient.post(`/intake/cohorts/${id}/assessment`, {}),
  /** The cohort's assessment pool (multiple, optionally per-level). */
  getAssessments: (id: string) =>
    apiClient.get<{ data: { pool: CohortAssessmentItem[] } }>(`/intake/cohorts/${id}/assessments`),
  /** Replace the whole pool. items: [{ assessmentId, level? }] (level null = everyone). */
  setAssessments: (id: string, items: { assessmentId: string; level?: string | null }[]) =>
    apiClient.put<{ data: { pool: CohortAssessmentItem[] } }>(`/intake/cohorts/${id}/assessments`, { items }),
};

/** Applications - intake records inside a cohort. Admin-only. */
export interface ReviewSubmissionRow {
  id: string;
  assessmentId: string;
  status: string;
  answers: Record<string, GivenAnswer>;
  marks: AnswerMarks;
  aiDraft?: { overall?: number | null; summary?: string | null; perQuestion?: Record<string, { suggestedPoints?: number; note?: string | null }> } | null;
  autoScore?: number | string | null;
  totalScore?: number | string | null;
  maxScore?: number | string | null;
  startedAt?: string | null;
  submittedAt?: string | null;
  application: { id: string; firstName?: string | null; lastName?: string | null; email: string; status: string; level?: string | null };
}
export interface CohortReview {
  cohort: { id: string; name: string; passThreshold: number | null };
  assessments: { id: string; title: string; proctored?: boolean; questions: MarkedQuestion[] }[];
  submissions: ReviewSubmissionRow[];
  /** Attempts still going, which can't be marked yet. */
  running: number;
}
export interface MarkResult { id: string; marks: AnswerMarks; left: number; status: string; totalScore: number | string | null }

/** What removing an applicant from the intake would undo. */
export interface RemovalPreview {
  application: { id: string; status: string; email: string; name: string };
  alreadyRemoved: boolean;
  pools: { memberId: string; poolId: string; poolName: string; openTasks: number; placed: boolean }[];
  invite: { id: string } | null;
  programme: {
    userId: string;
    clans: { id: string; name: string }[];
    openTasks: number;
    enrollments: { id: string; status: string }[];
  } | null;
}

/** Who removed an applicant, when and why. */
export interface ApplicationRemoval {
  at: string;
  by: string | null;
  reason: string | null;
  undone: {
    pools?: { poolName: string; tasksCancelled: number }[];
    invite?: boolean;
    clans?: string[];
    tasksCancelled?: number;
    enrollmentsDropped?: number;
  } | null;
}

export type ExportFormat = 'xlsx' | 'csv';
export interface ApplicantExportChoice { ids: string[]; columns: string[]; format: ExportFormat }
/** What can be exported for these people, and the first rows of what was chosen. */
export interface ApplicantExportPreview {
  people: number;
  groups: { key: string; label: string; available: boolean; sensitive: boolean; columns: { key: string; label: string }[] }[];
  sheets: { name: string; total: number; columns: { key: string; header: string; type?: 'percent' }[]; rows: (string | number)[][] }[];
}

/** Save a downloaded file under a name. */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  a.remove(); URL.revokeObjectURL(url);
}
const fileSafe = (name: string, fallback: string) => (name || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || fallback;

export const applicationApi = {
  list: (cohortId: string, status?: string) =>
    apiClient.get(`/intake/cohorts/${cohortId}/applications`, { params: { status } }),
  /** Full detail incl. attached assessment + the applicant's submission. */
  get: (id: string) => apiClient.get(`/intake/applications/${id}`),
  /** Set/override the manual + total score for an assessment submission. */
  gradeSubmission: (submissionId: string, data: { manualScore?: number; totalScore?: number }) =>
    apiClient.post(`/intake/assessment-submissions/${submissionId}/grade`, data),
  /** Every submission in the intake with its answers and marks, and the papers they sat. */
  review: (cohortId: string) => apiClient.get<{ data: CohortReview }>(`/intake/cohorts/${cohortId}/review`).then((r) => r.data),
  /** Save one answer's points and/or private note. The last mark writes the final score. */
  markAnswer: (submissionId: string, questionId: string, data: { points?: number; note?: string }) =>
    apiClient.put<{ data: MarkResult }>(`/intake/assessment-submissions/${submissionId}/marks/${questionId}`, data).then((r) => r.data),
  /** Bulk import header→value rows parsed client-side from a CSV. `allowExceed`
   *  overrides the cohort's application cap (skips it). */
  import: (cohortId: string, rows: Record<string, string>[], allowExceed = false) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applications/import`, { rows, allowExceed }),
  create: (cohortId: string, data: Record<string, unknown>) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applications`, data),
  update: (id: string, data: { status?: string; assessmentScore?: number; reviewerNotes?: string; decisionReason?: string }) =>
    apiClient.patch(`/intake/applications/${id}`, data),
  accept: (id: string, clanId?: string) =>
    apiClient.post(`/intake/applications/${id}/accept`, { clanId }),
  reject: (id: string, reason?: string) =>
    apiClient.post(`/intake/applications/${id}/reject`, { reason }),
  /** Email each chosen applicant their level's assessment, with a fresh private link.
   *  `copyTo` gets one summary of the send, without the links. */
  sendAssessment: (cohortId: string, applicationIds: string[], copyTo: string[] = []) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applications/send-assessment`, { applicationIds, copyTo }, { timeout: 120000 }),
  /** Give these applicants their own assessment time (typed in the intake's timezone), or `clear` it.
   *  Emails each a new link; their earlier links stop working. */
  setAssessmentTime: (
    cohortId: string,
    applicationIds: string[],
    time: { clear: true } | { opensDate: string; opensTime: string; startByDate: string; startByTime: string },
  ) => apiClient.put(`/intake/cohorts/${cohortId}/applications/assessment-time`, { applicationIds, ...time }, { timeout: 120000 }),
  /** What removing this applicant would undo (no changes). */
  removalPreview: (id: string) => apiClient.get(`/intake/applications/${id}/removal`),
  /** Take them out of the intake at any stage; `reason` is kept with who did it. */
  remove: (id: string, reason: string) => apiClient.post(`/intake/applications/${id}/remove`, { reason }),
  /** Accept + invite a batch of selected applicants (emails go out — irreversible).
   *  Idempotent: already-accepted / registered / withdrawn are skipped with a reason. */
  bulkAccept: (cohortId: string, applicationIds: string[], clanId?: string) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applications/bulk-accept`, { applicationIds, clanId }, { timeout: 120000 }),
  bulkReject: (cohortId: string, applicationIds: string[], reason?: string) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applications/bulk-reject`, { applicationIds, reason }, { timeout: 120000 }),

  // ── AI scoring ──────────────────────────────────────────────────────────
  /** AI-score a batch of applicants' open-ended answers + a holistic score.
   *  The client pages through selected rows so a big cohort never times out. */
  /** What an AI run would grade on — questions, rubrics and who's in scope.
   *  Shown to the admin before anything runs. */
  aiGradePlan: (cohortId: string, applicationIds: string[]) =>
    apiClient.post(`/intake/cohorts/${cohortId}/ai-grade/plan`, { applicationIds }),
  aiGrade: (cohortId: string, applicationIds: string[], opts?: { applyScores?: boolean; recommendLevels?: boolean }) =>
    apiClient.post(`/intake/cohorts/${cohortId}/ai-grade`, {
      applicationIds,
      applyScores: opts?.applyScores !== false,
      recommendLevels: opts?.recommendLevels !== false,
    }, { timeout: 120000 }),
  /** Delete an attempt's camera and screen pictures; the log of what happened stays. */
  deleteAssessmentSnapshots: (submissionId: string) =>
    apiClient.delete<{ data: { deleted: number } }>(`/intake/assessment-submissions/${submissionId}/snapshots`).then((r) => r.data),
  /** AI-score one submission (from the review drawer). */
  aiGradeSubmission: (submissionId: string) =>
    apiClient.post(`/intake/assessment-submissions/${submissionId}/ai-grade`, {}, { timeout: 60000 }),
  /** Commit the AI's suggested per-question scores to the real score. */
  applyAi: (submissionId: string) =>
    apiClient.post(`/intake/assessment-submissions/${submissionId}/apply-ai`, {}),

  // ── Level recommendation ────────────────────────────────────────────────
  /** The cohort's level entry criteria (auto-seeded with defaults when unset). */
  getLevelRules: (cohortId: string) => apiClient.get(`/intake/cohorts/${cohortId}/level-rules`),
  setLevelRules: (cohortId: string, rules: unknown) => apiClient.put(`/intake/cohorts/${cohortId}/level-rules`, rules),
  /** Recommend levels for a batch, from evidence in their own answers. */
  recommendLevels: (cohortId: string, applicationIds: string[]) =>
    apiClient.post(`/intake/cohorts/${cohortId}/recommend-levels`, { applicationIds }, { timeout: 120000 }),
  /** The intake's automation: Pathment AI reviews and sets levels on its own; reads GitHub. */
  setReviewAutomation: (cohortId: string, body: { autoReview?: boolean; readGithub?: boolean }) =>
    apiClient.put(`/intake/cohorts/${cohortId}/review-automation`, body),
  /** The programme's selection pools, and which ones this intake feeds. */
  intakePools: (cohortId: string) =>
    apiClient.get<{ data: { pools: { id: string; name: string; status: string; attached: boolean }[] } }>(`/intake/cohorts/${cohortId}/pools`),
  /** Attach (its applicants go into the pool, everyone so far included) or detach. */
  setIntakePool: (cohortId: string, poolId: string, attached: boolean) =>
    apiClient.put(`/intake/cohorts/${cohortId}/pools/${poolId}`, { attached }),
  /** Set the applicant's level to the recommendation (explicit admin action). */
  applyLevel: (id: string) => apiClient.post(`/intake/applications/${id}/apply-level`, {}),
  /**
   * A human settles the level. Omit `level` to confirm the one they hold.
   * This is what placement and level-based work wait for.
   */
  /** Approve many applicants' levels at once; `dry` only reports the counts. */
  bulkConfirmLevels: (cohortId: string, applicationIds: string[], opts: { use: 'recommended' | 'self' | 'level'; level?: string; dry?: boolean }) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applications/bulk-confirm-level`, { applicationIds, ...opts }, { timeout: 120000 }) as Promise<{ data?: BulkLevelResult }>,
  confirmLevel: (id: string, level?: string) =>
    apiClient.post(`/intake/applications/${id}/confirm-level`, level === undefined ? {} : { level }),

  // ── CSV score round-trip ────────────────────────────────────────────────
  /** Download the applications sheet (auth'd) and trigger a browser save. */
  exportCsv: async (cohortId: string, cohortName: string, ids?: string[]) => {
    // POST so the (possibly long) id list of the filtered view fits — the sheet
    // then contains exactly the rows the admin is looking at.
    const data = await apiClient.post<Blob>(
      `/intake/cohorts/${cohortId}/applications/export`,
      ids && ids.length ? { ids } : {},
      { responseType: 'blob', timeout: 120000 },
    );
    const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: 'text/csv;charset=utf-8' });
    saveBlob(blob, `applications-${fileSafe(cohortName, 'cohort')}-${new Date().toISOString().slice(0, 10)}.csv`);
  },
  // ── Applicants export: chosen people and columns ─────────────────────────
  previewApplicantExport: (cohortId: string, choice: ApplicantExportChoice) =>
    apiClient.post(`/intake/cohorts/${cohortId}/applicant-export/preview`, choice, { timeout: 60000 }) as Promise<{ data: ApplicantExportPreview }>,
  downloadApplicantExport: async (cohortId: string, cohortName: string, choice: ApplicantExportChoice) => {
    const data = await apiClient.post<Blob>(`/intake/cohorts/${cohortId}/applicant-export`, choice, { responseType: 'blob', timeout: 120000 });
    saveBlob(data instanceof Blob ? data : new Blob([data as BlobPart]), `applicants-${fileSafe(cohortName, 'intake')}-${new Date().toISOString().slice(0, 10)}.${choice.format}`);
  },
  /** Preview an edited sheet (diff, no writes). */
  previewScoreImport: (cohortId: string, csv: string) =>
    apiClient.post(`/intake/cohorts/${cohortId}/scores/import/preview`, { csv }),
  /** Apply the edited sheet (writes the changed scores/status/notes). */
  applyScoreImport: (cohortId: string, csv: string) =>
    apiClient.post(`/intake/cohorts/${cohortId}/scores/import/apply`, { csv }),

  /** Propose a clan for each selected candidate (no writes). */
  previewClanAssignment: (cohortId: string, applicationIds: string[], settings: ClanAssignSettings) =>
    apiClient.post(`/intake/cohorts/${cohortId}/assign/preview`, { applicationIds, settings }),
  /** Accept + place the edited plan (issues clan-stamped invites). */
  commitClanAssignment: (cohortId: string, assignments: { applicationId: string; clanId: string | null }[]) =>
    apiClient.post(`/intake/cohorts/${cohortId}/assign/commit`, { assignments }),
  /** Propose clans for already-accepted mentees who registered without one. */
  previewUnassignedAssignment: (cohortId: string, settings: ClanAssignSettings) =>
    apiClient.post(`/intake/cohorts/${cohortId}/assign/unassigned/preview`, { settings }),
  /** Place those mentees straight into their clan (no invite). */
  /** `userId` is null for an accepted applicant who never registered — the
   *  server falls back to `applicationId` and re-issues a clan-stamped invite. */
  commitUnassignedAssignment: (cohortId: string, placements: { userId: string | null; applicationId: string; clanId: string | null }[]) =>
    apiClient.post(`/intake/cohorts/${cohortId}/assign/unassigned/commit`, { placements }),
};

export interface ClanAssignSettings {
  capacity?: number | null;
  matchLevel?: boolean;
  matchGender?: boolean;
  matchCountry?: boolean;
  excludeClanIds?: string[];
  balanceMode?: 'even' | 'fill';
  allowLevelOverflow?: boolean;
}
