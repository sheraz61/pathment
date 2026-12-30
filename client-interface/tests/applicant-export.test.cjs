/** The export window: who goes in the file, and which data is ticked to begin with. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/assessments/applicant-export.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
const { choosePeople, columnsOf, matchingPreset, presetFor, EXPORT_PRESETS } = mod.exports;

const p = (id, over = {}) => ({ id, step: 'added', stepLabel: 'Added', submitted: false, scored: false, pass: null, ...over });
const everyone = [p('a'), p('b', { step: 'submitted', submitted: true }), p('c', { step: 'reviewed', submitted: true, scored: true, pass: 'pass' }), p('d', { step: 'reviewed', submitted: true, scored: true, pass: 'fail' })];
const ids = (o) => choosePeople(everyone, { visibleIds: ['d', 'c', 'b'], selectedIds: ['a', 'c'], ...o }).map((x) => x.id);

test('follows the page: its order, its filters, or the ticked people', () => {
  assert.deepEqual(ids({ scope: 'visible' }), ['d', 'c', 'b']);
  assert.deepEqual(ids({ scope: 'all' }), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids({ scope: 'selected' }), ['c', 'a']);
});
test('narrows by step and result', () => {
  assert.deepEqual(ids({ scope: 'all', step: 'has_submitted' }), ['b', 'c', 'd']);
  assert.deepEqual(ids({ scope: 'all', step: 'reviewed', score: 'fail' }), ['d']);
});
test('starts from where the intake is', () => {
  assert.equal(presetFor([everyone[0]]), 'before');
  assert.equal(presetFor(everyone.slice(0, 2)), 'submitted');
  assert.equal(presetFor(everyone), 'reviewed');
});
test('the camera and screen check is never ticked by itself', () => {
  const groups = ['profile', 'form', 'assessment', 'questions', 'review', 'check'].map((key) => ({ key, available: true, columns: [{ key: `${key}1` }, { key: `${key}2` }] }));
  for (const preset of EXPORT_PRESETS) {
    const cols = columnsOf(groups, preset.key);
    assert.ok(!cols.some((c) => c.startsWith('check')));
    assert.equal(matchingPreset(groups, new Set(cols)), preset.key);
  }
  assert.equal(matchingPreset(groups, new Set(['profile1'])), null);
});
