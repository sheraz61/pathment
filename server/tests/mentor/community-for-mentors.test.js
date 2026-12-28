'use strict';

/**
 * What the community shows a mentor: which questions still need them, who has
 * gone quiet, who could answer instead, and the question for the week.
 */

const mockDispatch = jest.fn(async () => ({ delivered: 1 }));
jest.mock('../../src/services/notificationOrchestrator', () => ({ dispatch: mockDispatch, pushOnly: jest.fn(async () => ({ sent: 1 })) }));

const request = require('supertest');
const app = require('../../src/index');
const { models, sequelize } = require('../../src/db');
const {
  cleanDb, createAdmin, createMentor, createMentee, createProgram, createRoadmap, createRoadmapTask, authHeader,
} = require('../helpers/seed');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const clans = require('../../src/services/clanService');
const community = require('../../src/services/communityService');
const pulseService = require('../../src/services/communityPulseService');

let organization; let admin; let lead; let coMentor; let leo; let sam; let omar; let clan; let step;
const within = (fn) => () => runWithRequestContext({ organizationId: organization.id, workspaceJob: true }, fn);
const ago = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
const scope = () => ({ scopeType: 'clan', scopeId: clan.id });
const pulse = (user = lead) => pulseService.pulse(user, 'clan', clan.id);
const waiting = async (user) => (await pulse(user)).waiting.map((p) => p.title);
const age = (table, id, days) => sequelize.query(`UPDATE ${table} SET created_at = :at WHERE id = :id`, { replacements: { at: ago(days), id } });

async function ask(user, title, days = 0, extra = {}) {
  const post = await community.createPost(user, { type: 'question', ...scope(), title, body: 'I tried a few things.', ...extra });
  if (days) await age('community_posts', post.id, days);
  return post;
}

beforeAll(async () => {
  await cleanDb();
  organization = await models.Organization.findOne({ where: { slug: process.env.TENANT_SLUG || 'devweekends' } });
  await within(async () => {
    admin = await createAdmin({ email: 'admin-pulse@test.com' });
    lead = await createMentor({ email: 'lead-pulse@test.com', firstName: 'Aisha' });
    coMentor = await createMentor({ email: 'co-pulse@test.com', firstName: 'Bilal' });
    leo = await createMentee({ email: 'leo-pulse@test.com', firstName: 'Leo' });
    sam = await createMentee({ email: 'sam-pulse@test.com', firstName: 'Sam' });
    omar = await createMentee({ email: 'omar-pulse@test.com', firstName: 'Omar' });
    const program = await createProgram({ createdBy: admin.id, name: 'Pulse' });
    clan = await clans.createClan({ programId: program.id, name: 'Falcons', leadMentorId: lead.id }, admin.id);
    await models.ClanMembership.create({ clanId: clan.id, userId: coMentor.id, role: 'co_mentor', status: 'active' });
    for (const mentee of [leo, sam, omar]) await clans.addMember(clan.id, { userId: mentee.id, role: 'mentee' });
    await models.ClanMembership.update({ joinedAt: ago(40) }, { where: { clanId: clan.id } });
    const roadmap = await createRoadmap({ programId: program.id, createdBy: lead.id });
    step = await createRoadmapTask({ roadmapId: roadmap.id, title: 'React hooks' });
    const give = (mentee, status) => models.AssignedTask.create({
      menteeId: mentee.id, mentorId: lead.id, roadmapTaskId: step.id, clanId: clan.id, status, assignedAt: ago(10),
      completedAt: status === 'completed' ? ago(3) : null,
    });
    await give(leo, 'in_progress');
    await give(sam, 'completed');
  })();
});
beforeEach(within(async () => {
  mockDispatch.mockClear();
  await models.CommunityReaction.destroy({ where: {} });
  await models.CommunityComment.destroy({ where: {} });
  await models.CommunityPost.destroy({ where: {} });
}));
afterAll(() => sequelize.close());

describe('questions waiting for a mentor', () => {
  it('lists the longest wait first, and keeps one only a mentee has replied to', within(async () => {
    await ask(sam, 'Newer', 1);
    const older = await ask(leo, 'Older', 3);
    await community.addComment(sam, older.id, { body: 'Same here' });
    await ask(leo, 'From last season', 90);
    expect(await waiting()).toEqual(['Older', 'Newer']);
  }));

  it('drops one that any mentor of the clan has answered', within(async () => {
    const post = await ask(leo, 'Hooks');
    await community.addComment(coMentor, post.id, { body: 'Look at the dependencies' });
    expect(await waiting()).toEqual([]);
  }));

  it('in a wider room, counts a mentor of that program and not of another one', within(async () => {
    const other = await createProgram({ createdBy: admin.id, name: 'Elsewhere' });
    const theirs = await clans.createClan({ programId: other.id, name: 'Otters', leadMentorId: sam.id }, admin.id);
    const room = { scopeType: 'program', scopeId: clan.programId };
    const titles = async () => (await pulseService.pulse(admin, 'program', clan.programId)).waiting.map((p) => p.title);
    const post = await community.createPost(leo, { type: 'question', ...room, title: 'Wide', body: 'Anyone?' });

    await community.addComment(sam, post.id, { body: 'Not sure' });
    expect(await titles()).toEqual(['Wide']);
    await community.addComment(coMentor, post.id, { body: 'Try this' });
    expect(await titles()).toEqual([]);
    await models.ClanMembership.destroy({ where: { clanId: theirs.id } });
  }));

  it('drops a solved one, and does not show a mentor their own', within(async () => {
    const post = await ask(leo, 'Solved');
    const reply = await community.addComment(sam, post.id, { body: 'Do this' });
    await community.acceptAnswer(leo, post.id, reply.id);
    await ask(lead, 'Mine');
    expect(await waiting()).toEqual([]);
    expect(await waiting(coMentor)).toEqual(['Mine']);
  }));
});

