const { Op, fn, col } = require('sequelize');
const { models } = require('../db');
const { ValidationError, AuthorizationError, NotFoundError } = require('../utils/errors/errorTypes');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const spaceService = require('./communitySpaceService');
const communityService = require('./communityService');
const { listMenteeClans, clanScopedWhere } = require('./menteeClanScope');

const DAY = 24 * 60 * 60 * 1000;
const MENTOR_ROLES = ['lead_mentor', 'co_mentor', 'core_team'];
/** A week without a post, reply or cheer in the clan is quiet. */
const QUIET_DAYS = 7;
/** Older than this, a question has been overtaken by the program. */
const WAITING_DAYS = 60;
const WAITING_MAX = 30;
/** How long somebody asked to help has before the question comes back. */
const HELPER_DAYS = 2;
const MONTH_DAYS = 30;
const SUGGESTIONS = 8;
/** What stands for somebody's week when they did several things. */
const DID = ['win', 'praise', 'answer', 'question', 'post', 'reply', 'cheer'];
const POST_DID = { win: 'win', kudos: 'praise', question: 'question' };
const PERSON = ['id', 'firstName', 'lastName', 'profilePictureUrl'];

const ago = (days) => new Date(Date.now() - days * DAY);
const name = (u) => `${u.firstName} ${u.lastName}`.trim();
const person = (u) => ({ id: u.id, name: name(u), avatarUrl: u.profilePictureUrl || null });
const latest = (...dates) => dates.filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0] || null;
/** Whether `next` says more about somebody's week than `current`. */
const outranks = (next, current) => !current || DID.indexOf(next) < DID.indexOf(current);

/**
 * What needs a mentor in a community space: questions nobody has dealt with,
 * who has gone quiet, and who could answer in their place.
 */
class CommunityPulseService {
  async _context(user, scopeType, scopeId) {
    const ctx = await spaceService.getSpaceContext(user, scopeType, scopeId);
    if (!ctx) throw new AuthorizationError('You are not a member of this space');
    return ctx;
  }

  /** An open question, for a mentor of the space it is in. */
  async _openQuestion(user, postId) {
    const post = await models.CommunityPost.findOne({ where: { id: postId, deletedAt: null } });
    if (!post) throw new NotFoundError('Post not found');
    const ctx = await this._context(user, post.scopeType, post.scopeId);
    if (!ctx.isModerator) throw new AuthorizationError('Only a mentor can ask somebody to help');
    if (post.type !== 'question') throw new ValidationError('Only a question can be passed on');
    return post;
  }

  /** Who is quiet is for the people who look after the space, not for the clan. */
  async pulse(user, scopeType, scopeId) {
    const ctx = await this._context(user, scopeType, scopeId);
    const scope = { scopeType, scopeId: scopeId || null, deletedAt: null };
    const [waiting, people, prompt] = await Promise.all([
      ctx.isModerator ? this._waiting(user, scope) : [],
      ctx.isModerator && scopeType === 'clan' ? this._people(user, scope) : [],
      models.CommunityPost.findOne({
        where: { ...scope, promptUntil: { [Op.gt]: new Date() } }, order: [['created_at', 'DESC']], attributes: ['id'],
      }),
    ]);
    return {
      canModerate: Boolean(ctx.isModerator),
      waiting,
      people,
      prompt: prompt ? await communityService.getPost(user, prompt.id) : null,
    };
  }

