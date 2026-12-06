import * as THREE from 'three';
import { Creature } from './monsters';
import { NavGrid } from './nav';

/* ───────────────────────── monster tuning ───────────────────────── */
export const D = {
  MAX_CRAWLERS: 3,
  BASE_SPEED: 3.0,                // m/s: a little faster than the player's walk (3.0); only sprinting (5.4, limited by stamina) outruns it
  CATCH_DIST: 1.0,                // bigger creatures, a little more reach
  WATCHER_FROM: 40,               // seconds: watchers start showing up (from stage 2 on)
  STAGE_SPEED: [1, 1, 1.0, 1.03, 1.08], // creatures get faster as the story advances (index = stage)
};

/**
 * One slot per creature, in the order of the `hunters` list (The Forgotten, The Lost, The Previous Self).
 * A creature is enabled from its story stage, hunts for `life` seconds, sinks back into the floor, rests for `gap`
 * seconds and comes back: the player always gets moments of silence. In stage 4 everything is quicker and longer.
 */
const SLOTS = [
  { from: 1, first: 60, life: [45, 60], gap: [40, 60] },   // The Forgotten  - the first one trapped here
  { from: 2, first: 18, life: [40, 55], gap: [50, 70] },   // The Lost       - lost its identity
  { from: 3, first: 12, life: [45, 60], gap: [45, 65] },   // The Previous Self
] as const;

export interface DirectorEnv {
  scene: THREE.Scene;
  nav: NavGrid;
  fixtures: { x: number; z: number }[];
  live: number[];                                  // indices of fixtures that are not dead
  fixtureOn: (i: number) => boolean;
  los: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => boolean; // true = nothing in the way
  audio?: { ctx: AudioContext; master: GainNode; noise: AudioBuffer };
  rng: () => number;
  hunter: (kind: number) => Creature;              // kind = index in the hunters list (0,1,2)
  watcher: () => Creature;
  screamAt?: (x: number, z: number) => void;       // positional scream (spots you / lunges)
  stepAt?: (x: number, z: number, heavy: boolean) => void; // its footsteps
  onSight?: (kind: number) => void;                // a creature noticed the player for the first time
}
export interface PlayerState { px: number; pz: number; yaw: number; flashlightOn: boolean; difficulty: number; runSeconds: number; sanity: number; stage: number }
export interface Entity { x: number; z: number; creature: Creature }
export interface DirectorOut { danger: number; caught: Entity | null; drain: number }

interface Voice { panner: PannerNode; gain: GainNode; stop(): void }
interface Crawler extends Entity {
  yaw: number; sink: number; fading: boolean; lunge: number; lungeT: number;
  los: boolean; losT: number; lit: boolean; litT: number; voice?: Voice; speed: number; stepAcc: number; shrieked: boolean; kind: number;
}
interface Watcher extends Entity { yaw: number; age: number; stare: number; los: boolean; losT: number }

const wrap = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

export class MonsterDirector {
  private crawlers: Crawler[] = [];
  private watcher?: Watcher;
  private slots = SLOTS.map(() => ({ c: undefined as Crawler | undefined, timer: -1, life: 0 }));
  private lastStage = 1;
  private floodT = 0;
  private watchCheckT = 6;
  private watchCooldown = 0;
  private screamCd = 6;

  constructor(private env: DirectorEnv) {}

