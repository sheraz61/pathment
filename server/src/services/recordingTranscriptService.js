const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { audioTrackUrl } = require('../proctoring/rules');
const groqService = require('./groqService');

/**
 * recordingTranscriptService - what was said in an assessment recording, written
 * from the recording after it is submitted.
 *
 * The browser writes live captions while the applicant speaks, and it drops
 * words, mishears accents and sometimes writes nothing. Reviewers and the AI
 * both read that text, so it is replaced with a transcript of the recording:
 *   transcript       what everyone reads
 *   liveCaptions     what the browser wrote, kept when the transcript replaced it
 *   transcribedFrom  the recording this was done for, so a new take is done again
 */
const DAY = 24 * 60 * 60 * 1000;
const LOOK_BACK_MS = 7 * DAY;      // long enough to fix a broken or unpaid AI key
const SETTLE_MS = 60 * 1000;       // the last recording can arrive just after the submit
const PER_TICK = 5;
const MAX_WAIT_MS = 60 * 60 * 1000;
const FEWEST_WORDS = 5;

/*
 * Only recordings this server stored for this very paper (rules.videoPublicIdPrefix)
 * are ever fetched. Papers with a recording that has not been transcribed yet:
 */
const HOST = 'https://res.cloudinary.com/';
const folderOf = (id) => `/pathment/assessments/videos/${id}/`;
const PENDING = `EXISTS (
  SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof("AssessmentSubmission"."answers") = 'object' THEN "AssessmentSubmission"."answers" ELSE '{}'::jsonb END) AS a
  WHERE a.value->>'videoUrl' LIKE '${HOST}%${folderOf(`' || "AssessmentSubmission"."id" || '`)}%' AND a.value->>'transcribedFrom' IS DISTINCT FROM a.value->>'videoUrl')`;

const isPending = (id, a) => typeof a?.videoUrl === 'string' && a.videoUrl.startsWith(HOST) && a.videoUrl.includes(folderOf(id))
  && a.transcribedFrom !== a.videoUrl;

/** Different words, so captions that repeat one sentence for a page don't look complete. */
const vocabulary = (text) => new Set(String(text || '').toLowerCase().match(/[\p{L}\p{N}']+/gu) || []).size;

/**
 * Is the transcript the better record? Not when the recording was cut off and the
 * captions caught much more, and not a stray "thank you" Whisper hears in silence.
 */
function isBetter(text, captions) {
  const heard = vocabulary(text);
  const had = vocabulary(captions);
  return had ? heard * 2 >= had : heard >= FEWEST_WORDS;
}

class RecordingTranscriptService {
  constructor() {
    // submissionId → { tries, until }. In memory: after a restart it just tries again.
    this._waiting = new Map();
  }

  /** One pass over the current workspace. */
  async tick(now = Date.now()) {
    for (const [id, w] of this._waiting) if (now - w.until > DAY) this._waiting.delete(id);
    const resting = [...this._waiting].filter(([, w]) => w.until > now).map(([id]) => id);
    const rows = await models.AssessmentSubmission.findAll({
      where: {
        status: ['submitted', 'graded'],
        submittedAt: { [Op.between]: [new Date(now - LOOK_BACK_MS), new Date(now - SETTLE_MS)] },
        ...(resting.length ? { id: { [Op.notIn]: resting } } : {}),
        [Op.and]: [sequelize.literal(PENDING)],
      },
      attributes: ['id', 'answers'],
      order: [['submittedAt', 'ASC']],
      limit: PER_TICK,
    });
    if (!rows.length || !(await groqService.canTranscribe())) return { saved: 0 };

    let saved = 0;
    for (const row of rows) {
      try {
        saved += await this.transcribe(row);
        this._waiting.delete(row.id);
      } catch (e) {
        const tries = (this._waiting.get(row.id)?.tries || 0) + 1;
        this._waiting.set(row.id, { tries, until: now + Math.min(MAX_WAIT_MS, 2 ** tries * 60 * 1000) });
        console.error(`[recording-transcripts] ${row.id} failed (try ${tries}):`, e.message);
      }
    }
    return { saved };
  }

  /** Transcribe one paper's new recordings. Each is saved as it is done. */
  async transcribe({ id, answers }) {
    let saved = 0;
    for (const [questionId, a] of Object.entries(answers || {})) {
      if (!isPending(id, a)) continue;
      const text = await groqService.transcribeAudio({
        audioUrl: audioTrackUrl(a.videoUrl), feature: 'assessment', orgKey: true, prompt: '', language: 'en',
      });
      if (await this._save(id, questionId, a.videoUrl, text)) saved += 1;
    }
    return saved;
  }

  /** Written onto the answer as it is now, and only if it still holds that recording. */
  async _save(id, questionId, videoUrl, text) {
    return sequelize.transaction(async (transaction) => {
      const row = await models.AssessmentSubmission.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      const a = row?.answers?.[questionId];
      if (!isPending(id, a) || a.videoUrl !== videoUrl) return false;
      // A later take still carries the transcript of the one it replaced.
      const { liveCaptions, ...rest } = a;
      const captions = liveCaptions ?? a.transcript;
      const better = isBetter(text, captions);
      await row.update({
        answers: {
          ...row.answers,
          [questionId]: {
            ...rest,
            transcribedFrom: videoUrl,
            ...(better ? { transcript: text.slice(0, 20000), liveCaptions: captions || '' } : { transcript: captions || '' }),
          },
        },
      }, { transaction });
      return better;
    });
  }
}

module.exports = new RecordingTranscriptService();
module.exports.isBetter = isBetter;
