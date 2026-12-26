'use strict';

/** One applicant can have their own assessment time; nobody else's changes. */
const { models, sequelize } = require('../../src/db');
const publicIntake = require('../../src/services/publicIntakeService');
const assessmentService = require('../../src/services/assessmentService');
const pipeline = require('../../src/services/assessmentPipelineService');
const { hashToken } = require('../../src/utils/jwt');
const { assessmentWindow } = require('../../src/utils/assessmentWindow');

const MIN = 60 * 1000;
const fromNow = (ms) => new Date(Date.now() + ms);
const paper = { id: 'paper', title: 'Qantara', timeLimitMins: 60, enforceTimeLimit: true, proctored: true, status: 'published', questions: [{ id: 'q1', type: 'text', prompt: 'SECRET', options: [], config: {} }] };
const past = { assessmentOpensAt: fromNow(-120 * MIN), assessmentDeadline: fromNow(-60 * MIN) };
const now = { assessmentOpensAt: fromNow(-5 * MIN), assessmentDeadline: fromNow(55 * MIN) };
const later = { assessmentOpensAt: fromNow(600 * MIN), assessmentDeadline: fromNow(660 * MIN) };

afterEach(() => { jest.restoreAllMocks(); });

describe('taking it', () => {
  const open = (intake, own = {}) => {
    jest.spyOn(publicIntake, '_findByAccessToken').mockResolvedValue({
      id: 'a1', status: 'assessment_sent', linkOpenedAt: new Date(), assessmentInvitedAt: fromNow(-600 * MIN), responses: {}, ...own,
      update: jest.fn().mockResolvedValue(), cohort: { id: 'c1', assessmentMode: 'on_invite', timezone: 'Asia/Gaza', levels: [], intakeFormSchema: [], ...intake },
    });
    jest.spyOn(assessmentService, 'ensureAssignedAssessment').mockResolvedValue('paper');
    jest.spyOn(assessmentService, 'getAssessment').mockResolvedValue(paper);
    jest.spyOn(models.AssessmentSubmission, 'findOne').mockResolvedValue(null);
    jest.spyOn(models.AssessmentSubmission, 'create').mockImplementation(async (v) => ({ id: 's1', proctorLog: [], ...v }));
    jest.spyOn(require('../../src/proctoring/media'), 'appendProctorEvents').mockResolvedValue();
    return publicIntake.startAssessment('t', { capabilities: ['screen', 'video', 'audio'] });
  };

  it('lets them start in their own time after everyone else’s has passed', async () => {
    await expect(open(past)).rejects.toMatchObject({ code: 'ASSESSMENT_CLOSED' });
    await expect(open(past, now)).resolves.toMatchObject({ status: 'in_progress' });
  });

  it('does not let them in with everyone else, and shows them their own time', async () => {
    await expect(open(now, later)).rejects.toMatchObject({ code: 'ASSESSMENT_NOT_OPEN' });
    const page = await publicIntake.getApplicationStatus('t');
    expect(page).toMatchObject({ ...later, assessmentNotOpen: true, canEditAssessment: false });
    expect(JSON.stringify(page)).not.toContain('SECRET');
  });

  it('closes at their own last start', async () => {
    await expect(open(later, past)).rejects.toMatchObject({ code: 'ASSESSMENT_CLOSED' });
  });

  it('needs both times: half a time is the intake’s', () => {
    expect(assessmentWindow(now, { assessmentOpensAt: later.assessmentOpensAt })).toMatchObject({ opensAt: now.assessmentOpensAt, notOpen: false });
  });
});