  // ------------------------------------------------------------------ main update
  update(dt: number, p: PlayerState): DirectorOut {
    const out: DirectorOut = { danger: 0, caught: null, drain: 0 };
    const env = this.env;
    this.screamCd -= dt;
    this.setListener(p);

    // pathfinding field: a new flood every 0.5 s, a few thousand cells per frame (never a hitch)
    const nav = this.env.nav;
    nav.advance(6000);
    this.floodT -= dt;
    if (this.crawlers.length && !nav.flooding && this.floodT <= 0) {
      this.floodT = 0.5;
      const src = nav.nearestFree(p.px, p.pz);
      nav.beginFlood(src, this.crawlers.map((c) => nav.cellOf(c.x, c.z)));
    }

    // story slots: spawn / retire the creatures
    const rnd = (r: readonly number[]) => r[0] + env.rng() * (r[1] - r[0]);
    const late = p.stage >= 4;
    if (p.stage >= 4 && this.lastStage < 4 && p.runSeconds > 15) {   // the exit just opened: whoever is resting comes back soon
      this.slots.forEach((sl, k) => { if (!sl.c) sl.timer = 5 + k * 4; });
    }
    this.lastStage = p.stage;
    this.slots.forEach((sl, k) => {
      const cfg = SLOTS[k];
      if (p.stage < cfg.from) return;
      if (sl.c) {
        sl.life -= dt;
        if (sl.life <= 0) sl.c.fading = true;
        return;
      }
      if (sl.timer < 0) sl.timer = cfg.first + (p.stage > 1 ? 25 : 0);   // after a death the memories are kept: a calm half minute before the next hunter
      sl.timer -= dt;
      if (sl.timer > 0) return;
      const live = this.crawlers.filter((c) => !c.fading).length;
      const c = live < D.MAX_CRAWLERS ? this.spawnCrawler(p, k) : undefined;
      if (c) { sl.c = c; sl.life = rnd(cfg.life) * (late ? 1.15 : 1); } else sl.timer = 3;
    });

    for (let i = this.crawlers.length - 1; i >= 0; i--) {
      const c = this.crawlers[i];
      const r = this.updateCrawler(c, dt, p);
      if (c.sink > 0.75) {
        const sl = this.slots[c.kind];
        if (sl.c === c) { sl.c = undefined; const g = SLOTS[c.kind].gap; sl.timer = (g[0] + env.rng() * (g[1] - g[0])) * (late ? 0.6 : 1); }
        this.removeCrawler(c); this.crawlers.splice(i, 1); continue;
      }
      out.danger = Math.max(out.danger, r.danger);
      if (!c.fading && r.caught) out.caught = c;
    }

    this.updateWatcher(dt, p, out);
    return out;
  }

  reset(): void {
    this.crawlers.forEach((c) => this.removeCrawler(c));
    this.crawlers = [];
    if (this.watcher) this.removeWatcher();
    this.slots.forEach((sl) => { sl.c = undefined; sl.timer = -1; sl.life = 0; }); this.lastStage = 1; this.floodT = 0; this.watchCheckT = 6; this.watchCooldown = 0; this.screamCd = 6;
  }

  /** fade the creature voices out (death / win). */
  silence(): void { this.crawlers.forEach((c) => c.voice?.stop()); }

  dispose(): void { this.reset(); }

  // ------------------------------------------------------------------ crawlers (haunted women)
  private spawnCrawler(p: PlayerState, kind: number): Crawler | undefined {
    const { env } = this, nav = env.nav;
    nav.flood(nav.nearestFree(p.px, p.pz)); // blocking, but only once per appearance
    const pick = (minPath: number, maxPath: number, minEuclid: number, needHidden: boolean): number[] => {
      const res: number[] = [];
      env.fixtures.forEach((f, i) => {
        const d = nav.distAt(nav.cellOf(f.x, f.z)) * nav.cell;
        if (d < minPath || d > maxPath) return;
        if (Math.hypot(f.x - p.px, f.z - p.pz) < minEuclid) return;
        if (needHidden && env.los(p.px, 1.6, p.pz, f.x, 1.0, f.z)) return;
        res.push(i);
      });
      return res;
    };
    let cand = pick(28, 60, 20, true);
    if (!cand.length) cand = pick(18, 90, 14, false);
    if (!cand.length) return undefined;
    const f = env.fixtures[cand[Math.floor(env.rng() * cand.length)]];
    const creature = env.hunter(kind);
    creature.root.position.set(f.x, 0, f.z);
    env.scene.add(creature.root);
    const c: Crawler = {
      x: f.x, z: f.z, creature, yaw: 0, sink: 0, fading: false, lunge: 0, lungeT: 4 + env.rng() * 3,
      los: false, losT: 0, lit: false, litT: 0, speed: 0, stepAcc: 0, shrieked: false, kind, voice: this.makeVoice(),
    };
    this.crawlers.push(c);
    return c;
  }

