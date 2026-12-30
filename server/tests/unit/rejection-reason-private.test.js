'use strict';

/**
 * Why somebody was rejected is the team's own note. It must not reach the
 * applicant, in the email or on their status page.
 */
const orchestrator = jest.requireActual('../../src/services/notificationOrchestrator');
const mockedOrchestrator = require('../../src/services/notificationOrchestrator');
const emailService = require('../../src/services/emailService');
const { models } = require('../../src/db');
const applicationService = require('../../src/services/applicationService');
const publicIntakeService = require('../../src/services/publicIntakeService');

const REASON = 'PRIVATE-NOTE looked away from the camera';
const application = (over = {}) => ({
  id: 'app-1', cohortId: 'c1', email: 'Someone@Example.test', firstName: 'Sam', status: 'under_review', responses: {},
  async update(patch) { Object.assign(this, patch); return this; },
  ...over,
});

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

const reject = async (app) => {
  jest.spyOn(models.Application, 'findByPk').mockResolvedValue(app);
  jest.spyOn(models.Cohort, 'findByPk').mockResolvedValue({ program: { name: 'Test program' } });
  mockedOrchestrator.sendApplicationRejectedEmail.mockImplementation((m) => orchestrator.sendApplicationRejectedEmail(m));
  await applicationService.rejectApplication(app.id, { reason: REASON }, 'reviewer');
};

test('the reason is saved for the team, and is not in the email', async () => {
  const app = application();
  await reject(app);
  expect(app).toMatchObject({ status: 'rejected', decisionReason: REASON });
  expect(emailService.enqueue).toHaveBeenCalledTimes(1);
  const mail = emailService.enqueue.mock.calls[0][0];
  expect(mail.text).toContain('unable to offer you a place');
  expect(JSON.stringify(mail)).not.toMatch(/PRIVATE-NOTE|Feedback from the review team/);
});

test('someone moved back to review and rejected again is emailed again', async () => {
  const app = application();
  await reject(app);
  app.status = 'under_review';
  await new Promise((r) => setTimeout(r, 5));
  await reject(app);
  const keys = emailService.enqueue.mock.calls.map(([m]) => m.idempotencyKey);
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe(keys[1]);
});

test('the status page is told they were not selected, never why', async () => {
  jest.spyOn(publicIntakeService, '_findByAccessToken').mockResolvedValue(application({
    status: 'rejected', decisionReason: REASON, linkOpenedAt: new Date(), cohort: null, assignedAssessmentId: null,
  }));
  const status = await publicIntakeService.getApplicationStatus('token');
  expect(status.application.status).toBe('rejected');
  expect(JSON.stringify(status)).not.toContain('PRIVATE-NOTE');
  expect(status.application).not.toHaveProperty('decisionReason');
});