describe('setting it', () => {
  const soon = new Date(Date.now() + 10 * 24 * 60 * MIN).toISOString().slice(0, 10);
  const day = { opensDate: soon, opensTime: '14:00', startByDate: soon, startByTime: '15:00' };
  const given = (apps, attempt = null) => {
    const rows = apps.map((a) => ({ status: 'assessment_sent', email: `${a.id}@x.org`, organizationId: 'org', update: jest.fn(async function u(p) { Object.assign(this, p); }), ...a }));
    jest.spyOn(models.Cohort, 'findByPk').mockResolvedValue({ id: 'c1', name: 'Intake', timezone: 'Asia/Karachi' });
    const find = jest.spyOn(models.Application, 'findAll').mockResolvedValue(rows);
    jest.spyOn(models.AssessmentSubmission, 'findOne').mockResolvedValue(attempt);
    jest.spyOn(sequelize, 'transaction').mockImplementation((run) => run('tx'));
    const audit = jest.spyOn(models.AuditLog, 'create').mockResolvedValue({});
    const send = jest.spyOn(pipeline, 'sendInvites').mockResolvedValue({ sent: [{ id: 'a' }], skipped: [] });
    return { rows, find, send, audit };
  };

  it('reads the time in the intake’s timezone, only in that intake, and records who did it', async () => {
    const { rows, find, audit } = given([{ id: 'a' }]);
    const out = await pipeline.setTimes('c1', ['a', 'a', 'elsewhere'], day, { id: 'admin' });
    expect(rows[0].assessmentOpensAt.toISOString()).toBe(`${soon}T09:00:00.000Z`);
    expect(rows[0].assessmentDeadline.toISOString()).toBe(`${soon}T10:00:00.000Z`);
    expect(find.mock.calls[0][0].where).toEqual({ id: ['a', 'elsewhere'], cohortId: 'c1' });
    expect(out.skipped).toEqual([{ id: 'elsewhere', reason: 'Not in this intake' }]);
    expect(audit.mock.calls[0][0]).toMatchObject({ userId: 'admin', entityId: 'a', action: 'intake.assessment_time_changed', oldValues: { assessmentOpensAt: null } });
  });

  it('always emails those it changed a replacement link, and nobody else', async () => {
    const { rows, send } = given([{ id: 'a' }, { id: 'b', status: 'withdrawn' }]);
    await pipeline.setTimes('c1', ['a', 'b'], day, { id: 'admin' });
    expect(send).toHaveBeenCalledWith('c1', ['a'], { id: 'admin' }, { replaceLinks: true });
    expect(rows[1].update).not.toHaveBeenCalled();
  });

  it('the replacement is then the only link that works; a plain resend keeps the others', async () => {
    const app = { accessTokenHashes: ['old1', 'old2'], accessTokenHash: 'old1', update: jest.fn(async function u(p) { Object.assign(this, p); }) };
    const token = await publicIntake.issueAccessToken(app, { replaceOthers: true });
    expect(app.accessTokenHashes).toEqual([hashToken(token)]);
    expect(app.accessTokenHash).toBe(hashToken(token));
    await publicIntake.issueAccessToken(app);
    expect(app.accessTokenHashes).toHaveLength(2);
  });

  it('really asks for that when the invitation goes out', async () => {
    given([]);
    pipeline.sendInvites.mockRestore();
    const app = { id: 'a', status: 'assessment_sent', email: 'a@x.org', update: jest.fn().mockResolvedValue() };
    jest.spyOn(models.Application, 'findOne').mockResolvedValue(app);
    jest.spyOn(assessmentService, 'ensureAssignedAssessment').mockResolvedValue('paper');
    jest.spyOn(models.Assessment, 'findByPk').mockResolvedValue(paper);
    jest.spyOn(pipeline, '_email').mockResolvedValue({});
    const issue = jest.spyOn(publicIntake, 'issueAccessToken').mockResolvedValue('new');
    await pipeline.sendInvites('c1', ['a'], null, { replaceLinks: true });
    expect(issue).toHaveBeenLastCalledWith(app, { replaceOthers: true });
    await pipeline.sendInvites('c1', ['a'], null);
    expect(issue).toHaveBeenLastCalledWith(app, { replaceOthers: false });
  });

  it.each([['submitted', 'Already submitted'], ['in_progress', 'Already started']])('leaves someone whose attempt is %s, link and all', async (status, reason) => {
    const { rows, send } = given([{ id: 'a' }], { status });
    expect((await pipeline.setTimes('c1', ['a'], day)).skipped[0].reason).toBe(reason);
    expect(rows[0].update).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('puts them back on the intake’s time', async () => {
    const { rows, send } = given([{ id: 'a', ...later }]);
    await pipeline.setTimes('c1', ['a'], { clear: true });
    expect(rows[0]).toMatchObject({ assessmentOpensAt: null, assessmentDeadline: null });
    expect(send).toHaveBeenCalled();
  });

  it.each([
    [{ opensTime: '' }, /when it opens/], [{ startByDate: 'soon' }, /last time to start/],
    [{ startByTime: '14:00' }, /must open before/], [{ opensDate: '2020-01-01', startByDate: '2020-01-01' }, /already passed/],
    [{ startByDate: '2099-01-01' }, /within the next/],
  ])('refuses %j', async (wrong, message) => {
    const { rows } = given([{ id: 'a' }]);
    await expect(pipeline.setTimes('c1', ['a'], { ...day, ...wrong })).rejects.toThrow(message);
    expect(rows[0].update).not.toHaveBeenCalled();
  });
});

describe('only an admin can', () => {
  const express = require('express');
  const request = require('supertest');
  const { errorHandler } = require('../../src/middlewares/errorHandler');
  const url = '/intake/cohorts/c1/applications/assessment-time';
  const app = () => {
    const server = express();
    server.use(express.json());
    server.use('/intake', require('../../src/routes/intake'));
    server.use(errorHandler);
    return server;
  };

  it('turns away anyone not signed in, including with an applicant’s link', async () => {
    const set = jest.spyOn(pipeline, 'setTimes').mockResolvedValue({ changed: [] });
    expect((await request(app()).put(url).send({ applicationIds: ['a'] })).status).toBe(401);
    expect((await request(app()).put(url).set('Authorization', 'Bearer an-applicants-link').send({ applicationIds: ['a'] })).status).toBe(401);
    expect(set).not.toHaveBeenCalled();
  });

  it('asks for the same permission as the rest of the intake', () => {
    const { stack } = require('../../src/routes/intake');
    const guards = (path, method) => stack.find((l) => l.route?.path === path && l.route.methods[method]).route.stack.map((l) => l.handle);
    const own = guards('/cohorts/:id/applications/assessment-time', 'put');
    expect(own).toHaveLength(3);
    expect(own.slice(0, 2)).toEqual(guards('/cohorts/:id', 'patch').slice(0, 2));
  });

  it('ignores a time an applicant slips into their own details', async () => {
    const row = { id: 'a1', status: 'assessment_sent', level: null, update: jest.fn().mockResolvedValue(), cohort: { levels: [], intakeFormSchema: [] } };
    jest.spyOn(publicIntake, '_findByAccessToken').mockResolvedValue(row);
    await publicIntake.updateApplicationInfo('t', { firstName: 'A', lastName: 'B', ...later, responses: { ...later } });
    for (const [patch] of row.update.mock.calls) {
      expect(patch).not.toHaveProperty('assessmentOpensAt');
      expect(patch).not.toHaveProperty('assessmentDeadline');
    }
  });

  it('no public route mentions assessment times', () => {
    const paths = require('../../src/routes/public').stack.map((l) => l.route?.path).filter(Boolean);
    expect(paths.filter((p) => /time|schedule|deadline/i.test(p))).toEqual([]);
  });
});

it('the email gives their time, not the intake’s, and says it is personal', () => {
  const own = { firstName: 'Sam', assessmentOpensAt: new Date('2099-12-28T12:00:00Z'), assessmentDeadline: new Date('2099-12-28T13:00:00Z') };
  const cohort = { name: 'Intake', timezone: 'Asia/Gaza', assessmentOpensAt: new Date('2099-12-27T12:00:00Z'), assessmentDeadline: new Date('2099-12-27T13:00:00Z') };
  const mail = pipeline._compose(own, cohort, paper, 'https://x/y');
  expect(mail.subject).toMatch(/assessment time/);
  expect(mail.text).toMatch(/set for you personally/);
  expect(mail.text).toMatch(/earlier emails no longer work/);
  expect(mail.text).toMatch(/28 December 2099 at 2:00 PM/);
  expect(mail.text).toMatch(/28 December 2099 at 3:00 PM/);
  expect(mail.text).not.toMatch(/27 December/);
  expect(pipeline._compose({}, cohort, paper, 'l').text).not.toMatch(/personally|28 December/);
});

it('migration 178 adds two nullable columns, twice without harm, and takes them away', async () => {
  jest.resetModules();
  const query = jest.fn().mockResolvedValue();
  jest.doMock('../../scripts/migrations/_db', () => ({ query }));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  const migration = require('../../scripts/migrations/178_application_assessment_time');
  await migration.up({ dryRun: true });
  expect(query).not.toHaveBeenCalled();
  await migration.up(); await migration.up(); await migration.down();
  const [first, second, last] = query.mock.calls.map(([sql]) => sql);
  expect(first).toBe(second);
  expect(first.match(/ADD COLUMN IF NOT EXISTS \w+ TIMESTAMPTZ/g)).toHaveLength(2);
  expect(last.match(/DROP COLUMN IF EXISTS/g)).toHaveLength(2);
});
