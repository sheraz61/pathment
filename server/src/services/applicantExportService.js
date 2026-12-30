const { models } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { toCsv } = require('../utils/csv');
const { toXlsx } = require('../utils/xlsx');
const assessmentService = require('./assessmentService');
const { toMark } = require('./submissionReviewService');

/**
 * The applicants export: an admin picks the people (the page's filters) and the
 * columns, sees the first rows, and downloads Excel or CSV.
 *
 * What can be exported follows the intake: its own form, the papers its people
 * sat, and how far the marking is. A value that does not exist yet says why
 * ("Not submitted", "Not reviewed yet") so an empty cell never reads as a zero.
 *
 * The CSV that carries edited scores back in is separate (intakeExportService).
 */
const NOT_SUBMITTED = 'Not submitted';
const NOT_REVIEWED = 'Not reviewed yet';
const NOT_SPLIT = 'Only a total was given';
const NO_ANSWER = 'No answer';
const PREVIEW_ROWS = 5;
/** Form fields that describe the person, so they sit with name and email. */
const PERSONAL = ['gender', 'city', 'country'];
/** Response keys already exported as profile columns. */
const IDENTITY = ['email', 'firstname', 'lastname', 'phone', 'role'];
const CHOICE = ['mcq', 'multi_select', 'true_false'];
const STATUS = {
  pending: 'Pending', assessment_sent: 'Assessment sent', under_review: 'Under review', accepted: 'Accepted',
  rejected: 'Rejected', waitlisted: 'Waitlisted', withdrawn: 'Withdrawn', removed: 'Removed',
};

