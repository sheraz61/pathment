'use strict';

/** What was said in a recording, written from the recording after it is submitted. */
const { Op } = require('sequelize');
const { models, sequelize } = require('../../src/db');
const groq = require('../../src/services/groqService');
const service = require('../../src/services/recordingTranscriptService');
const publicIntake = require('../../src/services/publicIntakeService');
const aiConnections = require('../../src/services/aiConnectionService');

const Q = 'q1';
const url = (n, id = 's1') => `https://res.cloudinary.com/x/video/upload/v1/pathment/assessments/videos/${id}/q1-${n}.webm`;
const FULL = 'I built the file transfer engine in native Kotlin over a direct wireless link';
const MINUTE = 60 * 1000;
let rows;

const submitted = (answer) => {
  const row = {
    id: `s${rows.length + 1}`, answers: { [Q]: answer, other: { text: 'typed' } },
    update: jest.fn(async function u(p) { Object.assign(this, p); }),
  };
  rows.push(row);
  return row;
};
const answerOf = (row) => row.answers[Q];
const waiting = (a) => a.videoUrl && a.transcribedFrom !== a.videoUrl;

beforeEach(() => {
  rows = [];
  service._waiting.clear();
  groq.canTranscribe = jest.fn(async () => true);
  groq.transcribeAudio = jest.fn(async () => FULL);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(sequelize, 'transaction').mockImplementation((run) => run({ LOCK: { UPDATE: 'UPDATE' } }));
  // What the query asks the database for: a recording not transcribed yet, not resting.
  jest.spyOn(models.AssessmentSubmission, 'findAll').mockImplementation(async ({ where, limit }) => rows
    .filter((r) => Object.values(r.answers).some(waiting) && !(where.id?.[Op.notIn] || []).includes(r.id))
    .slice(0, limit).map((r) => ({ id: r.id, answers: r.answers })));
  jest.spyOn(models.AssessmentSubmission, 'findByPk').mockImplementation(async (id) => rows.find((r) => r.id === id));
});
afterEach(() => jest.restoreAllMocks());

it('replaces the captions, keeps what they said before, and does it once', async () => {
  const row = submitted({ videoUrl: url('a'), publicId: 'p', transcript: 'native Scotland' });
  expect(await service.tick()).toEqual({ saved: 1 });
  expect(groq.transcribeAudio.mock.calls[0][0]).toMatchObject({ audioUrl: url('a').replace('.webm', '.mp3'), orgKey: true, prompt: '' });
  expect(answerOf(row)).toEqual({ videoUrl: url('a'), publicId: 'p', transcript: FULL, liveCaptions: 'native Scotland', transcribedFrom: url('a') });
  expect(row.answers.other).toEqual({ text: 'typed' });
  // Locked, so a mark or a late recording saved at the same moment isn't lost.
  expect(models.AssessmentSubmission.findByPk.mock.calls[0][1]).toMatchObject({ lock: 'UPDATE' });
  await service.tick();
  expect(groq.transcribeAudio).toHaveBeenCalledTimes(1);
});

it('asks only for papers handed in at least a minute ago, within the last week', async () => {
  const now = Date.now();
  await service.tick(now);
  const { where } = models.AssessmentSubmission.findAll.mock.calls[0][0];
  expect(where.status).toEqual(['submitted', 'graded']);
  expect(where.submittedAt[Op.between].map((d) => (now - d) / MINUTE)).toEqual([7 * 24 * 60, 1]);
});

it('never touches an answer that was typed', async () => {
  const row = submitted({ videoUrl: url('a') });
  row.answers.typed = { text: 'typed it', typedInstead: true };
  await service.tick();
  expect(groq.transcribeAudio).toHaveBeenCalledTimes(1);
  expect(row.answers.typed).toEqual({ text: 'typed it', typedInstead: true });
});

it('keeps the captions when the recording was cut off, and writes nothing over silence', async () => {
  const captions = 'before I start I would like to say I built a workspace finder for teams in our city';
  const cut = submitted({ videoUrl: url('cut'), transcript: captions });
  const silent = submitted({ videoUrl: url('silent', 's2') });
  groq.transcribeAudio = jest.fn(async () => 'Thank you.');
  await service.tick();
  expect(answerOf(cut).transcript).toBe(captions);
  expect(answerOf(silent).transcript).toBe('');
  await service.tick();
  expect(groq.transcribeAudio).toHaveBeenCalledTimes(2);
});

it('captions stuck repeating one line do not count as the fuller record', () => {
  expect(service.isBetter(FULL, 'it returns the wrong value '.repeat(200))).toBe(true);
});

it('waits longer after each failure, then succeeds; others are not held up', async () => {
  const bad = submitted({ videoUrl: url('bad') });
  const good = submitted({ videoUrl: url('good', 's2') });
  groq.transcribeAudio = jest.fn(async ({ audioUrl }) => { if (audioUrl.includes('bad')) throw new Error('no credit'); return FULL; });
  const now = Date.now();
  expect(await service.tick(now)).toEqual({ saved: 1 });
  expect(answerOf(good).transcript).toBe(FULL);
  await service.tick(now + MINUTE);
  expect(groq.transcribeAudio).toHaveBeenCalledTimes(2);
  groq.transcribeAudio = jest.fn(async () => FULL);
  expect(await service.tick(now + 3 * MINUTE)).toEqual({ saved: 1 });
  expect(answerOf(bad).transcript).toBe(FULL);
});