  /**
   * Questions a mentor still has to deal with, the longest wait first.
   *
   * A reply from another mentee does not take a question off this list, because
   * nobody has said it worked. A mentor's reply does, and so does asking
   * somebody to help, until they have had two days without replying.
   */
  async _waiting(user, scope) {
    const open = await models.CommunityPost.findAll({
      where: {
        ...scope, type: 'question', resolved: false,
        authorId: { [Op.ne]: user.id }, createdAt: { [Op.gte]: ago(WAITING_DAYS) },
      },
      order: [['created_at', 'ASC']],
      attributes: ['id', 'helperId', 'helperAskedAt'],
    });
    if (!open.length) return [];

    const replies = await models.CommunityComment.findAll({
      where: { postId: { [Op.in]: open.map((p) => p.id) }, deletedAt: null },
      attributes: ['postId', 'authorId', 'createdAt'],
    });
    const authorIds = [...new Set(replies.map((r) => r.authorId))];
    const seats = authorIds.length
      ? await models.ClanMembership.findAll({
        where: {
          userId: { [Op.in]: authorIds }, status: 'active', role: { [Op.in]: MENTOR_ROLES },
          ...(await this._clansOf(scope)),
        },
        attributes: ['userId'],
      })
      : [];
    const mentors = new Set([user.id, ...seats.map((s) => s.userId)]);

    const dealtWith = (post) => replies.some((r) => r.postId === post.id && (
      mentors.has(r.authorId) || (r.authorId === post.helperId && r.createdAt > post.helperAskedAt)
    )) || Boolean(post.helperId && post.helperAskedAt > ago(HELPER_DAYS));

    const ids = open.filter((post) => !dealtWith(post)).slice(0, WAITING_MAX).map((p) => p.id);
    const posts = await communityService.postsByIds(user, ids);
    return ids.map((id) => posts.get(id)).filter(Boolean);
  }

  /** The clans whose mentors look after a space. Mentoring in another program does not count. */
  async _clansOf({ scopeType, scopeId }) {
    if (scopeType === 'global') return {};
    if (scopeType === 'clan') return { clanId: scopeId };
    const programId = scopeType === 'program'
      ? scopeId
      : (await models.Cohort.findByPk(scopeId, { attributes: ['programId'] }))?.programId;
    const clans = programId
      ? await models.Clan.findAll({ where: { programId, kind: 'cohort' }, attributes: ['id'] })
      : [];
    return { clanId: { [Op.in]: clans.map((clan) => clan.id) } };
  }

