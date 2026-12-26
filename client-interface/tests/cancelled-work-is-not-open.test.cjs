/**
 * In Clan Review, "Open" meant "not completed", so a mentee with three open
 * tasks and seven cancelled ones read as "Open 10", with the cancelled ones
 * flagged overdue in red. Cancelled work has its own filter now.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const timeline = read('components/mentor/TodayTimeline.tsx');

test('open work leaves out cancelled tasks', () => {
  const open = timeline.match(/const openTasks = useMemo\([\s\S]*?\);/)[0];
  assert.match(open, /t\.status !== 'cancelled'/);
});

test('cancelled work stays reachable under its own filter, only when there is some', () => {
  assert.match(timeline, /hasCancelled \? \[\{ key: 'cancelled', label: 'Cancelled' \}\] : \[\]/);
  assert.match(timeline, /cancelledTasks\.map\(/);
});

test('a cancelled task is never shown as overdue', () => {
  const overdue = read('components/mentor/ClanReview.tsx').match(/const overdue = dueMs[^\n]*/)[0];
  assert.match(overdue, /'cancelled'/);
});
