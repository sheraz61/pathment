'use client';

import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { currentSpeed, onSpeedChange, setSpeed, SPEEDS } from '@/lib/assessments/playback-speed';

/** A recorded answer, with a playback speed that every other recording follows. */
export function RecordingPlayer({ src, audioOnly }: { src: string; audioOnly: boolean }) {
  const speed = useSyncExternalStore(onSpeedChange, currentSpeed, () => 1);
  const ref = useRef<HTMLAudioElement & HTMLVideoElement>(null);

  // The default too: loading another recording puts the speed back to it.
  useLayoutEffect(() => {
    if (!ref.current) return;
    ref.current.defaultPlaybackRate = speed;
    ref.current.playbackRate = speed;
  }, [speed, src]);

  return (
    <div className="space-y-2">
      {audioOnly
        ? <audio ref={ref} controls preload="metadata" src={src} className="w-full" />
        : <video ref={ref} controls playsInline preload="metadata" src={src} className="max-h-72 w-full rounded-lg bg-black" />}
      <div role="group" aria-label="Playback speed" className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-xs font-medium text-slate-600">Speed</span>
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === speed}
            onClick={() => setSpeed(s)}
            className={`h-8 min-w-10 rounded-lg border px-2 text-xs font-medium tabular-nums ${s === speed
              ? 'border-brand-600 bg-brand-600 text-white'
              : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900'}`}
          >
            {s}x
          </button>
        ))}
      </div>
    </div>
  );
}