  /** The clan, with what each person did this week and how long they have been quiet. */
  async _people(user, scope) {
    const seats = await models.ClanMembership.findAll({
      where: { clanId: scope.scopeId, status: 'active', userId: { [Op.ne]: user.id } },
      attributes: ['userId', 'role', 'joinedAt', 'createdAt'],
      include: [{ model: models.User, as: 'user', attributes: PERSON, required: true }],
    });
    const members = new Map();
    for (const seat of seats) {
      const known = members.get(seat.userId);
      // Somebody can hold two seats in a clan. Learning there is what counts.
      members.set(seat.userId, {
        user: seat.user,
        isMentee: seat.role === 'mentee' || Boolean(known?.isMentee),
        role: MENTOR_ROLES.includes(seat.role) ? seat.role : (known?.role || seat.role),
        since: latest(seat.joinedAt || seat.createdAt, known?.since),
        last: null, did: null, answers: 0, questions: 0,
      });
    }
    const ids = [...members.keys()];
    if (!ids.length) return [];

    const inScope = { model: models.CommunityPost, as: 'post', attributes: [], required: true, where: scope };
    const by = { [Op.in]: ids };
    const recent = { [Op.gte]: ago(MONTH_DAYS) };
    const newest = (table) => [fn('MAX', col(`${table}.created_at`)), 'last'];

    const [lastPosts, lastReplies, lastCheers, posts, replies, steps, written] = await Promise.all([
      models.CommunityPost.findAll({
        where: { ...scope, authorId: by }, attributes: [['author_id', 'userId'], newest('CommunityPost')], group: ['CommunityPost.author_id'], raw: true,
      }),
      models.CommunityComment.findAll({
        where: { authorId: by, deletedAt: null }, include: [inScope],
        attributes: [['author_id', 'userId'], newest('CommunityComment')], group: ['CommunityComment.author_id'], raw: true,
      }),
      models.CommunityReaction.findAll({
        where: { userId: by }, include: [inScope],
        attributes: [['user_id', 'userId'], newest('CommunityReaction')], group: ['CommunityReaction.user_id'], raw: true,
      }),
      models.CommunityPost.findAll({ where: { ...scope, authorId: by, createdAt: recent }, attributes: ['authorId', 'type', 'createdAt'] }),
      models.CommunityComment.findAll({
        where: { authorId: by, deletedAt: null, createdAt: recent }, include: [inScope], attributes: ['id', 'authorId', 'createdAt'],
      }),
      models.AssignedTask.findAll({
        where: {
          menteeId: by, clanId: scope.scopeId, roadmapTaskId: { [Op.ne]: null },
          status: { [Op.in]: ['assigned', 'in_progress', 'submitted', 'revision_needed'] },
        },
        attributes: ['menteeId'],
        include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title'], required: true }],
        order: [['updated_at', 'DESC']],
      }),
      models.Message.findAll({
        where: { senderId: user.id, recipientId: by },
        attributes: [['recipient_id', 'userId'], newest('Message')], group: ['Message.recipient_id'], raw: true,
      }),
    ]);

    for (const row of [...lastPosts, ...lastReplies, ...lastCheers]) {
      const member = members.get(row.userId);
      member.last = latest(member.last, row.last);
    }
    const week = ago(QUIET_DAYS);
    const saw = (userId, did, at) => {
      const member = members.get(userId);
      if (at >= week && outranks(did, member.did)) member.did = did;
    };
    for (const post of posts) {
      saw(post.authorId, POST_DID[post.type] || 'post', post.createdAt);
      if (post.type === 'question') members.get(post.authorId).questions += 1;
    }
    const worked = await this._acceptedIn(scope, replies.map((r) => r.id));
    for (const reply of replies) {
      const answered = worked.has(reply.id);
      if (answered) members.get(reply.authorId).answers += 1;
      saw(reply.authorId, answered ? 'answer' : 'reply', reply.createdAt);
    }
    for (const row of lastCheers) saw(row.userId, 'cheer', new Date(row.last));

    const stepOf = new Map();
    for (const task of steps) if (!stepOf.has(task.menteeId)) stepOf.set(task.menteeId, task.roadmapTask.title);
    const messaged = new Map(written.map((row) => [row.userId, new Date(row.last)]));

    return [...members.values()].map((m) => {
      const quietDays = Math.floor((Date.now() - latest(m.last, m.since)) / DAY);
      const quiet = m.isMentee && !m.did && quietDays >= QUIET_DAYS;
      const wrote = messaged.get(m.user.id);
      return {
        ...person(m.user),
        role: m.role,
        isMentee: m.isMentee,
        did: m.did,
        lastActiveAt: m.last,
        quietDays: quiet ? quietDays : null,
        messagedAt: wrote && wrote >= week ? wrote : null,
        step: stepOf.get(m.user.id) || null,
        answers: m.answers,
        questions: m.questions,
      };
    }).sort((a, b) => (b.quietDays || 0) - (a.quietDays || 0) || a.name.localeCompare(b.name));
  }

  /** Which of these replies are the accepted answer to somebody else's question. */
  async _acceptedIn(scope, commentIds) {
    if (!commentIds.length) return new Set();
    const solved = await models.CommunityPost.findAll({
      where: { ...scope, resolved: true, acceptedCommentId: { [Op.in]: commentIds } },
      attributes: ['acceptedCommentId', 'authorId'],
    });
    const own = await models.CommunityComment.findAll({
      where: { id: { [Op.in]: solved.map((p) => p.acceptedCommentId) } }, attributes: ['id', 'authorId'],
    });
    const askedBy = new Map(solved.map((p) => [p.acceptedCommentId, p.authorId]));
    return new Set(own.filter((c) => askedBy.get(c.id) !== c.authorId).map((c) => c.id));
  }