describe('asking somebody else to answer', () => {
  it('suggests who finished the step first, then who has answered before', within(async () => {
    const earlier = await ask(leo, 'Earlier');
    const reply = await community.addComment(omar, earlier.id, { body: 'It is the cache' });
    await community.acceptAnswer(leo, earlier.id, reply.id);
    const post = await ask(leo, 'Hooks', 0, { roadmapTaskId: step.id });

    const people = await pulseService.suggestHelpers(lead, post.id);
    expect(people.map((p) => p.name.split(' ')[0])).toEqual(['Sam', 'Omar', 'Bilal']);
    expect(people[0]).toMatchObject({ finishedStep: true, answers: 0 });
    expect(people[1]).toMatchObject({ finishedStep: false, answers: 1 });
  }));

  it('tells them once, shows who was asked, and brings the question back after two silent days', within(async () => {
    const post = await ask(leo, 'Hooks');
    await pulseService.askHelper(lead, post.id, sam.id);
    await pulseService.askHelper(lead, post.id, sam.id);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch.mock.calls[0][0]).toMatchObject({
      eventKey: 'community_help_asked',
      recipients: [{ userId: sam.id }],
      payload: { actionUrl: `/mentee/community?post=${post.id}`, clanId: clan.id, message: 'Hooks' },
    });
    expect((await community.getPost(leo, post.id)).helper).toMatchObject({ id: sam.id, askedById: lead.id });
    expect(await waiting()).toEqual([]);

    await models.CommunityPost.update({ helperAskedAt: ago(3) }, { where: { id: post.id } });
    expect(await waiting()).toEqual(['Hooks']);
    await community.addComment(sam, post.id, { body: 'Strict mode runs it twice' });
    expect(await waiting()).toEqual([]);
  }));

  it('refuses a mentee, the asker, an outsider and a post that is not a question', within(async () => {
    const post = await ask(leo, 'Hooks');
    const outsider = await createMentee({ email: 'outsider-pulse@test.com' });
    await expect(pulseService.askHelper(sam, post.id, omar.id)).rejects.toThrow(/only a mentor/i);
    await expect(pulseService.suggestHelpers(outsider, post.id)).rejects.toThrow(/not a member/i);
    await expect(pulseService.askHelper(lead, post.id, leo.id)).rejects.toThrow(/somebody else/i);
    await expect(pulseService.askHelper(lead, post.id, outsider.id)).rejects.toThrow(/not in this space/i);
    const win = await community.createPost(leo, { type: 'win', ...scope(), body: 'Done' });
    await expect(pulseService.askHelper(lead, win.id, sam.id)).rejects.toThrow(/only a question/i);
    expect(mockDispatch).not.toHaveBeenCalled();
  }));
});

describe('the clan this week', () => {
  const byName = async () => Object.fromEntries((await pulse()).people.map((p) => [p.name.split(' ')[0], p]));

  it('says what each person did, and who has gone quiet', within(async () => {
    const win = await community.createPost(leo, { type: 'win', ...scope(), body: 'Merged' });
    await ask(leo, 'Hooks');
    await community.toggleReaction(sam, win.id, 'cheers');
    const old = await community.createPost(omar, { ...scope(), body: 'Hello' });
    await age('community_posts', old.id, 9);

    const people = await byName();
    expect(people.Leo).toMatchObject({ did: 'win', quietDays: null, questions: 1, step: 'React hooks', isMentee: true });
    expect(people.Sam).toMatchObject({ did: 'cheer', quietDays: null });
    expect(people.Omar).toMatchObject({ did: null, quietDays: 9 });
    expect(people.Bilal).toMatchObject({ isMentee: false, quietDays: null, role: 'co_mentor' });
    expect(people.Aisha).toBeUndefined();
  }));

  it('counts from the day they joined when they have never posted', within(async () => {
    await models.ClanMembership.update({ joinedAt: ago(2) }, { where: { clanId: clan.id, userId: omar.id } });
    const people = await byName();
    expect(people.Omar.quietDays).toBeNull();
    expect(people.Sam.quietDays).toBe(40);
    await models.ClanMembership.update({ joinedAt: ago(40) }, { where: { clanId: clan.id, userId: omar.id } });
  }));

  it('counts answers that worked, and not an answer to your own question', within(async () => {
    const post = await ask(leo, 'Hooks');
    await community.acceptAnswer(leo, post.id, (await community.addComment(sam, post.id, { body: 'Clean up' })).id);
    const own = await ask(omar, 'Mine');
    await community.acceptAnswer(omar, own.id, (await community.addComment(omar, own.id, { body: 'Found it' })).id);
    const people = await byName();
    expect(people.Sam).toMatchObject({ answers: 1, did: 'answer' });
    expect(people.Omar.answers).toBe(0);
  }));

  it('tells a mentee nothing about who is quiet or waiting', within(async () => {
    await ask(leo, 'Hooks');
    expect(await pulse(sam)).toMatchObject({ canModerate: false, waiting: [], people: [] });
  }));
});

