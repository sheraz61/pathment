'use strict';

/** Migration 180: apply, re-run and rollback, and the columns match the model. */

const { sequelize: db, models } = require('../../src/db');
const migration = require('../../scripts/migrations/180_community_helpers');

const NEW = ['helper_asked_at', 'helper_asked_by', 'helper_id', 'prompt_until', 'roadmap_task_id'];
const columns = async () => Object.keys(await db.getQueryInterface().describeTable('community_posts'));

beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
// Later suites use the same database: leave it migrated.
afterAll(() => migration.up({ db }));

it('matches the model, is a no-op the second time, and rolls back', async () => {
  await migration.up({ db });
  await migration.up({ db });
  expect(await columns()).toEqual(expect.arrayContaining(Object.values(models.CommunityPost.rawAttributes).map((a) => a.field)));
  await migration.down({ db, force: true });
  await migration.down({ db });
  expect((await columns()).filter((c) => NEW.includes(c))).toEqual([]);
});
