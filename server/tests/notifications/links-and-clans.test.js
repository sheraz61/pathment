'use strict';

/**
 * A notification has to say where it leads and which clan it is about.
 *
 * The app opened whichever clan it was left on, because nothing it was sent
 * named one, and a community reply always pointed at the mentee portal, which
 * refuses a mentor.
 */

const mockDispatch = jest.fn(async () => ({ delivered: 1 }));
const mockPushOnly = jest.fn(async () => ({ sent: 1 }));
jest.mock('../../src/services/notificationOrchestrator', () => ({ dispatch: mockDispatch, pushOnly: mockPushOnly }));

const { models, sequelize } = require('../../src/db');
const { cleanDb, createAdmin, createMentor, createMentee, createProgram } = require('../helpers/seed');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const clans = require('../../src/services/clanService');
const community = require('../../src/services/communityService');
const messaging = require('../../src/services/messagingService');
const { byPortal } = require('../../src/services/recipientPortals');

let organization; let admin; let lead; let sara; let clan;
const within = (fn) => () => runWithRequestContext({ organizationId: organization.id, workspaceJob: true }, fn);
const sent = () => mockDispatch.mock.calls.map(([call]) => call);

beforeAll(async () => {
  await cleanDb();
  organization = await models.Organization.findOne({ where: { slug: process.env.TENANT_SLUG || 'devweekends' } });
  await within(async () => {
    admin = await createAdmin({ email: 'admin-links@test.com' });
    lead = await createMentor({ email: 'lead-links@test.com' });
    sara = await createMentee({ email: 'sara-links@test.com' });
    const program = await createProgram({ createdBy: admin.id, name: 'Links' });
    clan = await clans.createClan({ programId: program.id, name: 'Falcons', leadMentorId: lead.id }, admin.id);
    await clans.addMember(clan.id, { userId: sara.id, role: 'mentee' });
  })();
});
beforeEach(() => { mockDispatch.mockClear(); mockPushOnly.mockClear(); });
afterAll(() => sequelize.close());

const portalOf = (groups, id) => groups.find((g) => g.userIds.includes(id))?.portal;

describe('which portal a person reads something in', () => {
  it('goes by their place in the clan, then by their account', within(async () => {
    const groups = await byPortal([admin.id, lead.id, sara.id, null, sara.id], clan.id);
    expect(portalOf(groups, admin.id)).toBe('admin');
    expect(portalOf(groups, lead.id)).toBe('mentor');
    expect(portalOf(groups, sara.id)).toBe('mentee');
    expect(groups.flatMap((g) => g.userIds)).toHaveLength(3);
  }));

  it('treats a mentor as a mentee in the clan they are learning in', within(async () => {
    const learner = await createMentor({ email: 'learner-links@test.com' });
    await models.ClanMembership.create({ clanId: clan.id, userId: learner.id, role: 'mentee', status: 'active' });
    expect(portalOf(await byPortal([learner.id], clan.id), learner.id)).toBe('mentee');
    expect(portalOf(await byPortal([learner.id]), learner.id)).toBe('mentor');
  }));

  it('asks nothing for nobody', within(async () => {
    expect(await byPortal([null, undefined])).toEqual([]);
  }));
});

describe('community notices', () => {
  it('links each person to the post, in their own portal and clan', within(async () => {
    const post = await community.createPost(sara, {
      type: 'question', scopeType: 'clan', scopeId: clan.id, title: 'Stuck', body: 'How do I join two tables?',
    });
    await community.addComment(lead, post.id, { body: 'With a key both share.' });
    await community.addComment(sara, post.id, { body: 'Thank you', mentionedUserIds: [lead.id] });

    const [toSara, toLead] = sent();
    expect(toSara.recipients).toEqual([{ userId: sara.id }]);
    expect(toSara.payload).toMatchObject({
      actionUrl: `/mentee/community?post=${post.id}`, clanId: clan.id, relatedEntityType: 'community_post', relatedEntityId: post.id,
    });
    expect(toLead.recipients).toEqual([{ userId: lead.id }]);
    expect(toLead.payload.actionUrl).toBe(`/mentor/community?post=${post.id}`);
  }));

  it('serves one post to its members and to nobody else', within(async () => {
    const post = await community.createPost(sara, { scopeType: 'clan', scopeId: clan.id, body: 'Finished week two' });
    const read = await community.getPost(lead, post.id);
    expect(read).toMatchObject({ id: post.id, body: 'Finished week two', scopeId: clan.id, space: { type: 'clan', id: clan.id } });
    expect(read).not.toHaveProperty('_authorId');

    const outsider = await createMentee({ email: 'outsider-links@test.com' });
    await expect(community.getPost(outsider, post.id)).rejects.toThrow(/not a member/i);
  }));
});

describe('a message in a group', () => {
  it('buzzes each person with the link on their own bell row', () => {
    messaging.pushNewMessage({
      conversationId: 'c1',
      recipientIds: ['m1', 'e1', 'e2'],
      message: { id: 'msg', messageText: 'Starting now', sender: { firstName: 'Noor' } },
      notifications: [
        { userId: 'm1', actionUrl: '/mentor/messages?discussion=g1&conversationId=c1', clanId: 'k1' },
        { userId: 'e1', actionUrl: '/mentee/messages?discussion=g1&conversationId=c1', clanId: 'k1' },
        { userId: 'e2', actionUrl: '/mentee/messages?discussion=g1&conversationId=c1', clanId: 'k1' },
      ],
    });
    const calls = mockPushOnly.mock.calls.map(([call]) => [call.payload.actionUrl.split('/')[1], call.recipients.map((r) => r.userId), call.payload.clanId]);
    expect(calls).toEqual([['mentor', ['m1'], 'k1'], ['mentee', ['e1', 'e2'], 'k1']]);
  });
});

describe('the bell list', () => {
  it('sends the clan with each row', within(async () => {
    await models.Notification.create({
      userId: lead.id, type: 'system', audience: 'mentor', title: 'Join request', message: 'x',
      actionUrl: '/mentor/clan-team', clanId: clan.id, status: 'unread',
    });
    const [row] = await messaging.listNotifications(lead.id);
    expect(row.clanId).toBe(clan.id);
    expect((await messaging.markNotificationRead(lead.id, row.id)).clanId).toBe(clan.id);
  }));
});
