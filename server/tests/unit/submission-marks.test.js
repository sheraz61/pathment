const { models, sequelize } = require('../../src/db');
const review = require('../../src/services/submissionReviewService');
const assessmentService = require('../../src/services/assessmentService');
const publicIntake = require('../../src/services/publicIntakeService');

/** Marking answer by answer: what is saved, and when it becomes the final score. */
afterEach(() => jest.restoreAllMocks());

const questions = [
  { id: 'pick', type: 'mcq', points: 5, position: 0 },
  { id: 'why', type: 'short_text', points: 8, position: 1 },
  { id: 'code', type: 'code', points: 10, position: 2 },
  { id: 'say', type: 'audio', points: 7, position: 3 },
];
const given = (over = {}) => {
  const row = {
    id: 's1', assessmentId: 'p1', applicationId: 'a1', status: 'submitted', autoScore: '5.00', totalScore: null, marks: null,
    answers: { pick: { optionIds: ['x'] }, why: { text: 'because' }, code: { text: 'x = 1' }, say: { videoUrl: '' } },
    update: jest.fn(async function u(p) { Object.assign(this, p); }), ...over,
  };
  const find = jest.spyOn(models.AssessmentSubmission, 'findByPk').mockResolvedValue(row);
  jest.spyOn(models.AssessmentQuestion, 'findAll').mockResolvedValue(questions);
  jest.spyOn(sequelize, 'transaction').mockImplementation((run) => run({ LOCK: { UPDATE: 'UPDATE' } }));
  const app = jest.spyOn(models.Application, 'update').mockResolvedValue([1]);
  return { row, app, find };
};

it('keeps a mark without calling the paper scored while answers are left', async () => {
  const { row, app, find } = given();
  const out = await review.mark('s1', 'why', { points: 6 }, 'rev');
  expect(out).toMatchObject({ left: 1, status: 'submitted', totalScore: null });
  expect(row.marks.why).toMatchObject({ points: 6, by: 'rev' });
  expect(app).not.toHaveBeenCalled();
  // Locked, so two reviewers on one paper don't lose each other's marks.
  expect(find.mock.calls[1][1]).toMatchObject({ lock: 'UPDATE' });
});

it('writes the final score with the last mark; a blank answer needs none', async () => {
  const { row, app } = given({ marks: { why: { points: 6 } } });
  const out = await review.mark('s1', 'code', { points: 7.5 }, 'rev');
  expect(out).toMatchObject({ left: 0, status: 'graded', totalScore: 18.5 });
  expect(row).toMatchObject({ manualScore: 13.5, gradedBy: 'rev' });
  expect(app).toHaveBeenCalledWith({ assessmentScore: 18.5 }, expect.objectContaining({ where: { id: 'a1' } }));
});

it('a total saved before stays until every answer has a mark, and 0 is a mark', async () => {
  const { row } = given({ status: 'graded', totalScore: '20.00' });
  await review.mark('s1', 'why', { points: 0 });
  expect(row.totalScore).toBe('20.00');
  await review.mark('s1', 'code', { points: 0 });
  expect(row.totalScore).toBe(5);
});

it('a note keeps the points and never touches the score', async () => {
  const { row, app } = given({ status: 'graded', totalScore: '20.00', marks: { why: { points: 6 }, code: { points: 7 } } });
  await review.mark('s1', 'why', { note: ' ask about this ' });
  expect(row.marks.why).toMatchObject({ points: 6, note: 'ask about this' });
  expect(row.totalScore).toBe('20.00');
  expect(app).not.toHaveBeenCalled();
});

it.each([
  ['why', { points: 9 }, /0 to 8/], ['why', { points: -1 }, /0 to 8/], ['why', { points: '6' }, /0 to 8/], ['why', { points: 1.3 }, /0 to 8/],
  ['why', { points: null }, /0 to 8/], ['why', {}, /Nothing to save/], ['pick', { points: 1 }, /automatically/], ['other', { points: 1 }, /not part of/],
])('refuses %s %j', async (id, data, message) => {
  const { row } = given();
  await expect(review.mark('s1', id, data)).rejects.toThrow(message);
  expect(row.update).not.toHaveBeenCalled();
});

it('refuses while they are still answering', async () => {
  const { row } = given({ status: 'in_progress' });
  await expect(review.mark('s1', 'why', { points: 1 })).rejects.toThrow(/still answering/);
  expect(row.update).not.toHaveBeenCalled();
});

it('applying AI scores keeps a mark a person gave', async () => {
  const { row } = given({ marks: { why: { points: 2 }, code: { note: 'odd' } }, aiDraft: { perQuestion: { why: { suggestedPoints: 8 }, code: { suggestedPoints: 9 } } } });
  await assessmentService.applyAiScores('s1', 'rev');
  expect(row.manualScore).toBe(11);
  expect(row.totalScore).toBe(16);
});

it('applying AI scores refuses while an answer has no mark, instead of counting it as 0', async () => {
  const { row } = given({ aiDraft: { perQuestion: { why: { suggestedPoints: 8 } } } });
  await expect(assessmentService.applyAiScores('s1', 'rev')).rejects.toThrow(/1 answer could not be marked/);
  expect(row.update).not.toHaveBeenCalled();
});

