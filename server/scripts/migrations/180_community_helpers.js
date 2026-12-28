/**
 * Migration: 180_community_helpers
 *
 * Three things a community post can now carry: who a mentor asked to answer a
 * question, the roadmap step a question is about, and until when a mentor's
 * question for the week stays at the top (communityPulseService).
 *
 * Additive: five nullable columns on community_posts, no row is changed. Safe
 * to run twice, and safe to run before the code that needs it. Run it before
 * deploying that code: every community read selects these columns.
 *
 * Rollback drops them, and refuses while any holds a value.
 * `--rollback --force` drops them anyway; the posts themselves stay.
 *
 * Run:      node server/scripts/migrations/180_community_helpers.js [--dry-run]
 * Rollback: node server/scripts/migrations/180_community_helpers.js --rollback [--force]
 */
const sequelize = require('./_db');

const COLUMNS = {
  helper_id: 'UUID REFERENCES users(id) ON DELETE SET NULL',
  helper_asked_by: 'UUID REFERENCES users(id) ON DELETE SET NULL',
  helper_asked_at: 'TIMESTAMPTZ',
  roadmap_task_id: 'UUID REFERENCES roadmap_tasks(id) ON DELETE SET NULL',
  prompt_until: 'TIMESTAMPTZ',
};

async function up({ db = sequelize, dryRun = false } = {}) {
  console.log(`▶ Migration 180${dryRun ? ' (dry run)' : ''}`);
  console.log(`  · adds ${Object.keys(COLUMNS).join(', ')} to community_posts`);
  if (dryRun) { console.log('  (dry run: nothing written)'); return; }
  await db.transaction(async (transaction) => {
    for (const [column, type] of Object.entries(COLUMNS)) {
      // eslint-disable-next-line no-await-in-loop
      await db.query(`ALTER TABLE community_posts ADD COLUMN IF NOT EXISTS ${column} ${type}`, { transaction });
    }
  });
  console.log('✅ Migration 180 complete');
}

async function down({ db = sequelize, force = false } = {}) {
  console.log('▶ Rolling back migration 180');
  const [found] = await db.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'community_posts' AND column_name IN (:columns)",
    { replacements: { columns: Object.keys(COLUMNS) } },
  );
  const present = found.map((row) => row.column_name);
  if (present.length && !force) {
    const [[{ count }]] = await db.query(
      `SELECT COUNT(*)::int AS count FROM community_posts WHERE ${present.map((c) => `${c} IS NOT NULL`).join(' OR ')}`,
    );
    if (count) throw new Error(`${count} post(s) use these columns. Pass --force to drop them.`);
  }
  await db.transaction(async (transaction) => {
    for (const column of Object.keys(COLUMNS)) {
      // eslint-disable-next-line no-await-in-loop
      await db.query(`ALTER TABLE community_posts DROP COLUMN IF EXISTS ${column}`, { transaction });
    }
  });
  console.log('✅ Rollback 180 complete');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isRollback = args.some((a) => a === '--rollback' || a === '-r');
  (async () => {
    try {
      await (isRollback ? down({ force: args.includes('--force') }) : up({ dryRun: args.includes('--dry-run') }));
      process.exit(0);
    } catch (e) { console.error('❌ Migration failed:', e.message); process.exit(1); }
  })();
}

module.exports = { up, down };