  /**
   * The roadmap steps somebody has been given in a clan, so a question there can
   * say which it is about. A wider room gets none: it would show a clan's work
   * to people outside it.
   */
  async steps(user, scopeType, scopeId) {
    await this._context(user, scopeType, scopeId);
    if (scopeType !== 'clan') return [];
    const seats = await listMenteeClans(user.id);
    const tasks = await models.AssignedTask.findAll({
      where: clanScopedWhere(
        { menteeId: user.id, roadmapTaskId: { [Op.ne]: null }, status: { [Op.ne]: 'cancelled' } }, scopeId, seats.length,
      ),
      attributes: ['roadmapTaskId', 'status'],
      include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['id', 'title'], required: true }],
      order: [['updated_at', 'DESC']],
      limit: 60,
    });
    const open = tasks.filter((t) => t.status !== 'completed');
    const found = new Map([...open, ...tasks].map((t) => [t.roadmapTaskId, { id: t.roadmapTaskId, title: t.roadmapTask.title }]));
    return [...found.values()].slice(0, 12);
  }

  /**
   * Who could answer a question: people who finished the step it is about, then
   * people whose answers have worked. A clan is small enough to list the rest.
   */
  async suggestHelpers(user, postId) {
    const post = await this._openQuestion(user, postId);
    const members = (await spaceService.getMemberIds(post.scopeType, post.scopeId))
      .filter((id) => id !== user.id && id !== post.authorId);
    if (!members.length) return [];

    const scope = { scopeType: post.scopeType, scopeId: post.scopeId, deletedAt: null };
    const [finished, solved] = await Promise.all([
      post.roadmapTaskId
        ? models.AssignedTask.findAll({
          where: { roadmapTaskId: post.roadmapTaskId, status: 'completed', menteeId: { [Op.in]: members } },
          attributes: ['menteeId', 'completedAt'],
        })
        : [],
      models.CommunityPost.findAll({
        where: { ...scope, resolved: true, acceptedCommentId: { [Op.ne]: null } }, attributes: ['acceptedCommentId'],
      }),
    ]);
    const worked = await this._acceptedIn(scope, solved.map((p) => p.acceptedCommentId));
    const answers = worked.size
      ? await models.CommunityComment.findAll({
        where: { id: { [Op.in]: [...worked] }, authorId: { [Op.in]: members } }, attributes: ['authorId'],
      })
      : [];

    const finishedAt = new Map();
    for (const task of finished) finishedAt.set(task.menteeId, latest(finishedAt.get(task.menteeId), task.completedAt));
    const count = new Map();
    for (const answer of answers) count.set(answer.authorId, (count.get(answer.authorId) || 0) + 1);

    const known = members.filter((id) => finishedAt.has(id) || count.has(id));
    const listed = post.scopeType === 'clan' ? members : known;
    const users = await models.User.findAll({ where: { id: { [Op.in]: listed } }, attributes: PERSON });
    return users
      .map((u) => ({
        ...person(u),
        finishedStep: finishedAt.has(u.id),
        finishedStepAt: finishedAt.get(u.id) || null,
        answers: count.get(u.id) || 0,
      }))
      .sort((a, b) => b.finishedStep - a.finishedStep || b.answers - a.answers || a.name.localeCompare(b.name))
      .slice(0, SUGGESTIONS);
  }

  /** Ask one member to answer. They get a notice that opens the question. */
  async askHelper(user, postId, helperId) {
    const post = await this._openQuestion(user, postId);
    if (post.resolved) throw new ValidationError('That question already has an answer');
    if (!helperId || helperId === user.id || helperId === post.authorId) throw new ValidationError('Choose somebody else to ask');
    const members = await spaceService.getMemberIds(post.scopeType, post.scopeId);
    if (!members.includes(helperId)) throw new ValidationError('That person is not in this space');
    const helper = await models.User.findByPk(helperId, { attributes: PERSON });

    // A second tap on the same person should not ring their phone twice.
    const alreadyAsked = post.helperId === helperId && post.helperAskedAt > ago(HELPER_DAYS);
    if (!alreadyAsked) {
      await post.update({ helperId, helperAskedBy: user.id, helperAskedAt: new Date() });
      await communityService._notifyAboutPost(NOTIFICATION_EVENTS.COMMUNITY_HELP_ASKED, [helperId], post, {
        title: `${name(user)} thinks you can answer this`,
        message: post.title || post.body.slice(0, 140),
        actionLabel: 'Open the question',
      });
    }
    return { ...person(helper), askedById: post.helperAskedBy, askedAt: post.helperAskedAt };
  }
}

module.exports = new CommunityPulseService();