describe('AI marking', () => {
  // The suite's stand-in for the AI has neither of these.
  const groq = require('../../src/services/groqService');
  beforeEach(() => { groq.generateText = async () => ''; groq.transcribeAudio = async () => null; });
  const run = async (reply, over = {}) => {
    const { row } = given({ assessment: { questions }, ...over });
    const ask = jest.spyOn(groq, 'generateText').mockResolvedValue(JSON.stringify(reply));
    await assessmentService.aiGradeSubmission('s1', 'rev');
    return { draft: row.aiDraft, ask };
  };

  it('reads points as points: 8 of 8 is full marks, not 8 percent', async () => {
    const { draft, ask } = await run({ questions: [{ id: 'why', points: 8, note: 'All there' }, { id: 'code', points: 7.5 }], overall: 80 });
    expect(draft.perQuestion.why).toMatchObject({ suggestedPoints: 8, score: 100 });
    expect(draft.perQuestion.code).toMatchObject({ suggestedPoints: 7.5, score: 75 });
    expect(ask.mock.calls[0][0].system).not.toMatch(/"score"/);
  });

  it('leaves out anything that cannot be points', async () => {
    const { draft } = await run({ questions: [{ id: 'why', points: 75 }, { id: 'code', score: 8 }, { id: 'nope', points: 1 }] });
    expect(draft.perQuestion).toEqual({});
  });

  it('transcribes a recording that came without a transcript, once', async () => {
    const answers = { say: { videoUrl: 'https://res.cloudinary.com/x/video/upload/v1/a.webm' } };
    const listen = jest.spyOn(groq, 'transcribeAudio').mockResolvedValue('I would ask first');
    const first = await run({ questions: [{ id: 'say', points: 5 }] }, { answers });
    expect(listen.mock.calls[0][0].audioUrl).toMatch(/\.mp3$/);
    expect(first.ask.mock.calls[0][0].prompt).toContain('I would ask first');
    expect(first.draft.transcripts).toEqual({ say: 'I would ask first' });
    await run({ questions: [{ id: 'say', points: 5 }] }, { answers, aiDraft: first.draft });
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it('a recording that cannot be transcribed is left for a person, and the rest is still marked', async () => {
    jest.spyOn(groq, 'transcribeAudio').mockRejectedValue(new Error('no'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { draft } = await run({ questions: [{ id: 'why', points: 4 }] }, { answers: { why: { text: 'x' }, say: { videoUrl: 'u' } } });
    expect(Object.keys(draft.perQuestion)).toEqual(['why']);
  });
});

describe('the review list', () => {
  const setup = (subs, apps) => {
    jest.spyOn(models.Cohort, 'findByPk').mockResolvedValue({ id: 'c1', name: 'Intake', passThreshold: null });
    jest.spyOn(models.Application, 'findAll').mockResolvedValue(apps);
    jest.spyOn(models.AssessmentSubmission, 'findAll').mockResolvedValue(subs);
    jest.spyOn(models.Assessment, 'findAll').mockResolvedValue([{ id: 'p1', title: 'Paper', enforceTimeLimit: true, timeLimitMins: 60, questions: [...questions].reverse() }]);
  };
  const app = (id, over = {}) => ({ id, firstName: id, email: `${id}@x.org`, status: 'under_review', assignedAssessmentId: 'p1', ...over });

  it('has the handed-in papers in order, not the running ones or a paper they no longer hold', async () => {
    setup([
      { id: 's1', assessmentId: 'p1', applicationId: 'a1', status: 'submitted', answers: {} },
      { id: 's2', assessmentId: 'p1', applicationId: 'a2', status: 'in_progress', startedAt: new Date() },
      { id: 's3', assessmentId: 'p1', applicationId: 'a3', status: 'submitted' },
    ], [app('a1'), app('a2'), app('a3', { assignedAssessmentId: 'p2' })]);
    const out = await review.forCohort('c1');
    expect(out.submissions.map((s) => s.id)).toEqual(['s1']);
    expect(out.running).toBe(1);
    expect(out.assessments[0].questions[0].id).toBe('pick');
  });

  it('closes an attempt whose clock ran out, so it can be marked', async () => {
    const old = { id: 's1', assessmentId: 'p1', applicationId: 'a1', status: 'in_progress', startedAt: new Date(Date.now() - 3 * 3600e3), answers: {} };
    setup([old], [app('a1')]);
    jest.spyOn(models.AssessmentSubmission, 'findByPk').mockResolvedValue(old);
    jest.spyOn(models.Application, 'findByPk').mockResolvedValue(app('a1'));
    const close = jest.spyOn(publicIntake, '_submitAsItStands').mockResolvedValue({ ...old, status: 'submitted' });
    const out = await review.forCohort('c1');
    expect(close).toHaveBeenCalledTimes(1);
    expect(out.submissions).toHaveLength(1);
    expect(out.running).toBe(0);
  });
});

it('asks for the same permission as the rest of the intake', () => {
  const { stack } = require('../../src/routes/intake');
  const guards = (path, method) => stack.find((l) => l.route?.path === path && l.route.methods[method]).route.stack.map((l) => l.handle);
  const usual = guards('/cohorts/:id', 'patch').slice(0, 2);
  expect(guards('/cohorts/:id/review', 'get').slice(0, 2)).toEqual(usual);
  expect(guards('/assessment-submissions/:submissionId/marks/:questionId', 'put').slice(0, 2)).toEqual(usual);
});