  private updateCrawler(c: Crawler, dt: number, p: PlayerState): { danger: number; caught: boolean } {
    const { env } = this, nav = env.nav;
    const dxp = p.px - c.x, dzp = p.pz - c.z, dist = Math.hypot(dxp, dzp) || 0.001;

    c.losT -= dt;
    if (c.losT <= 0) { c.losT = 0.25 + env.rng() * 0.1; c.los = env.los(c.x, 0.8, c.z, p.px, 1.4, p.pz); }
    c.litT -= dt;
    if (c.litT <= 0) {
      c.litT = 0.2; c.lit = false;
      for (const i of env.live) { const f = env.fixtures[i]; if ((f.x - c.x) ** 2 + (f.z - c.z) ** 2 < 12 && env.fixtureOn(i)) { c.lit = true; break; } }
    }

    // how it reacts to the player
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const lookDot = (fx * (c.x - p.px) + fz * (c.z - p.pz)) / dist;
    const seen = c.los && lookDot > 0.6 && dist < 40;
    let sp = D.BASE_SPEED * (0.8 + 0.25 * p.difficulty);
    sp *= D.STAGE_SPEED[Math.min(4, Math.max(1, p.stage))];   // the story makes them quicker
    sp *= seen ? 0.62 : 1.12;                                  // creeps a little faster when you are not looking
    if (seen && p.flashlightOn && dist < 22) sp *= 0.55;       // the flashlight beam slows it
    if (c.lit) sp *= 0.6;                                      // working lights hurt it
    c.lungeT -= dt;
    if (c.lungeT <= 0 && dist < 16 && !seen) {
      c.lunge = 0.6; c.lungeT = 4.5 + env.rng() * 3.5;
      if (this.screamCd <= 0 && dist < 18 && env.rng() < 0.75) { env.screamAt?.(c.x, c.z); this.screamCd = 9 + env.rng() * 7; }
    }
    if (c.lunge > 0) { c.lunge -= dt; sp *= 1.35; }
    if (c.fading) sp = 0;

    // it screams the first time it sees you
    if (!c.shrieked && !c.fading && c.los && dist < 26) { c.shrieked = true; env.screamAt?.(c.x, c.z); this.screamCd = Math.max(this.screamCd, 7); env.onSight?.(c.kind); }
    let moved = 0;
    if (!c.fading) {
      let tx = p.px, tz = p.pz;
      if (!(dist < 7 && c.los) && nav.hasField) {
        let cur = nav.cellOf(c.x, c.z);
        if (!nav.isFree(cur)) cur = nav.nearestFree(c.x, c.z);
        const nx = nav.nextToward(cur);
        if (nx !== cur && nx >= 0) { tx = nav.centerX(nx); tz = nav.centerZ(nx); }
      }
      const ddx = tx - c.x, ddz = tz - c.z, dl = Math.hypot(ddx, ddz) || 1;
      const step = sp * dt;
      c.x += (ddx / dl) * step; c.z += (ddz / dl) * step;
      moved = step;
      c.yaw += wrap(Math.atan2(ddx, ddz) - c.yaw) * Math.min(1, dt * 7);
    } else {
      c.sink += dt * 0.28;                                     // it sinks back into the floor
    }
    c.stepAcc += moved;
    if (c.stepAcc > 0.95) { c.stepAcc = 0; env.stepAt?.(c.x, c.z, sp > 3.2); }
    c.speed += (moved / Math.max(dt, 1e-3) - c.speed) * Math.min(1, dt * 6);
    c.creature.root.position.set(c.x, -c.sink, c.z);
    c.creature.root.rotation.y = c.yaw;
    c.creature.update(performance.now() / 1000, c.speed, Math.max(0, 1 - dist / 20));

    if (c.voice) {
      const pn = c.voice.panner;
      if (pn.positionX) { pn.positionX.value = c.x; pn.positionY.value = 0.6; pn.positionZ.value = c.z; } else pn.setPosition(c.x, 0.6, c.z);
      const g = c.fading ? 0 : c.lunge > 0 ? 1.3 : (c.los || dist < 14) ? 0.65 : 0.15;   // a far creature you cannot see is almost silent
      c.voice.gain.gain.setTargetAtTime(g, this.env.audio!.ctx.currentTime, 0.15);
    }
    const danger = c.fading ? 0 : Math.min(1, Math.max(0, 1 - (dist - 1.5) / 20)) * (c.los ? 1 : 0.65);
    return { danger, caught: dist < D.CATCH_DIST };
  }

