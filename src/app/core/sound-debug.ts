/**
 * SOUND DEBUG: every sound the game makes passes through sfx(label). The overlay (game/sound-debug.component.ts) lists what just played and lets
 * you mute each family with the number keys, to find which one is the unwanted sound. Plain objects (no signals): the engine runs outside Angular.
 */
export const SOUND_LABELS = ['wake', 'heartbeat', 'monster-step', 'monster-scream', 'far-scream', 'death-scream', 'radio', 'music-ambient', 'music-thriller'] as const;
export const BUILD = 'BUILD 12';

export const mutedSounds = new Set<string>();
export const soundLog: { label: string; at: number; n: number }[] = [];
export let muteAll = false;
export const setMuteAll = (v: boolean): void => { muteAll = v; };

/** returns false when this family of sounds is muted (the caller must then stay silent) */
export function sfx(label: string): boolean {
  if (muteAll || mutedSounds.has(label)) return false;
  const now = performance.now(), last = soundLog[soundLog.length - 1];
  if (last && last.label === label && now - last.at < 2500) { last.n++; last.at = now; } else { soundLog.push({ label, at: now, n: 1 }); if (soundLog.length > 40) soundLog.shift(); }
  return true;
}

/** silent test without logging (used every frame by the music) */
export const isMuted = (label: string): boolean => muteAll || mutedSounds.has(label);
