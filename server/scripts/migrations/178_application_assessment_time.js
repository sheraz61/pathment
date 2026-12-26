/**
 * Migration: 178_application_assessment_time
 *
 * One applicant can have their own assessment time (a clash with an exam, a
 * hackathon). When set, the pair replaces the intake's opening time and last
 * time to start for that application only (utils/assessmentWindow).
 * NULL = the intake's times, which is every applicant today.
 *
 * Run this BEFORE the code that needs it: the Application model selects the
 * columns, so on an unmigrated database every application query fails.
 *
 * Additive and nullable, no existing row changes. Safe to run twice.
 * Reversible; rolling back forgets the individual times that were set.
 *
 * Run:      node server/scripts/migrations/178_application_assessment_time.js [--dry-run]
 * Rollback: node server/scripts/migrations/178_application_assessment_time.js --rollback
 */
const sequelize = require('./_db');

const COLUMNS = ['assessment_opens_at', 'assessment_deadline'];

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 178${dryRun ? ' (dry run)' : ''}`);
  console.log(`  · adds applications.${COLUMNS.join(' and applications.')} (nullable, no existing row changes)`);
  if (dryRun) { console.log('  (dry run: nothing written)'); return; }
  await sequelize.query(`ALTER TABLE applications ${COLUMNS.map((c) => `ADD COLUMN IF NOT EXISTS ${c} TIMESTAMPTZ`).join(', ')}`);
  console.log('✅ Migration 178 complete');
}

async function down() {
  console.log('▶ Rolling back migration 178');
  await sequelize.query(`ALTER TABLE applications ${COLUMNS.map((c) => `DROP COLUMN IF EXISTS ${c}`).join(', ')}`);
  console.log('✅ Rollback 178 complete');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isRollback = args.some((a) => a === '--rollback' || a === '-r');
  (async () => {
    try { await (isRollback ? down() : up({ dryRun: args.includes('--dry-run') })); process.exit(0); }
    catch (e) { console.error('❌ Migration failed:', e.message); process.exit(1); }
  })();
}

module.exports = { up, down };
