const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const load = (file, req) => {
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/assessments', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports, req);
  return mod.exports;
};
const { rowActions } = load('row-actions.ts', () => load('intake-counts.ts'));
const paper = { status: 'under_review', stage: 'submitted', maxScore: 69, assessmentScore: null };

test('a paper is marked before anyone can be accepted', () => {
  const toMark = rowActions(paper);
  assert.equal(toMark.main, 'mark');
  assert.ok(!toMark.change.includes('accept'));
  const scored = rowActions({ ...paper, stage: 'reviewed', assessmentScore: 0 });
  assert.equal(scored.main, 'review');
  assert.ok(scored.change.includes('accept'));
});

test('sending is offered only until the paper is handed in', () => {
  assert.equal(rowActions({ status: 'pending', stage: 'added' }).main, 'send');
  const invited = rowActions({ status: 'assessment_sent', stage: 'assessment_sent', assessmentInvitedAt: '2026-01-01' });
  assert.equal(invited.main, 'view');
  assert.ok(invited.change.includes('send'));
  assert.ok(!rowActions(paper).change.includes('send'));
});

test('a decision that was made is not offered again', () => {
  for (const status of ['accepted', 'rejected']) {
    for (const a of [{ ...paper, status, assessmentScore: 40 }, { status, stage: status, assessmentInvitedAt: '2026-01-01' }]) {
      const { main, change } = rowActions(a);
      assert.ok(!['mark', 'send'].includes(main));
      assert.deepEqual(change, ['remove']);
    }
  }
  assert.deepEqual(rowActions({ ...paper, status: 'removed' }), { main: 'view', look: [], change: [] });
});