  private removeCrawler(c: Crawler): void {
    c.voice?.stop();
    this.env.scene.remove(c.creature.root);
    c.creature.dispose();
  }

  // ------------------------------------------------------------------ the watcher (hallucination)
  private updateWatcher(dt: number, p: PlayerState, out: DirectorOut): void {
    const { env } = this;
    if (!this.watcher) {
      this.watchCooldown -= dt;
      this.watchCheckT -= dt;
      if (this.watchCheckT <= 0 && this.watchCooldown <= 0 && p.stage >= 2 && p.runSeconds > D.WATCHER_FROM) {
        this.watchCheckT = 3;
        if (env.rng() < 0.22 + 0.5 * (1 - p.sanity / 100)) this.spawnWatcher(p);
      }
      return;
    }
    const w = this.watcher;
    w.age += dt;
    const dxp = p.px - w.x, dzp = p.pz - w.z, dist = Math.hypot(dxp, dzp) || 0.001;
    w.losT -= dt;
    if (w.losT <= 0) { w.losT = 0.3; w.los = env.los(p.px, 1.6, p.pz, w.x, 1.6, w.z); }
    const lookDot = (-Math.sin(p.yaw) * (w.x - p.px) + -Math.cos(p.yaw) * (w.z - p.pz)) / dist;
    const staring = w.los && lookDot > 0.93 && dist < 36;
    w.stare = staring ? w.stare + dt : Math.max(0, w.stare - dt * 0.5);
    if (staring) out.drain = 1.4;                                 // looking at it costs sanity
    w.yaw += wrap(Math.atan2(dxp, dzp) - w.yaw) * Math.min(1, dt * 3);
    w.creature.root.position.set(w.x, 0, w.z);
    w.creature.root.rotation.y = w.yaw;
    w.creature.update(performance.now() / 1000, 0, 0);
    const maxAge = p.sanity < 30 ? 16 : 11;
    if (w.stare > 1.6 || dist < 7 || w.age > maxAge) { this.removeWatcher(); this.watchCooldown = 14 + env.rng() * 12; }
  }

  private spawnWatcher(p: PlayerState): void {
    const { env } = this;
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const cands: number[] = [];
    env.fixtures.forEach((f, i) => {
      const d = Math.hypot(f.x - p.px, f.z - p.pz);
      if (d < 14 || d > 32) return;
      if ((fx * (f.x - p.px) + fz * (f.z - p.pz)) / d < 0.79) return;      // roughly in front of the player
      if (!env.los(p.px, 1.6, p.pz, f.x, 1.6, f.z)) return;
      cands.push(i);
    });
    if (!cands.length) { this.watchCheckT = 1.5; return; }
    const f = env.fixtures[cands[Math.floor(env.rng() * cands.length)]];
    const creature = env.watcher();
    creature.root.position.set(f.x, 0, f.z);
    env.scene.add(creature.root);
    this.watcher = { x: f.x, z: f.z, creature, yaw: 0, age: 0, stare: 0, los: true, losT: 0 };
  }

  private removeWatcher(): void {
    if (!this.watcher) return;
    this.env.scene.remove(this.watcher.creature.root);
    this.watcher.creature.dispose();
    this.watcher = undefined;
  }

  // ------------------------------------------------------------------ positional audio
  private setListener(p: PlayerState): void {
    const a = this.env.audio; if (!a) return;
    const l = a.ctx.listener, fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    if (l.positionX) {
      l.positionX.value = p.px; l.positionY.value = 1.65; l.positionZ.value = p.pz;
      l.forwardX.value = fx; l.forwardY.value = 0; l.forwardZ.value = fz;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else { l.setPosition(p.px, 1.65, p.pz); l.setOrientation(fx, 0, fz, 0, 1, 0); }
  }

  /** The creatures used to carry a constant synthetic hiss + moan. It was a nonstop background noise, so it is gone: footsteps and screams carry them. */
  private makeVoice(): Voice | undefined { return undefined; }
}
