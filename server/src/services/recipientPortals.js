const { Op } = require('sequelize');
const { models } = require('../db');

const MENTOR_ROLES = ['lead_mentor', 'co_mentor', 'core_team'];

/**
 * Sort people by the portal a link should open for them.
 *
 * One event often reaches mentors, mentees and admins together, and a link into
 * the wrong portal is refused. What somebody is in the clan the event happened
 * in comes first, because an account that mentors one clan can be a mentee in
 * another. Anybody without a place in that clan goes by their account's role.
 *
 * @returns {Promise<{ portal: 'mentor'|'mentee'|'admin', userIds: string[] }[]>}
 */
async function byPortal(userIds, clanId = null) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return [];

  const [users, seats] = await Promise.all([
    models.User.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'role'] }),
    clanId
      ? models.ClanMembership.findAll({
        where: { clanId, userId: { [Op.in]: ids }, status: { [Op.in]: ['active', 'paused'] } },
        attributes: ['userId', 'role'],
      })
      : [],
  ]);

  const seated = new Map();
  for (const seat of seats) {
    // A co-mentor who also learns in the clan reads it as a mentor.
    if (MENTOR_ROLES.includes(seat.role)) seated.set(seat.userId, 'mentor');
    else if (!seated.has(seat.userId)) seated.set(seat.userId, 'mentee');
  }

  const groups = new Map();
  for (const user of users) {
    const own = ['mentor', 'mentee'].includes(user.role) ? user.role : 'admin';
    const portal = seated.get(user.id) || own;
    if (!groups.has(portal)) groups.set(portal, []);
    groups.get(portal).push(user.id);
  }
  return [...groups].map(([portal, members]) => ({ portal, userIds: members }));
}

module.exports = { byPortal };
