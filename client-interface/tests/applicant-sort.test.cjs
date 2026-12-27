const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/assessments/applicant-sort.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
const { nextSort, compareValues } = mod.exports;
const sorted = (list, dir) => [...list].sort((a, b) => compareValues(a, b, dir));

test('a title sorts, then reverses, then goes back to newest first', () => {
  const one = nextSort(null, 'resp:gender');
  assert.deepEqual(one, { key: 'resp:gender', dir: 'asc' });
  const two = nextSort(one, 'resp:gender');
  assert.deepEqual(two, { key: 'resp:gender', dir: 'desc' });
  assert.equal(nextSort(two, 'resp:gender'), null);
});

test('scores start from the highest, and another title starts afresh', () => {
  assert.deepEqual(nextSort(null, 'score'), { key: 'score', dir: 'desc' });
  assert.deepEqual(nextSort({ key: 'score', dir: 'asc' }, 'status'), { key: 'status', dir: 'asc' });
});

test('blanks stay at the bottom both ways, and a real 0 is not a blank', () => {
  assert.deepEqual(sorted([null, 0, 66.5, 8], 'desc'), [66.5, 8, 0, null]);
  assert.deepEqual(sorted([null, 0, 66.5, 8], 'asc'), [0, 8, 66.5, null]);
  assert.deepEqual(sorted(['', 'male', 'female'], 'desc'), ['male', 'female', '']);
});

test('words ignore capitals, and numbers inside text sort as numbers', () => {
  assert.deepEqual(sorted(['Male', 'female', 'male'], 'asc'), ['female', 'Male', 'male']);
  assert.deepEqual(sorted(['10 years', '2 years'], 'asc'), ['2 years', '10 years']);
});
