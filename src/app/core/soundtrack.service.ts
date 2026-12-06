import { Injectable, effect, inject } from '@angular/core';
import { GAME_CONFIG } from './game-config';
import { isMuted, sfx } from './sound-debug';
import { GameStateService } from './game-state.service';
import { NarratorService } from './narrator.service';
import { EngineStats } from './game-types';

/**
 * Two-track horror score that reacts to the player's mind:
 *  - "ambient" plays the whole run, slowly muffled as sanity drops
 *  - "thriller" creeps in with falling sanity / darkness, and its pitch drops and drifts
 *    (the lower the sanity, the more it warps) so the player feels mentally unstable
 *  - music ducks while the whisper speaks, and goes dull + quiet when the game is paused
 */
@Injectable({ providedIn: 'root' })
export class SoundtrackService {
  private readonly state = inject(GameStateService);
  private readonly narrator = inject(NarratorService);

  private ctx?: AudioContext;
  private bus?: GainNode;        // master (volume, duck, pause)
  private pauseLp?: BiquadFilterNode;
  private ambLp?: BiquadFilterNode;
  private ambGain?: GainNode;
  private thrGain?: GainNode;
  private amb?: HTMLAudioElement;
  private thr?: HTMLAudioElement;
  private paused = false;
  private watchdog?: ReturnType<typeof setInterval>;
  private t0 = 0;

  constructor() {
    // real-time reaction to the volume slider and to the narrator speaking
    effect(() => {
      this.state.settings().volume;
      this.narrator.speaking();
      this.applyBus();
    });
  }

  start(): void {
    this.stop();
    if (!GAME_CONFIG.musicEnabled) return;
    sfx('music-ambient'); sfx('music-thriller');      // the music loops made the endless weird sound: off (set musicEnabled: true in game-config.ts to try them again)
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.t0 = ctx.currentTime;

    this.bus = ctx.createGain();
    this.bus.gain.value = 0;
    this.pauseLp = ctx.createBiquadFilter(); this.pauseLp.type = 'lowpass'; this.pauseLp.frequency.value = 20000;
    this.bus.connect(this.pauseLp).connect(ctx.destination);

    this.amb = this.makeEl(GAME_CONFIG.musicAmbientUrl);
    this.thr = this.makeEl(GAME_CONFIG.musicThrillerUrl);

    this.ambLp = ctx.createBiquadFilter(); this.ambLp.type = 'lowpass'; this.ambLp.frequency.value = 16000;
    this.ambGain = ctx.createGain(); this.ambGain.gain.value = 0.7;
    this.thrGain = ctx.createGain(); this.thrGain.gain.value = 0;
    ctx.createMediaElementSource(this.amb).connect(this.ambLp).connect(this.ambGain).connect(this.bus);
    ctx.createMediaElementSource(this.thr).connect(this.thrGain).connect(this.bus);

    void ctx.resume();
    void this.amb.play().catch(() => undefined);
    void this.thr.play().catch(() => undefined);
    this.applyBus(2.5); // slow fade-in
    // watchdog: if the browser pauses a track or suspends the audio (tab switch, autoplay rules), start it again
    this.watchdog = setInterval(() => {
      if (this.paused || !this.ctx) return;
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      for (const a of [this.amb, this.thr]) if (a && (a.paused || a.ended)) void a.play().catch(() => undefined);
    }, 4000);
  }

  /** ~5x/s from the game loop. */
  update(s: EngineStats): void {
    const ctx = this.ctx;
    if (!ctx || !this.ambGain || !this.thrGain || !this.ambLp || !this.amb || !this.thr) return;
    const now = ctx.currentTime;
    const insanity = Math.min(1, Math.max(0, (100 - s.sanity) / 100));
    const h = Math.min(1, Math.max(0, (insanity - 0.1) / 0.8));        // 0 = calm, 1 = losing it
    const dark = !s.inLight && !(s.flashlight && s.battery > 0) ? 0.14 : 0;
    const creep = s.stage >= 3 ? (s.stage - 2) * 0.08 : 0;            // the thriller track only joins in from stage 3: before that the music is the ambience alone

    const bed = s.inLight ? 1 : 0.75;                                    // a little quieter in the dark, never gone
    // the music is not a wall of sound that never stops: 80 s of it, then 70 s of nothing, fading in and out (danger always brings it back)
    const env = 1;                                                       // the music never stops now: it only gets quieter in the dark
    const on = this.state.settings().music ? 1 : 0;
    const ambOn = isMuted('music-ambient') ? 0 : 1, thrOn = isMuted('music-thriller') ? 0 : 1;
    this.ambGain.gain.setTargetAtTime((0.62 - 0.24 * h) * bed * Math.max(env, s.danger * 0.8) * on * ambOn, now, 2.2);
    this.thrGain.gain.setTargetAtTime(Math.min(1, creep + 0.85 * h + dark + 0.6 * s.danger) * on * thrOn * Math.max(0.25, env), now, s.danger > 0.3 ? 0.5 : 1.5);
    this.ambLp.frequency.setTargetAtTime(16000 - 13500 * h, now, 1.5);  // world gets muffled and claustrophobic

    // pitch drop + drift on both tracks, stronger the lower the sanity
        this.thr.playbackRate = 1;
    this.amb.playbackRate = 1;
  }

  setPaused(p: boolean): void {
    this.paused = p;
    this.applyBus();
    if (this.ctx && this.pauseLp) this.pauseLp.frequency.setTargetAtTime(p ? 700 : 20000, this.ctx.currentTime, 0.15);
  }

  stop(): void {
    if (this.watchdog) { clearInterval(this.watchdog); this.watchdog = undefined; }
    const ctx = this.ctx, bus = this.bus, amb = this.amb, thr = this.thr;
    this.ctx = this.bus = this.amb = this.thr = this.ambGain = this.thrGain = this.ambLp = this.pauseLp = undefined;
    this.paused = false;
    if (!ctx) return;
    if (bus) bus.gain.setTargetAtTime(0, ctx.currentTime, 0.4);
    setTimeout(() => { amb?.pause(); thr?.pause(); void ctx.close(); }, 1600);
  }

  // ------------------------------------------------------------------ helpers
  private makeEl(url: string): HTMLAudioElement {
    const a = new Audio(url);
    a.loop = true;
    a.preload = 'auto';
    a.preservesPitch = false; // so playbackRate really bends the pitch
    const any = a as unknown as Record<string, boolean>;
    any['mozPreservesPitch'] = false; any['webkitPreservesPitch'] = false;
    return a;
  }

  private applyBus(fadeSeconds = 0.3): void {
    if (!this.ctx || !this.bus) return;
    const vol = this.state.settings().volume;
    const duck = this.narrator.speaking() ? 0.28 : 1;                  // the voice always comes first
    const target = vol * 0.55 * duck * (this.paused ? 0.35 : 1);
    this.bus.gain.setTargetAtTime(target, this.ctx.currentTime, fadeSeconds / 3);
  }
}
