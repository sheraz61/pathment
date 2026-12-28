/**
 * recordingTranscriptWorker — writes the transcript of assessment recordings a
 * minute or two after they are submitted (recordingTranscriptService).
 *
 * Two servers may do the same recording at once; the second finds it done and
 * writes nothing, so the only cost is one extra transcription.
 */
const POLL_MS = Number(process.env.RECORDING_TRANSCRIPT_WORKER_POLL_MS) || 60 * 1000;

let timer = null;
let running = false;

async function tick() {
  if (running) return; // never overlap ticks
  running = true;
  try {
    const service = require('../services/recordingTranscriptService');
    await require('../utils/workspaceExecution').forEachWorkspace(() => service.tick());
  } catch (err) {
    console.error('[recording-transcript-worker] tick error:', err?.message);
  } finally {
    running = false;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(tick, POLL_MS);
  if (timer.unref) timer.unref();
  console.log(`✓ Recording transcript worker started (poll ${POLL_MS}ms)`);
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { start, stop, tick };
