const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/assessments/intake-counts.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
const { intakeCounts, hasSubmitted } = mod.exports;
const some = (n, a) => Array.from({ length: n }, () => a);

test('scored people still count as submitted, and the numbers add up', () => {
  const people = [
    ...some(12, { status: 'assessment_sent', stage: 'assessment_sent', maxScore: null, assessmentScore: null }),
    { status: 'assessment_sent', stage: 'in_progress', maxScore: 69, assessmentScore: null },
    ...some(20, { status: 'under_review', stage: 'submitted', maxScore: 69, assessmentScore: null }),
    ...some(41, { status: 'under_review', stage: 'reviewed', maxScore: 69, assessmentScore: 0 }),
  ];
  assert.deepEqual(intakeCounts(people), { submitted: 61, notSubmitted: 13, scored: 41, toScore: 20 });
});

test('a decision does not undo a submission; removed and withdrawn people are not counted', () => {
  assert.equal(hasSubmitted({ status: 'accepted', stage: 'joined', maxScore: 10, assessmentScore: 7 }), true);
  assert.equal(hasSubmitted({ status: 'accepted', stage: 'accepted', maxScore: null, assessmentScore: null }), false);
  assert.deepEqual(intakeCounts([{ status: 'removed', stage: 'removed', maxScore: 9, assessmentScore: 5 }, { status: 'withdrawn', stage: 'withdrawn' }]), { submitted: 0, notSubmitted: 0, scored: 0, toScore: 0 });
});
