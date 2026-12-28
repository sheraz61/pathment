/** How fast a reviewer listens to recorded answers. One choice, kept in this browser. */
export const SPEEDS = [1, 1.5, 2, 3, 4, 5] as const;

const KEY = 'review.playbackSpeed';
const listeners = new Set<() => void>();
let speed: number | null = null;

export const cleanSpeed = (value: unknown): number => SPEEDS.find((s) => s === Number(value)) ?? 1;

export function currentSpeed(): number {
  if (speed === null) {
    try { speed = cleanSpeed(window.localStorage.getItem(KEY)); } catch { speed = 1; }
  }
  return speed;
}

export function setSpeed(next: number) {
  speed = cleanSpeed(next);
  try { window.localStorage.setItem(KEY, String(speed)); } catch { /* private window: this visit only */ }
  listeners.forEach((notify) => notify());
}

export function onSpeedChange(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