it('a recording replaced while it was being transcribed is not given the old words', async () => {
  const row = submitted({ videoUrl: url('old') });
  groq.transcribeAudio = jest.fn(async () => {
    row.answers = { ...row.answers, [Q]: { videoUrl: url('new') } };
    return FULL;
  });
  expect(await service.tick()).toEqual({ saved: 0 });
  expect(answerOf(row)).toEqual({ videoUrl: url('new') });
});

it('a later take is compared with the captions, never left with the first take’s words', async () => {
  const row = submitted({ videoUrl: url('one'), transcript: 'two words' });
  await service.tick();
  row.answers = { ...row.answers, [Q]: { ...answerOf(row), videoUrl: url('two') } };
  groq.transcribeAudio = jest.fn(async () => 'Short answer.');
  await service.tick();
  expect(answerOf(row)).toEqual({ videoUrl: url('two'), transcript: 'Short answer.', liveCaptions: 'two words', transcribedFrom: url('two') });
  row.answers = { ...row.answers, [Q]: { ...answerOf(row), videoUrl: url('three') } };
  groq.transcribeAudio = jest.fn(async () => null);
  await service.tick();
  expect(answerOf(row)).toEqual({ videoUrl: url('three'), transcript: 'two words', transcribedFrom: url('three') });
});

it('fetches only recordings stored for that paper', async () => {
  submitted({ videoUrl: 'http://169.254.169.254/latest' });
  submitted({ videoUrl: url('a', 'someone-else') });
  submitted({ videoUrl: `https://evil.example/pathment/assessments/videos/s3/a.webm` });
  await service.tick();
  expect(groq.transcribeAudio).not.toHaveBeenCalled();
});

it('without an AI connection that takes audio, nothing is tried or changed', async () => {
  const row = submitted({ videoUrl: url('a'), transcript: 'captions' });
  groq.canTranscribe = jest.fn(async () => false);
  await service.tick();
  expect(answerOf(row)).toEqual({ videoUrl: url('a'), transcript: 'captions' });
});

it('an applicant cannot say their recording was already transcribed', () => {
  const out = publicIntake._withServerVideos([{ id: Q, type: 'audio' }],
    { [Q]: { transcript: 'mine', transcribedFrom: url('a'), liveCaptions: 'x' } }, { [Q]: { videoUrl: url('a'), publicId: 'p' } });
  expect(out[Q]).toEqual({ transcript: 'mine', videoUrl: url('a'), publicId: 'p' });
});

it('an applicant cannot put a recording address on another answer, or an invented one', () => {
  const out = publicIntake._withServerVideos([{ id: 't', type: 'long_text' }],
    { t: { text: 'x', videoUrl: 'http://internal/' }, made: { videoUrl: 'http://internal/' }, odd: 'kept' }, {});
  expect(out).toEqual({ t: { text: 'x' }, made: {}, odd: 'kept' });
});

describe('which connection listens', () => {
  const real = jest.requireActual('../../src/services/groqService');
  const cfg = (provider, baseURL) => ({ apiKey: `k-${provider}`, baseURL, provider, model: 'm' });
  const using = (first, others = []) => {
    jest.spyOn(aiConnections, 'resolveActiveConfig').mockResolvedValue(first);
    jest.spyOn(aiConnections, 'workspaceConfigs').mockResolvedValue(others);
  };

  it('uses the workspace OpenRouter key, but never a mentor’s own for this', async () => {
    using(cfg('openrouter', 'https://openrouter.ai/api/v1'));
    expect((await real._transcriber('assessment', null, true)).model).toBe('openai/whisper-large-v3');
    expect(await real._transcriber('feedback', null, false)).toBeNull();
  });

  it('falls to another workspace connection when the usual one cannot take audio', async () => {
    using(cfg('gemini', 'https://generativelanguage.googleapis.com/v1beta'), [cfg('groq', 'https://api.groq.com/openai/v1')]);
    expect((await real._transcriber('assessment', null, true)).model).toBe('whisper-large-v3');
    using(cfg('gemini', 'https://generativelanguage.googleapis.com/v1beta'));
    expect(await real.canTranscribe()).toBe(false);
    // Not null, which means a silent recording and would never be tried again.
    await expect(real.transcribeAudio({ audioUrl: url('a'), orgKey: true })).rejects.toThrow(/no AI connection/);
    expect(await real.transcribeAudio({ audioUrl: url('a') })).toBeNull();
  });

  it('a reviewer’s own OpenRouter key is not charged; the workspace’s is used', async () => {
    using({ ...cfg('openrouter', 'https://openrouter.ai/api/v1'), apiKey: 'personal' }, [cfg('openrouter', 'https://openrouter.ai/api/v1')]);
    jest.spyOn(models.User, 'findByPk').mockResolvedValue(null);
    jest.spyOn(real, '_clientFor').mockImplementation((key) => ({ mine: key === 'personal' }));
    const { ai, model } = await real._transcriber('assessment', 'reviewer', true);
    expect(model).toBe('openai/whisper-large-v3');
    expect(ai.client.mine).toBe(false);
  });
});
