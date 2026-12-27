const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { TIMED_GRACE_MS, attemptDeadline } = require('../utils/assessmentWindow');

/**
 * Marking an intake's submissions answer by answer.
 *
 * A mark is kept the moment it is given (`marks`), so a reviewer can stop and
 * come back. The final score is only written once every answer that needs a
 * person has a mark; until then the submission stays "to score" and any total
 * saved earlier stays as it was.
 */
const AUTO_MARKED = ['mcq', 'multi_select', 'true_false'];
const NOTE_MAX = 2000;

const answered = (a) => [a?.text, a?.link, a?.fileUrl, a?.videoUrl].some((v) => String(v || '').trim());
const has = (marks, id) => marks?.[id]?.points !== undefined && marks?.[id]?.points !== null;

/** Questions a person has to mark for this submission. A blank answer earns 0 by itself. */
const toMark = (questions, answers) => questions.filter((q) => !AUTO_MARKED.includes(q.type) && (q.points || 0) > 0 && answered(answers?.[q.id]));

class SubmissionReviewService {
  /** Everything the review screen shows for an intake: the papers, and who sat them. */
  async forCohort(cohortId) {
    const cohort = await models.Cohort.findByPk(cohortId, { attributes: ['id', 'name', 'passThreshold'] });
    if (!cohort) throw new NotFoundError('Cohort not found');

    const applications = await models.Application.findAll({
      where: { cohortId, status: { [Op.notIn]: ['removed', 'withdrawn'] } },
      attributes: ['id', 'firstName', 'lastName', 'email', 'status', 'level', 'assignedAssessmentId'],
    });
    const byId = new Map(applications.map((a) => [a.id, a]));
    const all = applications.length ? await models.AssessmentSubmission.findAll({
      where: { applicationId: [...byId.keys()] },
      // The proctoring log is long and read one person at a time.
      attributes: { exclude: ['proctorLog'] },
      order: [['submittedAt', 'ASC'], ['id', 'ASC']],
    }) : [];

    // A paper they no longer hold (their level moved) is not the one to mark.
    const rows = all.filter((r) => { const held = byId.get(r.applicationId).assignedAssessmentId; return !held || held === r.assessmentId; });
    const ids = [...new Set(rows.map((r) => r.assessmentId))];
    const assessments = ids.length ? await models.Assessment.findAll({
      where: { id: ids },
      include: [{ model: models.AssessmentQuestion, as: 'questions' }],
    }) : [];
    const papers = new Map(assessments.map((a) => [a.id, a]));

    const submissions = [];
    let running = 0;
    for (const row of rows) {
      const app = byId.get(row.applicationId);
      // eslint-disable-next-line no-await-in-loop
      const sub = await this._closeIfExpired(row, papers.get(row.assessmentId));
      if (sub.status === 'in_progress') { running += 1; continue; }
      submissions.push({
        id: sub.id, assessmentId: sub.assessmentId, status: sub.status,
        answers: sub.answers || {}, marks: sub.marks || {}, aiDraft: sub.aiDraft || null,
        autoScore: sub.autoScore, totalScore: sub.totalScore, maxScore: sub.maxScore,
        startedAt: sub.startedAt, submittedAt: sub.submittedAt,
        application: { id: app.id, firstName: app.firstName, lastName: app.lastName, email: app.email, status: app.status, level: app.level },
      });
    }
    return {
      cohort: { id: cohort.id, name: cohort.name, passThreshold: cohort.passThreshold != null ? Number(cohort.passThreshold) : null },
      assessments: assessments.map((a) => ({
        id: a.id, title: a.title, proctored: a.proctored,
        questions: [...(a.questions || [])].sort((x, y) => x.position - y.position),
      })),
      submissions,
      running,
    };
  }

  /**
   * An attempt whose clock ran out was only handed in when the applicant opened
   * their link again. Someone who never came back could not be marked.
   */
  async _closeIfExpired(submission, assessment) {
    if (submission.status !== 'in_progress' || !assessment) return submission;
    const deadline = attemptDeadline(assessment, submission);
    if (!deadline || Date.now() <= deadline.getTime() + TIMED_GRACE_MS) return submission;
    // Read again, whole: the log is appended to, and they may have just handed it in.
    const [full, application] = await Promise.all([
      models.AssessmentSubmission.findByPk(submission.id),
      models.Application.findByPk(submission.applicationId),
    ]);
    if (!full || !application) return submission;
    return require('./publicIntakeService')._finalizeIfExpired(full, assessment, application);
  }

  /** Give one answer its points and/or a private note. */
  async mark(submissionId, questionId, { points, note } = {}, reviewerId) {
    const found = await models.AssessmentSubmission.findByPk(submissionId, { attributes: ['id', 'assessmentId'] });
    if (!found) throw new NotFoundError('Submission not found');
    const questions = await models.AssessmentQuestion.findAll({ where: { assessmentId: found.assessmentId } });
    const question = questions.find((q) => q.id === questionId);
    if (!question) throw new NotFoundError('That question is not part of this assessment');
    if (AUTO_MARKED.includes(question.type)) throw new ValidationError('This question is marked automatically');

    const change = {};
    if (points !== undefined) {
      const max = Number(question.points) || 0;
      if (typeof points !== 'number' || !Number.isFinite(points) || points < 0 || points > max || !Number.isInteger(points * 2)) {
        throw new ValidationError(`Give a mark from 0 to ${max}`);
      }
      change.points = points;
    }
    if (note !== undefined) change.note = String(note ?? '').trim().slice(0, NOTE_MAX) || null;
    if (!Object.keys(change).length) throw new ValidationError('Nothing to save');

    return sequelize.transaction(async (transaction) => {
      // Locked, so two people marking different answers never lose each other's.
      const submission = await models.AssessmentSubmission.findByPk(submissionId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!submission) throw new NotFoundError('Submission not found');
      if (submission.status === 'in_progress') throw new ValidationError('They are still answering. Mark it once it is submitted.');

      const marks = {
        ...(submission.marks || {}),
        [questionId]: { ...(submission.marks?.[questionId] || {}), ...change, by: reviewerId || null, at: new Date().toISOString() },
      };
      const patch = { marks };
      const needed = toMark(questions, submission.answers);
      const left = needed.filter((q) => !has(marks, q.id)).length;
      // A note changes no score, so it must not replace a total set another way.
      if (left === 0 && change.points !== undefined) {
        const given = needed.reduce((sum, q) => sum + Number(marks[q.id].points), 0);
        Object.assign(patch, {
          manualScore: given, totalScore: Number(submission.autoScore || 0) + given,
          status: 'graded', gradedAt: new Date(), gradedBy: reviewerId || null,
        });
      }
      await submission.update(patch, { transaction });
      if (patch.totalScore !== undefined) {
        await models.Application.update({ assessmentScore: patch.totalScore }, { where: { id: submission.applicationId }, transaction });
      }
      return { id: submission.id, marks, left, status: submission.status, totalScore: submission.totalScore };
    });
  }
}

module.exports = new SubmissionReviewService();
module.exports.toMark = toMark;