const num = (v) => (v == null || v === '' ? null : Number(v));
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const short = (s, max = 60) => { const t = oneLine(s); return t.length > max ? `${t.slice(0, max - 1).trim()}…` : t; };
const label = (key) => { const t = oneLine(String(key).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')); return t.charAt(0).toUpperCase() + t.slice(1); };
const handedIn = (sub) => Boolean(sub) && sub.status !== 'in_progress';

/** A form answer as text, whatever shape the form saved it in. */
function plain(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(plain).filter(Boolean).join('; ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** "2026-12-29 14:30" in the intake's own time zone: readable, and sorts. */
function moment(value, zone) {
  if (!value) return '';
  return new Date(value).toLocaleString('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' });
}

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** What they answered, or said, as text. */
function answerText(q, a = {}) {
  if (CHOICE.includes(q.type)) {
    const byId = new Map((q.options || []).map((o) => [o.id, o.label]));
    return (a.optionIds || []).map((id) => byId.get(id) || label(id)).join('; ');
  }
  if (a.videoUrl) return String(a.transcript || '').trim() || 'Recording with no words heard';
  const given = String(a.text || a.transcript || a.link || a.fileName || a.fileUrl || '').trim();
  // Asked to speak, wrote instead: the reader should know it was not heard.
  return given && ['video', 'audio'].includes(q.type) ? `Typed: ${given}` : given;
}

/**
 * What each question earned and why: the reviewer's mark and note first, then
 * the AI's where its points are the ones in the final score.
 */
function questionResults(questions, sub) {
  const answers = sub.answers || {};
  const ai = sub.aiDraft?.perQuestion || {};
  const waiting = new Set(toMark(questions, answers).map((q) => q.id));
  const out = new Map();
  for (const q of questions) {
    const a = answers[q.id];
    const mark = sub.marks?.[q.id];
    const note = oneLine(mark?.note);
    if (CHOICE.includes(q.type)) {
      const points = assessmentService.gradeAuto([q], answers).autoScore;
      out.set(q.id, { score: points, reason: note || (!(a?.optionIds || []).length ? NO_ANSWER : points || !q.points ? 'Right' : 'Wrong') });
    } else if (mark?.points != null) out.set(q.id, { score: Number(mark.points), reason: note });
    else if (!waiting.has(q.id)) out.set(q.id, { score: q.points ? 0 : '', reason: note || (answerText(q, a) ? '' : NO_ANSWER) });
    else out.set(q.id, { score: null, reason: note });
  }
  const open = questions.filter((q) => out.get(q.id).score === null);
  if (!open.length) return out;
  // AI points count only once somebody applied them, which shows in the total.
  const known = questions.reduce((s, q) => s + (Number(out.get(q.id).score) || 0), 0);
  const suggested = open.reduce((s, q) => s + (Number(ai[q.id]?.suggestedPoints) || 0), 0);
  const graded = sub.status === 'graded';
  const applied = graded && open.every((q) => ai[q.id]?.suggestedPoints != null) && Math.abs(known + suggested - Number(sub.totalScore)) < 0.01;
  for (const q of open) {
    const row = out.get(q.id);
    if (applied) { row.score = Number(ai[q.id].suggestedPoints); row.reason = row.reason || (ai[q.id].note ? `AI: ${oneLine(ai[q.id].note)}` : 'Scored by AI'); }
    else row.score = graded ? NOT_SPLIT : NOT_REVIEWED;
  }
  return out;
}

/** How often they left the page and for how long, one leave counted once. */
function timesAway(log = []) {
  const seen = new Set();
  const away = [];
  for (const e of [...log].sort((a, b) => new Date(a.at) - new Date(b.at))) {
    if (!['left_assessment', 'returned_to_assessment'].includes(e.type) || seen.has(`${e.type}|${e.at}`)) continue;
    seen.add(`${e.type}|${e.at}`);
    if (e.type === 'left_assessment') away.push(0);
    // A reopened page can report the same return twice: the longer one is right.
    else if (away.length) away[away.length - 1] = Math.max(away[away.length - 1], Number(e.meta?.awayMs) || 0);
  }
  return { times: away.length, ms: away.reduce((s, v) => s + v, 0) };
}

const CAMERA = [['virtual_camera', 'Virtual camera'], ['camera_unavailable', 'No camera'], ['camera_off', 'Turned off'], ['camera_covered', 'Covered or blank'], ['camera_frozen', 'Frozen picture']];
function cameraState(log = []) {
  const types = new Set(log.map((e) => e.type));
  const problems = CAMERA.filter(([t]) => types.has(t)).map(([, name]) => name);
  if (problems.length) return problems.join(', ');
  return log.some((e) => e.type === 'snapshot' && e.meta?.source !== 'screen') ? 'On' : 'No pictures';
}

class ApplicantExportService {
  /** The people, in the order asked for, and what is known about them without reading every answer. */
  async _people(cohortId, ids) {
    const cohort = await models.Cohort.findByPk(cohortId);
    if (!cohort) throw new NotFoundError('Cohort not found');
    const where = { cohortId };
    if (ids) where.id = ids;
    const applications = await models.Application.findAll({ where, order: [['createdAt', 'DESC']] });
    if (!applications.length) throw new ValidationError('Nobody matches. Choose at least one applicant');
    if (ids) {
      const place = new Map(ids.map((id, i) => [id, i]));
      applications.sort((a, b) => place.get(a.id) - place.get(b.id));
    }
    const subs = await models.AssessmentSubmission.findAll({
      where: { applicationId: applications.map((a) => a.id) },
      attributes: ['id', 'applicationId', 'assessmentId', 'status', 'submittedAt'],
    });
    const heldBy = new Map(applications.map((a) => [a.id, a.assignedAssessmentId]));
    const subOf = new Map();
    for (const s of subs) {
      const held = heldBy.get(s.applicationId);
      const prev = subOf.get(s.applicationId);
      // The paper they hold now; a paper from an earlier level only when it is all there is.
      const better = !prev || (s.assessmentId === held) > (prev.assessmentId === held)
        || ((s.assessmentId === held) === (prev.assessmentId === held) && new Date(s.submittedAt || 0) > new Date(prev.submittedAt || 0));
      if (better) subOf.set(s.applicationId, s);
    }
    const paperIds = [...new Set([...subOf.values()].filter(handedIn).map((s) => s.assessmentId))];
    const papers = paperIds.length ? await models.Assessment.findAll({
      where: { id: paperIds }, include: [{ model: models.AssessmentQuestion, as: 'questions' }], order: [['createdAt', 'ASC']],
    }) : [];
    return {
      cohort, applications, subOf,
      papers: papers.map((p) => ({ id: p.id, title: p.title, proctored: Boolean(p.proctored), questions: [...(p.questions || [])].sort((x, y) => x.position - y.position) })),
    };
  }

  /** Every column this intake can give, in groups. `value(app, sub, extra)` fills a cell. */
  _groups({ cohort, applications, subOf, papers }) {
    const zone = cohort.timezone || 'UTC';
    const submitted = applications.some((a) => handedIn(subOf.get(a.id)));
    const levels = new Map((cohort.levels || []).map((l) => [l.key, l.label]));
    const levelName = (key) => levels.get(key) || key || '';

    // The form's own questions in its order, then anything else that was answered (imports).
    const fields = [];
    const taken = new Set(IDENTITY);
    const add = (key, name, personal) => {
      if (taken.has(String(key).toLowerCase())) return;
      taken.add(String(key).toLowerCase());
      fields.push({ key: `form:${key}`, label: oneLine(name) || label(key), personal, value: (app) => plain((app.responses || {})[key]) });
    };
    for (const f of cohort.intakeFormSchema || []) if (f?.key) add(f.key, f.label, PERSONAL.includes(f.profileKey || f.key));
    for (const app of applications) for (const k of Object.keys(app.responses || {})) add(k, label(k), PERSONAL.includes(k));

    const final = (app, sub) => {
      const score = num(app.assessmentScore) ?? (sub?.status === 'graded' ? num(sub.totalScore) : null);
      if (score != null) return score;
      return handedIn(sub) ? NOT_REVIEWED : NOT_SUBMITTED;
    };
    const share = (app, sub) => { const s = final(app, sub); return typeof s !== 'number' ? s : num(sub?.maxScore) ? s / num(sub.maxScore) : ''; };
    const once = (fn) => (app, sub, extra) => (handedIn(sub) ? fn(app, sub, extra) : NOT_SUBMITTED);
    const pass = num(cohort.passThreshold);

    const several = papers.length > 1;
    const questions = papers.flatMap((p) => p.questions.map((q, i) => ({
      key: `question:${q.id}`, question: q, paper: p, number: i + 1,
      label: `${several ? `${short(p.title, 30)} ` : ''}Q${i + 1} ${short(q.config?.section || q.prompt, 40)} (/${q.points || 0})`,
      value: (app, sub, extra) => (!handedIn(sub) ? NOT_SUBMITTED : sub.assessmentId !== p.id ? '' : extra.results.get(q.id).score),
    })));

    return [
      { key: 'profile', label: 'Profile', available: true, columns: [
        { key: 'name', label: 'Name', value: (a) => `${a.firstName || ''} ${a.lastName || ''}`.trim() || a.email },
        { key: 'email', label: 'Email', value: (a) => a.email },
        { key: 'phone', label: 'Phone', value: (a) => a.phone || '' },
        ...fields.filter((f) => f.personal),
        ...(levels.size ? [{ key: 'level', label: 'Level', value: (a) => levelName(a.level || a.selfSelectedLevel) }] : []),
        ...(applications.some((a) => a.programPreference) ? [{ key: 'program', label: 'Program they asked for', value: (a) => a.programPreference || '' }] : []),
        { key: 'applied', label: 'Added on', value: (a) => moment(a.createdAt, zone) },
      ] },
      { key: 'form', label: 'Form answers', available: fields.some((f) => !f.personal), columns: fields.filter((f) => !f.personal) },
      { key: 'assessment', label: 'Assessment score', available: submitted || applications.some((a) => a.assessmentScore != null), columns: [
        { key: 'submitted', label: 'Submitted on', value: once((a, s) => moment(s.submittedAt, zone)) },
        { key: 'took', label: 'Time taken', value: once((a, s) => (s.startedAt && s.submittedAt ? duration(new Date(s.submittedAt) - new Date(s.startedAt)) : '')) },
        { key: 'auto', label: 'Automatic score', value: once((a, s) => num(s.autoScore) ?? 0) },
        { key: 'final', label: 'Final score', value: final },
        { key: 'max', label: 'Out of', value: (a, s) => num(s?.maxScore) ?? '' },
        { key: 'percent', label: 'Percentage', type: 'percent', value: share },
        ...(pass != null ? [{ key: 'result', label: 'Result', value: (a, s) => { const p = share(a, s); return typeof p === 'number' ? (p * 100 >= pass ? 'Passed' : 'Failed') : p; } }] : []),
      ] },
      { key: 'questions', label: 'Each question: answer, score and reason', available: submitted, columns: questions },
      { key: 'review', label: 'Reviewer notes and decision', available: true, columns: [
        { key: 'status', label: 'Status', value: (a) => STATUS[a.status] || a.status },
        { key: 'notes', label: 'Reviewer notes', value: (a) => a.reviewerNotes || '' },
        { key: 'reason', label: 'Decision reason', value: (a) => a.decisionReason || '' },
        { key: 'ai', label: 'AI summary', value: (a, s) => (handedIn(s) ? s.aiDraft?.summary || '' : '') },
      ] },
      { key: 'check', label: 'Camera and screen check', sensitive: true, available: papers.some((p) => p.proctored), columns: [
        { key: 'left', label: 'Times they left the page', value: once((a, s) => timesAway(s.proctorLog).times) },
        { key: 'away', label: 'Total time away', value: once((a, s) => { const { ms } = timesAway(s.proctorLog); return ms ? duration(ms) : ''; }) },
        { key: 'camera', label: 'Camera', value: once((a, s) => cameraState(s.proctorLog)) },
      ] },
    ];
  }

  /** The sheets for these people and columns; `limit` stops after a few rows, for the preview. */
  async _sheets(data, groups, chosen, format, limit = null) {
    const want = new Set(chosen);
    const columns = groups.filter((g) => g.available).flatMap((g) => g.columns.map((c) => ({ ...c, group: g.key }))).filter((c) => want.has(c.key));
    if (!columns.length) throw new ValidationError('Choose at least one column');
    const questions = columns.filter((c) => c.question);
    const people = limit ? data.applications.slice(0, limit) : data.applications;
    // Answers have their own sheet in Excel, only for those who gave some.
    const split = format === 'xlsx' && questions.length > 0;
    const sitting = data.applications.filter((a) => handedIn(data.subOf.get(a.id)));
    const sitters = split ? (limit ? sitting.slice(0, limit) : sitting) : [];

    const read = [...new Set([...people, ...sitters])];
    const lightIds = read.map((a) => data.subOf.get(a.id)?.id).filter(Boolean);
    const full = lightIds.length ? await models.AssessmentSubmission.findAll({
      where: { id: lightIds },
      // The proctoring log is long: read it only when it is asked for.
      attributes: columns.some((c) => c.group === 'check') ? undefined : { exclude: ['proctorLog'] },
    }) : [];
    const subBy = new Map(full.map((s) => [s.applicationId, s]));
    const papers = new Map(data.papers.map((p) => [p.id, p]));
    const resultsOf = new Map(read.map((a) => {
      const s = subBy.get(a.id);
      return [a.id, questions.length && handedIn(s) ? questionResults(papers.get(s.assessmentId)?.questions || [], s) : new Map()];
    }));

    const main = {
      name: 'Applicants',
      total: data.applications.length,
      columns: columns.map((c) => ({ key: c.key, header: c.label, type: c.type })),
      rows: people.map((a) => Object.fromEntries(columns.map((c) => [c.key, c.value(a, subBy.get(a.id), { results: resultsOf.get(a.id) })]))),
    };
    if (!questions.length) return [main];

    if (!split) {
      for (const c of questions) {
        const at = main.columns.findIndex((x) => x.key === c.key);
        main.columns.splice(at, 0, { key: `${c.key}:answer`, header: `${c.label} answer` });
        main.columns.splice(at + 2, 0, { key: `${c.key}:reason`, header: `${c.label} reason` });
        main.rows.forEach((row, i) => {
          const s = subBy.get(people[i].id);
          if (!handedIn(s) || s.assessmentId !== c.paper.id) return;
          row[`${c.key}:answer`] = answerText(c.question, s.answers?.[c.question.id]) || NO_ANSWER;
          row[`${c.key}:reason`] = resultsOf.get(people[i].id).get(c.question.id).reason;
        });
      }
      return [main];
    }

    const rows = [];
    for (const a of sitters) {
      const s = subBy.get(a.id);
      for (const c of questions) {
        if (c.paper.id !== s.assessmentId) continue;
        const given = s.answers?.[c.question.id] || {};
        const { score, reason } = resultsOf.get(a.id).get(c.question.id);
        rows.push({
          name: `${a.firstName || ''} ${a.lastName || ''}`.trim() || a.email, email: a.email, paper: c.paper.title,
          number: c.number, question: c.question.prompt, answer: answerText(c.question, given) || NO_ANSWER,
          link: given.videoUrl || given.fileUrl || given.link || '', score, max: Number(c.question.points) || 0, reason,
        });
      }
    }
    const perPaper = new Map();
    for (const c of questions) perPaper.set(c.paper.id, (perPaper.get(c.paper.id) || 0) + 1);
    const answers = {
      name: 'Answers',
      total: sitting.reduce((n, a) => n + (perPaper.get(data.subOf.get(a.id).assessmentId) || 0), 0),
      columns: [
        { key: 'name', header: 'Name' }, { key: 'email', header: 'Email' },
        ...(data.papers.length > 1 ? [{ key: 'paper', header: 'Assessment' }] : []),
        { key: 'number', header: 'No.' }, { key: 'question', header: 'Question', wrap: true }, { key: 'answer', header: 'Their answer', wrap: true },
        ...(rows.some((r) => r.link) ? [{ key: 'link', header: 'Recording or file' }] : []),
        { key: 'score', header: 'Score' }, { key: 'max', header: 'Out of' }, { key: 'reason', header: 'Reason', wrap: true },
      ],
      rows: limit ? rows.slice(0, limit) : rows,
    };
    return [main, answers];
  }

  /**
   * What can be exported for these people, and the first rows of the choice.
   * Without `columns` only the choice is returned.
   */
  async preview(cohortId, { ids, columns, format = 'xlsx' } = {}) {
    const data = await this._people(cohortId, ids);
    const groups = this._groups(data);
    const usable = new Set(groups.filter((g) => g.available).flatMap((g) => g.columns.map((c) => c.key)));
    const picked = (columns || []).filter((k) => usable.has(k));
    const sheets = picked.length ? await this._sheets(data, groups, picked, format, PREVIEW_ROWS) : [];
    return {
      people: data.applications.length,
      groups: groups.map((g) => ({ key: g.key, label: g.label, available: g.available, sensitive: Boolean(g.sensitive), columns: g.columns.map((c) => ({ key: c.key, label: c.label })) })),
      sheets: sheets.map((s) => ({
        name: s.name, total: s.total,
        columns: s.columns.map(({ key, header, type }) => ({ key, header, type })),
        // A look, not the file: long answers are cut.
        rows: s.rows.map((r) => s.columns.map((c) => (typeof r[c.key] === 'string' ? short(r[c.key], 120) : r[c.key] ?? ''))),
      })),
    };
  }

  /** The file itself. */
  async file(cohortId, { ids, columns, format = 'xlsx' } = {}) {
    const data = await this._people(cohortId, ids);
    const sheets = await this._sheets(data, this._groups(data), columns || [], format);
    const name = String(data.cohort.name || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'intake';
    const filename = `applicants-${name}-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (format === 'xlsx') return { filename, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: toXlsx(sheets) };
    const [{ columns: cols, rows }] = sheets;
    const safe = rows.map((r) => Object.fromEntries(cols.map((c) => [c.key, csvCell(r[c.key], c.type)])));
    return { filename, type: 'text/csv; charset=utf-8', body: toCsv(cols, safe) };
  }
}

/** A spreadsheet runs CSV text that starts like a formula. A phone number is left alone. */
function csvCell(v, type) {
  if (typeof v === 'number') return type === 'percent' ? `${Math.round(v * 100)}%` : v;
  const s = v == null ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) && !/^\+?[\d\s().-]+$/.test(s) ? `'${s}` : s;
}

module.exports = new ApplicantExportService();
Object.assign(module.exports, { questionResults, timesAway, csvCell });
