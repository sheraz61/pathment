'use strict';

/**
 * Admins were never told that somebody applied, or that an intake was full.
 *
 * Both used a type the Notification model refuses, and the sender logs a failure
 * rather than raising it, so nothing showed. The shared setup stubs the sender,
 * so these ask for the real one.
 */

jest.unmock('../../src/services/notificationOrchestrator');

const { randomUUID } = require('crypto');
const { models, sequelize } = require('../../src/db');
const { cleanDb, createAdmin } = require('../helpers/seed');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const { NOTIFICATION_MATRIX } = require('../../src/config/notificationMatrix');
const intake = require('../../src/services/cohortIntakeService');

let organization; let admin; let cohort;
const within = (fn) => () => runWithRequestContext({ organizationId: organization.id, workspaceJob: true }, fn);
const received = () => models.Notification.findAll({ where: { userId: admin.id }, order: [['createdAt', 'ASC']] });

beforeAll(async () => {
  await cleanDb();
  organization = await models.Organization.findOne({ where: { slug: process.env.TENANT_SLUG || 'devweekends' } });
  await within(async () => {
    admin = await createAdmin({ email: 'admin-intake@test.com' });
  })();
  cohort = { id: randomUUID(), name: 'Spring', maxApplications: 30, createdBy: admin.id, program: { name: 'Backend' } };
});
beforeEach(within(() => models.Notification.destroy({ where: { userId: admin.id } })));
afterAll(() => sequelize.close());

it('only uses types a notification can be saved with', () => {
  const [allowed] = models.Notification.rawAttributes.type.validate.isIn;
  const refused = Object.entries(NOTIFICATION_MATRIX).filter(([, rule]) => !allowed.includes(rule.type)).map(([key]) => key);
  expect(refused).toEqual([]);
});

it('tells admins that somebody applied', within(async () => {
  await intake.notifyApplicationReceived(cohort, { id: randomUUID(), firstName: 'Noor', lastName: 'Khan' });
  const rows = await received();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ title: 'New application', audience: 'admin', actionUrl: `/admin/cohorts/${cohort.id}` });
}));

it('tells admins once that an intake is full, and again when a higher cap is reached', within(async () => {
  await intake.notifyCapacityReached(cohort, 30);
  await intake.notifyCapacityReached(cohort, 31);
  expect(await received()).toHaveLength(1);

  await intake.notifyCapacityReached({ ...cohort, maxApplications: 50 }, 50);
  expect((await received()).map((row) => row.title)).toEqual([
    'Cohort reached its cap of 30 applications',
    'Cohort reached its cap of 50 applications',
  ]);
}));