describe('the question for the week', () => {
  const set = (body) => community.createPost(lead, { ...scope(), body, forWeek: true });

  it('stays at the top, one at a time, until it is unpinned', within(async () => {
    await set('What got you stuck?');
    const second = await set('What did you learn?');
    await community.createPost(leo, { ...scope(), body: 'Something newer' });

    expect((await pulse()).prompt).toMatchObject({ id: second.id, forWeek: true, pinned: true });
    const { feed } = await community.feed(sam, scope());
    expect(feed.map((p) => p.forWeek)).toEqual([true, false, false]);
    await community.setPinned(lead, second.id, false);
    expect((await pulse()).prompt).toBeNull();
  }));

  it('is for mentors to set', within(async () => {
    await expect(community.createPost(leo, { ...scope(), body: 'Me too', forWeek: true })).rejects.toThrow(/only a mentor/i);
  }));
});

describe('saved answers', () => {
  it('lists solved questions with the reply that worked, and searches the reply', within(async () => {
    const post = await ask(leo, 'Why does it run twice?');
    await community.acceptAnswer(leo, post.id, (await community.addComment(sam, post.id, { body: 'Strict mode does that' })).id);
    await ask(omar, 'Still open');

    const find = async (q) => (await community.feed(lead, { ...scope(), resolved: true, q })).feed;
    expect(await find(null)).toHaveLength(1);
    const [found] = await find('strict mode');
    expect(found).toMatchObject({ id: post.id, answer: { body: 'Strict mode does that', author: { id: sam.id } } });
    expect(await find('nothing like this')).toEqual([]);
  }));

  it('only takes a step that is on the asker\'s own roadmap', within(async () => {
    expect(await pulseService.steps(leo, 'clan', clan.id)).toEqual([{ id: step.id, title: 'React hooks' }]);
    const post = await ask(leo, 'Hooks', 0, { roadmapTaskId: step.id });
    expect((await community.getPost(lead, post.id)).step).toEqual({ id: step.id, title: 'React hooks' });
    await expect(ask(omar, 'Hooks', 0, { roadmapTaskId: step.id })).rejects.toThrow(/not on your roadmap/i);
  }));

  it('keeps a step inside the clan it was given in', within(async () => {
    const wide = { scopeType: 'program', scopeId: clan.programId };
    expect(await pulseService.steps(leo, 'program', clan.programId)).toEqual([]);
    await expect(community.createPost(leo, { type: 'question', ...wide, body: 'Hooks?', roadmapTaskId: step.id }))
      .rejects.toThrow(/not on your roadmap/i);
  }));
});

describe('over HTTP', () => {
  const as = (user, method, path) => request(app)[method](`/api/community${path}`).set('Authorization', authHeader(user));

  it('serves the pulse, the steps, the helpers and the ask', async () => {
    const post = await within(() => ask(leo, 'Hooks', 0, { roadmapTaskId: step.id }))();
    const where = `?scopeType=clan&scopeId=${clan.id}`;

    const read = await as(lead, 'get', `/pulse${where}`);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({ canModerate: true, waiting: [{ id: post.id, step: { title: 'React hooks' } }], prompt: null });
    expect((await as(leo, 'get', `/steps${where}`)).body.data.steps).toHaveLength(1);
    expect((await as(lead, 'get', `/posts/${post.id}/helpers`)).body.data.helpers[0].finishedStep).toBe(true);
    const asked = await as(lead, 'post', `/posts/${post.id}/ask`).send({ userId: sam.id });
    expect(asked.status).toBe(200);
    expect(asked.body.data.helper.id).toBe(sam.id);
    expect((await as(sam, 'post', `/posts/${post.id}/ask`).send({ userId: omar.id })).status).toBe(403);
    expect((await as(lead, 'get', `/feed${where}&resolved=true`)).body.data.feed).toEqual([]);
  });
});
