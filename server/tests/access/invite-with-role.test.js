'use strict';

/**
 * Inviting somebody straight into a role (Roles & Access → Invite).
 *
 * An expired invite still holds the unique slot for its email, so re-inviting
 * used to die on the index and show the admin "lower(email::text) already
 * exists". And a resend rebuilt the invite without the role it carried.
 */

const request = require('supertest');
const app = require('../../src/index');
const { sequelize, models } = require('../../src/db');
const { cleanDb, createAdmin, createMentor, createProgram, authHeader } = require('../helpers/seed');

const EMAIL = 'invitee@test.com';
const PAST = () => new Date(Date.now() - 3600 * 1000);
const FUTURE = () => new Date(Date.now() + 72 * 3600 * 1000);
let admin;
let program;
let grant;

// The slot comes from migration 082; a synced test schema does not have it.
beforeAll(() => sequelize.query(`
  CREATE UNIQUE INDEX IF NOT EXISTS registration_invites_active_email_role_uidx
  ON registration_invites (lower(email), role) WHERE used_at IS NULL AND revoked_at IS NULL`));

beforeEach(async () => {
  await cleanDb();
  await models.RegistrationInvite.destroy({ where: {}, force: true });
  await models.RoleAssignment.destroy({ where: {}, force: true });
  admin = await createAdmin({ email: 'access-admin@test.com' });
  program = await createProgram({ createdBy: admin.id });
  grant = { role: 'program_admin', scopeType: 'program', scopeId: program.id };
});

afterEach(() => jest.restoreAllMocks());

const makeInvite = (patch = {}) => models.RegistrationInvite.create({
  email: EMAIL, role: 'mentor', invitedBy: admin.id, tokenHash: `hash-${Math.random()}`,
  expiresAt: FUTURE(), metadata: { pendingGrants: [grant] }, ...patch,
});
const send = () => request(app).post('/api/access/invites')
  .set('Authorization', authHeader(admin)).send({ email: EMAIL, baseRole: 'mentor', ...grant });
const resend = (id, as) => request(app).post(`/api/admin/invites/${id}/resend`)
  .set('Authorization', authHeader(as)).send({});

test('an expired invite is retired and a new one goes out', async () => {
  const old = await makeInvite({ expiresAt: PAST() });
  const res = await send();
  expect(res.status).toBe(201);
  await old.reload();
  expect(old.revokedAt).toBeTruthy();
});

test('a live invite is still refused, in words', async () => {
  await makeInvite();
  const res = await send();
  expect(res.status).toBe(409);
  expect(res.body.message).toMatch(/already has an open invite/);
});

test('a slot the check could not see never shows SQL', async () => {
  await makeInvite();
  jest.spyOn(models.RegistrationInvite, 'findOne').mockResolvedValueOnce(null);
  const res = await send();
  expect(res.status).toBe(409);
  expect(res.body.message).toMatch(/could not be replaced/);
  expect(JSON.stringify(res.body)).not.toMatch(/lower\(/);
});

test('the error handler hides expression paths and keeps column names', () => {
  const { errorHandler } = require('../../src/middlewares/errorHandler');
  const run = (path) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    errorHandler({ name: 'SequelizeUniqueConstraintError', errors: [{ path }] }, { method: 'POST', originalUrl: '/x' }, res);
    return res.json.mock.calls[0][0];
  };
  expect(run('lower(email::text)').message).toBe('A matching record already exists');
  expect(run('email').message).toBe('email already exists');
});

test('resending an expired role invite keeps the role', async () => {
  const old = await makeInvite({ expiresAt: PAST() });
  const res = await resend(old.id, admin);
  expect(res.status).toBe(201);
  const fresh = await models.RegistrationInvite.findByPk(res.body.data.invite.id);
  expect(fresh.metadata.pendingGrants).toEqual([grant]);
});

test('someone who can only send invites cannot resend one that grants a role', async () => {
  const intake = await createMentor({ email: 'intake@test.com' });
  await models.RoleAssignment.create({ userId: intake.id, role: 'intake_manager', scopeType: 'org', grantedBy: admin.id });
  const invite = await makeInvite();
  const res = await resend(invite.id, intake);
  expect(res.status).toBe(403);
  expect(res.body.message).toMatch(/grants a role/);
  await invite.reload();
  expect(invite.revokedAt).toBeNull();
});

test('an existing account that accepts gets the role, with no clan needed', async () => {
  const person = await createMentor({ email: EMAIL });
  const old = await makeInvite({ expiresAt: PAST() });
  const { body } = await resend(old.id, admin);
  const token = new URL(body.data.invite.inviteUrl).searchParams.get('invite');
  const res = await request(app).post(`/api/auth/invites/${token}/accept`)
    .set('Authorization', authHeader(person)).send({});
  expect(res.status).toBe(200);
  expect(await models.RoleAssignment.count({ where: { userId: person.id, ...grant } })).toBe(1);
});

test('a mentor invite with neither clan nor role is still refused on resend', async () => {
  const old = await makeInvite({ expiresAt: PAST(), metadata: {} });
  const res = await resend(old.id, admin);
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/clan is required/);
});
