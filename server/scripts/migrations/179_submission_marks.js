/**
 * Migration: 179_submission_marks
 *
 * What a reviewer gave each answer: { [questionId]: { points, note, by, at } }.
 * Until now only one total per submission was kept, so nobody could mark answer
 * by answer or come back to a half-marked one (services/submissionReviewService).
 * NULL = nobody has marked an answer, which is every submission today. Totals
 * already saved are not touched.
 *
 * Run this BEFORE the code that needs it: the AssessmentSubmission model selects
 * the column, so on an unmigrated database every submission query fails.
 *
 * Additive and nullable. Safe to run twice. Reversible; rolling back forgets the
 * per-answer marks, and the totals worked out from them stay.
 *
 * Run:      node server/scripts/migrations/179_submission_marks.js [--dry-run]
 * Rollback: node server/scripts/migrations/179_submission_marks.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 179${dryRun ? ' (dry run)' : ''}`);
  console.log('  · adds assessment_submissions.marks (nullable, no existing row changes)');
  if (dryRun) { console.log('  (dry run: nothing written)'); return; }
  await sequelize.query('ALTER TABLE assessment_submissions ADD COLUMN IF NOT EXISTS marks JSONB');
  console.log('✅ Migration 179 complete');
}

async function down() {
  console.log('▶ Rolling back migration 179');
  await sequelize.query('ALTER TABLE assessment_submissions DROP COLUMN IF EXISTS marks');
  console.log('✅ Rollback 179 complete');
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
