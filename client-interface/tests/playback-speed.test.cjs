const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../lib/assessments/playback-speed.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
/** A fresh page, with whatever the browser had saved. */
const open = (localStorage) => {
  const loaded = { exports: {} };
  new Function('exports', 'module', 'window', compiled.outputText)(loaded.exports, loaded, { localStorage });
  return loaded.exports;
};
const storage = (saved = {}) => ({ getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } });

test('starts at normal speed, and offers 1x to 5x', () => {
  const page = open(storage());
  assert.equal(page.currentSpeed(), 1);
  assert.deepEqual([page.SPEEDS[0], page.SPEEDS.at(-1)], [1, 5]);
});

test('one choice reaches every recording and the next visit', () => {
  const saved = {};
  const page = open(storage(saved));
  let told = 0;
  const stop = page.onSpeedChange(() => { told += 1; });
  page.onSpeedChange(() => { told += 1; });
  page.setSpeed(3);
  assert.equal(told, 2);
  stop();
  page.setSpeed(2);
  assert.equal(told, 3);
  assert.equal(open(storage(saved)).currentSpeed(), 2);
});

test('a saved value that is not on offer means normal speed', () => {
  for (const bad of ['99', '0', '-2', 'fast', '']) assert.equal(open(storage({ 'review.playbackSpeed': bad })).currentSpeed(), 1);
});

test('still works when the browser refuses storage', () => {
  const no = () => { throw new Error('denied'); };
  const page = open({ getItem: no, setItem: no });
  assert.equal(page.currentSpeed(), 1);
  page.setSpeed(4);
  assert.equal(page.currentSpeed(), 4);
});
