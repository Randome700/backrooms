import { Injectable, inject, signal } from '@angular/core';
import { Subscription, firstValueFrom, timer } from 'rxjs';
import { GAME_CONFIG } from './game-config';
import { sfx } from './sound-debug';
import { GameStateService } from './game-state.service';
import { FRAGMENTS, RADIO, REACTIVE, SIGHTING, WAKE_THOUGHTS, WHISPERS } from './story';

type Kind = 'dark' | 'battery' | 'sanity' | 'monster';
type Who = 'radio' | 'whisper' | 'memory' | 'self';
interface Item { text: string; audio: AudioBuffer | null }
interface Job { text: string; shown: string; who: Who; at: number; audio: Promise<AudioBuffer | null>; subtitle: boolean; gap: number; maxWait?: number; patience?: number }

const sleep = (ms: number) => firstValueFrom(timer(ms));
const WHISPER_GAP: Record<number, [number, number]> = { 2: [45, 70], 3: [35, 55], 4: [25, 40] }; // seconds of silence between whispers, by story stage

/**
 * The voices of the game (all the words are written in story.ts):
 *  - RADIO   the mysterious voice: scripted transmissions, through a band-pass "radio" filter with static
 *  - MEMORY  the player's own voice reading a memory fragment
 *  - WHISPER rare lines from the place itself, by story stage (stage 1 is silent on purpose) + reactions to the dark, the lamp, the mind, danger
 * Voice = Gemini TTS played through a reverb chain, falling back to the browser voice. Subtitles are revealed word by word.
 */
@Injectable({ providedIn: 'root' })
export class NarratorService {
  private readonly state = inject(GameStateService);

  readonly text = signal('');
  readonly visible = signal(false);
  /** who is talking right now: shown in front of the subtitle. */
  readonly who = signal<'RADIO' | 'YOU' | '???' | ''>('');
  /** true while a voice note is being played (the soundtrack ducks under it). */
  readonly speaking = signal(false);

  private cache = new Map<string, Promise<AudioBuffer | null>>();   // every voice line that was generated (or is being generated)
  private wanted: { line: string; who: Who }[] = [];              // lines to prepare in the background before the story needs them
  private draining = false;
  private upcoming?: string;                                        // the next whisper, chosen in advance so that it is ready
  private upcomingReact: Partial<Record<Kind, string>> = {};
  private runId = 0;
  private paused = false;
  private clock = 0;                     // game time in seconds (does not run while paused)
  private queue: Job[] = [];
  private nextKind: Kind | null = null;
  private reactReady = 0;
  private whisperAt = 0;
  private lastSpoke = 0;
  private lastFragment = 0;
  private hints = 0;
  private flags = { battery: false, sanity: false, dark: false };
  private darkSince = 0;
  private lastMonsterLine = -100;
  private recent: string[] = [];
  private stage = 1;
  private reveal?: Subscription;

  private ctx?: AudioContext;
  private wet?: GainNode;
  private chainIn?: AudioNode;
  private radioIn?: AudioNode;
  private master?: GainNode;
  private noise?: AudioBuffer;
  private currentSrc?: AudioBufferSourceNode;
  private stopStatic?: () => void;                                 // the radio hiss that is running right now: it must die with the round
  private blocked = new Map<string, number>();
  private strikes = new Map<string, number>();
  private warned = new Set<string>();

  // ------------------------------------------------------------------ public API
  start(): void {
    this.stop();
    const id = ++this.runId;
    this.flags = { battery: false, sanity: false, dark: false };
    this.recent = []; this.queue = []; this.nextKind = null; this.hints = 0; this.stage = 1;
    this.clock = 0; this.lastSpoke = 0; this.lastFragment = 0; this.reactReady = 40; this.whisperAt = 0; this.lastMonsterLine = -100;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.getVoices();   // wakes up the browser voice list
    this.upcoming = undefined; this.upcomingReact = {};
    this.preload();
    void this.loop(id);
  }

  stop(): void {
    this.runId++;
    this.paused = false;
    this.queue = [];
    this.reveal?.unsubscribe();
    try { this.currentSrc?.stop(); } catch { /* already stopped */ }
    this.currentSrc = undefined;
    this.stopStatic?.(); this.stopStatic = undefined;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.visible.set(false);
    this.text.set('');
    this.who.set('');
    this.speaking.set(false);
  }

  pause(): void {
    this.paused = true;
    void this.ctx?.suspend();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.pause();
  }

  resume(): void {
    this.paused = false;
    void this.ctx?.resume();
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.resume();
  }

  /** removes the acting directions ("[hushed]") that are only meant for the voice */
  private plain(t: string): string { return t.replace(/\[[^\]]*\]\s*/g, '').replace(/\s{2,}/g, ' ').trim(); }
  private fill(t: string): string { return t.replace(/\{name\}/g, this.state.subject().name || 'stranger'); }

  /**
   * A scripted line. `delay` = seconds of game time before it is played.
   * `gap` = ms of silence just before it (after the previous voice); `maxWait` = if the voice is not ready after that many ms the line is
   * dropped (a reaction that comes late is worse than none); `patience` = how long to wait for the voice before using the plain browser voice.
   */
  say(text: string, who: Who, delay = 0, subtitle = true, opts: { gap?: number; maxWait?: number; patience?: number } = {}): void {
    const line = this.fill(text);
    const s = this.state.settings();
    const audio = s.voice && GAME_CONFIG.useAiVoice ? this.fetchVoice(line, who) : Promise.resolve(null);   // already generated? then it is instant
    this.queue.push({ text: line, shown: this.plain(line), who, at: this.clock + delay, audio, subtitle, gap: opts.gap ?? 0, maxWait: opts.maxWait, patience: opts.patience });
    if (who !== 'memory') this.recent = [...this.recent.slice(-5), this.plain(line)];
  }

  radio(text: string, delay = 0, gap = 0): void { this.say(text, 'radio', delay, true, { gap }); }

  /** true while a voice is speaking or about to: other sounds (the far screams) wait for silence */
  busy(): boolean { return this.speaking() || this.queue.some((j) => j.at - this.clock < 8); }

  // ------------------------------------------------------------------ voice preparation (this is what removes the delay)
  private fetchVoice(line: string, who: Who): Promise<AudioBuffer | null> {
    const key = who + '|' + line;
    let p = this.cache.get(key);
    if (!p) {
      p = this.generateVoice(line, who).then((b) => { if (!b) this.cache.delete(key); return b; });
      this.cache.set(key, p);
    }
    return p;
  }

  /** generate a line in the background, so that it is already waiting when the story needs it */
  private plan(text: string, who: Who): void {
    const line = this.fill(text), s = this.state.settings();
    if (!s.voice || !GAME_CONFIG.useAiVoice || this.cache.has(who + '|' + line) || this.wanted.some((w) => w.line === line && w.who === who)) return;
    this.wanted.push({ line, who });
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.wanted.length) {
        const w = this.wanted.shift()!;
        const buf = await this.fetchVoice(w.line, w.who);
        if (!buf) {
          const wait = (this.blocked.get('groq') ?? 0) - Date.now();
          if (wait > 1e11) { this.wanted = []; break; }                            // key refused: stop trying
          if (wait > 0) { this.wanted.unshift(w); await sleep(Math.min(wait, 60_000) + 500); continue; }   // rate limit: wait it out, then go on
        }
        await sleep(3500);                                                          // gentle pace: the free quota is a few requests per minute
      }
    } finally { this.draining = false; }
  }

  /** called when the game screen opens and when a run starts: prepares what the first minutes need, in the order they are needed */
  preload(): void {
    WAKE_THOUGHTS.forEach((t) => this.plan(t, 'self'));
    this.plan(RADIO.opening, 'radio');
    this.plan(FRAGMENTS[0].voice, 'memory'); this.plan(RADIO.afterFragment[0], 'radio');
    this.plan(SIGHTING[0], 'whisper');
    for (const k of ['monster', 'dark'] as const) this.prepareReaction(k);
    this.plan(RADIO.hint, 'radio');
  }

  private prepareReaction(kind: Kind): void {
    const line = this.pick(REACTIVE[kind] as readonly string[]);
    this.upcomingReact[kind] = line;
    this.plan(line, 'whisper');
  }

  /** a memory fragment was found: its text is shown on the paper, the voice just reads it. */
  memory(text: string): void { this.say(text, 'memory', 0, false); }

  setStage(stage: number): void {
    this.stage = stage;
    this.whisperAt = this.clock + 25;    // the next whisper never comes right after the news
    if (stage >= 2) this.plan(SIGHTING[Math.min(2, stage - 1)], 'whisper');
    if (stage >= 2 && stage <= 4) { this.upcoming = this.pick(WHISPERS[stage as 2 | 3 | 4]); this.plan(this.upcoming, 'whisper'); }
  }

  /** the final scene: forget everything that was waiting to be said. */
  hush(): void { this.queue = []; this.nextKind = null; }

  /** a memory was found: prepare the next memory and the radio's answer to it */
  noteFragment(order: number): void {
    this.lastFragment = this.clock; this.hints = 0;
    if (order + 1 < FRAGMENTS.length) { this.plan(FRAGMENTS[order + 1].voice, 'memory'); this.plan(RADIO.afterFragment[order + 1], 'radio'); }
    if (order === 2) { this.plan(RADIO.final, 'radio'); this.plan(RADIO.hintExit, 'radio'); }
  }

  /** Called ~5x/s by the game: queues a reactive whisper for the next quiet moment. */
  observe(s: { battery: number; sanity: number; seconds: number; inLight: boolean; flashlight: boolean; danger?: number }): void {
    if ((s.danger ?? 0) > 0.55 && s.seconds - this.lastMonsterLine > 40) { this.lastMonsterLine = s.seconds; this.nextKind = 'monster'; return; }
    if (s.battery < 20 && !this.flags.battery) { this.flags.battery = true; this.nextKind = 'battery'; return; }
    if (s.sanity < 35 && !this.flags.sanity) { this.flags.sanity = true; this.nextKind = 'sanity'; return; }
    if (!s.inLight && !s.flashlight) {
      this.darkSince = this.darkSince || s.seconds;
      if (s.seconds - this.darkSince > 6 && !this.flags.dark) { this.flags.dark = true; this.nextKind = 'dark'; }
    } else {
      this.darkSince = 0;
      this.flags.dark = false;
    }
  }

  // ------------------------------------------------------------------ main loop
  private async loop(id: number): Promise<void> {
    while (id === this.runId) {
      await sleep(100);
      if (id !== this.runId) return;
      if (this.paused) continue;
      this.clock += 0.1;
      const now = this.clock;

      const due = this.queue.findIndex((j) => j.at <= now);
      if (due >= 0) {
        const [job] = this.queue.splice(due, 1);
        const t0 = performance.now();
        await this.speak(job, id);
        this.clock += (performance.now() - t0) / 1000; this.lastSpoke = this.clock;
        continue;
      }
      if (this.queue.length || now - this.lastSpoke < 10) continue;       // something is about to be said / just was: stay quiet

      // nobody has found a note for a long time: the radio nudges the player
      if (now > 80 && now - this.lastFragment > (this.stage < 4 ? 90 : 120) + this.hints * 80) {
        this.hints++; this.lastFragment = now;
        this.radio(this.stage < 4 ? RADIO.hint : RADIO.hintExit);
        continue;
      }
      if (this.nextKind && now >= this.reactReady) {
        const kind = this.nextKind; this.nextKind = null; this.reactReady = now + 35;
        const line = this.upcomingReact[kind] ?? this.pick(REACTIVE[kind] as readonly string[]);
        this.prepareReaction(kind);                                                        // the next one of this kind is made ready right away
        this.say(line, 'whisper', 0, true, { maxWait: 2500 });                              // only if it is ready: never a late reaction
        continue;
      }
      const gap = WHISPER_GAP[this.stage];
      if (gap && now >= this.whisperAt) {
        this.whisperAt = now + gap[0] + Math.random() * (gap[1] - gap[0]);
        const line = this.upcoming ?? this.pick(WHISPERS[this.stage as 2 | 3 | 4]);
        this.upcoming = this.pick(WHISPERS[this.stage as 2 | 3 | 4]); this.plan(this.upcoming, 'whisper');   // chosen and prepared in advance
        this.say(line, 'whisper', 0, true, { maxWait: 4000 });
      }
    }
  }

  private pick(pool: readonly string[]): string {
    const fresh = pool.filter((l) => !this.recent.some((r) => r === l.replace(/\{name\}/g, this.state.subject().name || 'stranger')));
    const list = fresh.length ? fresh : pool;
    return list[Math.floor(Math.random() * list.length)];
  }

  private async speak(job: Job, id: number): Promise<void> {
    const audio = await Promise.race([job.audio, sleep(job.maxWait ?? job.patience ?? (job.who === 'radio' ? 25000 : 12000)).then(() => null)]);
    if (id !== this.runId) return;
    if (!audio && job.maxWait !== undefined && GAME_CONFIG.useAiVoice && (this.blocked.get('groq') ?? 0) <= Date.now()) return;            // a reaction that is late is worse than none (it stays prepared for next time)
    while (this.paused && id === this.runId) await sleep(100);
    if (id !== this.runId) return;
    if (job.gap) { await sleep(job.gap); if (id !== this.runId) return; }
    await this.play({ text: job.shown, audio }, id, job);
  }

  // ------------------------------------------------------------------ Gemini TTS (whisper)
  private groqStrikes = 0;

  /** Groq text-to-speech (Orpheus). A request accepts 200 characters at most, so a long line is cut at sentence ends and joined again.
   *  Only the FIRST [direction] of a line is sent (tags in the middle of a request can make the model stop early), and every request is
   *  spaced out so the free quota is not burnt (a rate limit = no voice at all). */
  private async generateVoice(text: string, who: Who): Promise<AudioBuffer | null> {
    if (!GAME_CONFIG.groqApiKey) return null;
    const v = GAME_CONFIG.voices[who];
    const first = /^\s*\[([^\]]*)\]/.exec(text);
    const dir = [first?.[1]?.trim(), v.direction].filter(Boolean).join(', ');
    const tag = dir ? `[${dir}] ` : '';
    const clean = text.replace(/\[[^\]]*\]\s*/g, '').replace(/\s{2,}/g, ' ').trim();
    const parts: AudioBuffer[] = [];
    for (const piece of this.chunks(clean, 198 - tag.length)) {
      const buf = await this.speech(v.voice, tag + piece);
      if (!buf) return null;
      parts.push(buf);
    }
    return parts.length > 1 ? this.join(parts) : parts[0] ?? null;
  }

  private chunks(text: string, max: number): string[] {
    const out: string[] = [];
    let cur = '';
    for (const s of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) {
      if ((cur + s).trim().length <= max) { cur += s; continue; }
      if (cur.trim()) out.push(cur.trim());
      let rest = s.trim();
      while (rest.length > max) {                                  // a single very long sentence: cut it at a space
        const cut = rest.lastIndexOf(' ', max);
        out.push(rest.slice(0, cut > 40 ? cut : max).trim());
        rest = rest.slice(cut > 40 ? cut : max).trim();
      }
      cur = rest + ' ';
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  /** cuts the silence the voice model leaves before and after the words: a good part of the felt delay */
  private trim(b: AudioBuffer): AudioBuffer {
    const d = b.getChannelData(0), sr = b.sampleRate, thr = 0.004;
    let a = 0, z = d.length - 1;
    while (a < z && Math.abs(d[a]) < thr) a++;
    while (z > a && Math.abs(d[z]) < thr) z--;
    a = Math.max(0, a - Math.floor(sr * 0.05)); z = Math.min(d.length - 1, z + Math.floor(sr * 0.35));
    if (a < sr * 0.06 && z > d.length - sr * 0.25) return b;
    const out = this.audioCtx().createBuffer(b.numberOfChannels, z - a + 1, sr);
    for (let c = 0; c < b.numberOfChannels; c++) out.copyToChannel(b.getChannelData(c).subarray(a, z + 1), c);
    return out;
  }

  private join(parts: AudioBuffer[]): AudioBuffer {
    const ctx = this.audioCtx(), gap = Math.floor(parts[0].sampleRate * 0.22);   // a natural breath between two sentences
    const out = ctx.createBuffer(1, parts.reduce((n, p) => n + p.length, 0) + gap * (parts.length - 1), parts[0].sampleRate);
    const data = out.getChannelData(0);
    let at = 0;
    for (const p of parts) { data.set(p.getChannelData(0), at); at += p.length + gap; }
    return out;
  }

  private shownProblems = new Set<string>();
  /** the AI voice is refused: say why on screen once, so it is not a silent mystery */
  private voiceProblem(msg: string): void {
    const key = msg.slice(0, 40);
    if (this.shownProblems.has(key)) return;
    this.shownProblems.add(key);
    this.who.set(''); this.text.set(msg); this.visible.set(true);
    setTimeout(() => { if (!this.speaking() && this.text() === msg) this.visible.set(false); }, 9000);
  }

  private speechChain: Promise<unknown> = Promise.resolve();
  private speech(voice: string, input: string): Promise<AudioBuffer | null> {
    const run = this.speechChain.then(async () => { const r = await this.speechNow(voice, input); await sleep(1200); return r; });
    this.speechChain = run.catch(() => null);
    return run;
  }

  private async speechNow(voice: string, input: string): Promise<AudioBuffer | null> {
    if ((this.blocked.get('groq') ?? 0) > Date.now()) return null;
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 25_000);
    try {
      const res = await fetch('https://api.groq.com/openai/v1/audio/speech', {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GAME_CONFIG.groqApiKey}` },
        body: JSON.stringify({ model: GAME_CONFIG.groqModel, voice, input, response_format: 'wav' }),
      });
      if (res.ok) {
        this.groqStrikes = 0;
        return this.trim(await this.audioCtx().decodeAudioData(await res.arrayBuffer()));
      }
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      console.warn(`[narrator] Groq voice -> HTTP ${res.status} ${detail}`);
      this.voiceProblem(`VOICE OFFLINE (Groq HTTP ${res.status}): ${detail.replace(/\s+/g, ' ').slice(0, 110)}`);
      if (res.status === 429) {                                    // rate limit: obey Retry-After, else pause 20 s, then 2 min, then 10 min
        const told = Number(res.headers.get('retry-after'));
        this.blocked.set('groq', Date.now() + (told > 0 && told < 600 ? told * 1000 : [20_000, 120_000, 600_000][Math.min(this.groqStrikes, 2)]));
        this.groqStrikes++;
      } else this.blocked.set('groq', Date.now() + ([401, 403, 404].includes(res.status) ? 1e12 : 60_000));   // bad key / model not allowed: stop asking
    } catch (e) {
      console.warn('[narrator] Groq voice failed', e);
      this.voiceProblem('VOICE OFFLINE: cannot reach Groq (network)');
      this.blocked.set('groq', Date.now() + 30_000);
    } finally {
      clearTimeout(timeout);
    }
    return null;
  }

  // ------------------------------------------------------------------ playback + subtitles
  private audioCtx(): AudioContext {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 140;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
    hp.connect(lp);
    const dry = ctx.createGain(); dry.gain.value = 0.85;
    const conv = ctx.createConvolver(); conv.buffer = this.impulse(ctx, 2.2);
    this.wet = ctx.createGain(); this.wet.gain.value = 0.38;
    lp.connect(dry).connect(this.master);
    lp.connect(conv).connect(this.wet).connect(this.master);
    this.chainIn = hp;

    // the radio: narrow band, a touch of grit, no room echo
    const rhp = ctx.createBiquadFilter(); rhp.type = 'highpass'; rhp.frequency.value = 420;
    const rlp = ctx.createBiquadFilter(); rlp.type = 'lowpass'; rlp.frequency.value = 3100;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = (i / 255) * 2 - 1; curve[i] = Math.tanh(x * 2.6) * 0.85; }
    shaper.curve = curve;
    const rg = ctx.createGain(); rg.gain.value = 1.05;
    rhp.connect(rlp).connect(shaper).connect(rg).connect(this.master);
    this.radioIn = rhp;

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    return ctx;
  }

  /** radio static: `seconds` of hiss with random crackle. Returns a stop() so it can run under the voice. */
  private radioStatic(seconds: number, level: number): () => void {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master || !this.noise) return () => undefined;
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 0.5;
    const g = ctx.createGain(); const t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(level, t + 0.05);
    for (let x = 0.08; x < seconds; x += 0.04 + Math.random() * 0.09) g.gain.setValueAtTime(level * (0.35 + Math.random() * 0.9), t + x);   // crackle
    g.gain.setValueAtTime(level * 0.5, t + Math.max(0.1, seconds - 0.08)); g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    src.connect(bp).connect(g).connect(master); src.start(t, Math.random()); src.stop(t + seconds + 0.05);
    return () => { try { g.gain.cancelScheduledValues(ctx.currentTime); g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.05); src.stop(ctx.currentTime + 0.3); } catch { /* done */ } };
  }

  private impulse(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    return buf;
  }

  private async play(item: Item, id: number, job: Job): Promise<void> {
    const st = this.state.settings();
    const radio = job.who === 'radio';
    this.reveal?.unsubscribe();
    this.text.set('');
    this.who.set(radio ? 'RADIO' : job.who === 'self' ? 'YOU' : '???');
    this.visible.set(job.subtitle);   // text is the only voice now: always shown
    const words = item.text.split(' ');
    this.speaking.set(!!item.audio);
    const ctx = this.audioCtx();
    let stopHiss: () => void = () => undefined;
    if (radio && sfx('radio')) {                                         // the radio clicks on, hisses under the voice, clicks off
      await ctx.resume();
      this.master!.gain.value = Math.min(2.2, st.volume * 1.7);
      stopHiss = this.radioStatic(item.audio ? 60 : 0.45, 0.05 * Math.min(1.5, st.volume * 1.4));   // no voice: just the click of the radio
      this.stopStatic = stopHiss;
      await sleep(380);
      if (id !== this.runId) { stopHiss(); return; }
    }

    const revealOver = (durationMs: number) => {
      const step = Math.max(180, (durationMs * 0.9) / words.length);
      let n = 0;
      this.reveal = timer(0, step).subscribe(() => {
        n = Math.min(words.length, n + 1);
        this.text.set(words.slice(0, n).join(' '));
        if (n >= words.length) this.reveal?.unsubscribe();
      });
    };

    if (item.audio && this.ctx && this.master && this.chainIn) {
      await this.ctx.resume();
      const rate = radio ? 1 : 0.98;    // natural pace: the performance is in the voice, not in a slowed-down recording
      this.master.gain.value = Math.min(2.2, st.volume * 1.7);
      const src = this.ctx.createBufferSource();
      src.buffer = item.audio;
      src.playbackRate.value = rate;
      if (radio && this.radioIn) {                          // glitchy radio: the signal drops out here and there
        const gate = this.ctx.createGain(); gate.connect(this.radioIn); src.connect(gate);
        const t0 = this.ctx.currentTime;
        for (let x = 0.6 + Math.random(); x < item.audio.duration / rate; x += 0.7 + Math.random() * 1.6) {
          const d = 0.07 + Math.random() * 0.12;
          gate.gain.setValueAtTime(1, t0 + x); gate.gain.linearRampToValueAtTime(0.08, t0 + x + 0.012);
          gate.gain.setValueAtTime(0.08, t0 + x + d); gate.gain.linearRampToValueAtTime(1, t0 + x + d + 0.03);
        }
      } else src.connect(this.chainIn);
      this.currentSrc = src;
      const durMs = (item.audio.duration / rate) * 1000;
      revealOver(durMs);
      await new Promise<void>((resolve) => { src.onended = () => resolve(); src.start(); setTimeout(resolve, durMs + 4000); });
    } else if (GAME_CONFIG.browserVoice && st.voice && typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
      await this.browserVoice(item.text, words, revealOver, job.who);
    } else {
      revealOver(words.length * 330);
      await sleep(words.length * 330);
    }

    this.speaking.set(false);
    if (radio) { stopHiss(); if (id === this.runId) { this.radioStatic(0.55, 0.09); } }   // the click and the burst when the transmission ends
    if (id !== this.runId) return;
    this.reveal?.unsubscribe();
    this.text.set(item.text);
    await sleep(job.subtitle ? 3200 : 400);
    if (id === this.runId) this.visible.set(false);
  }

  /** Fallback voice: best English voice the browser has, quiet and low (Edge "Natural" voices sound best). */
  /** the browser loads its voice list late: wait for it (up to 2.5 s) instead of concluding there is no voice */
  private englishVoices(): Promise<SpeechSynthesisVoice[]> {
    const en = () => speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'));
    return new Promise((resolve) => {
      if (en().length) { resolve(en()); return; }
      const done = () => { speechSynthesis.removeEventListener('voiceschanged', done); resolve(en()); };
      speechSynthesis.addEventListener('voiceschanged', done);
      setTimeout(done, 2500);
    });
  }

  private async browserVoice(text: string, words: string[], revealOver: (ms: number) => void, who: Who): Promise<void> {
    const voices = await this.englishVoices();
    if (!voices.length) { revealOver(words.length * 450); await sleep(words.length * 450 + 300); return; }   // no English voice installed: subtitles only, never a French accent
    return new Promise<void>((resolve) => {
      const pick =
        voices.find((v) => /natural/i.test(v.name) && /aria|jenny|sonia|libby|michelle|ana|female/i.test(v.name)) ??
        voices.find((v) => /aria|jenny|sonia|libby|michelle|zira|hazel|susan|samantha|karen|serena|female/i.test(v.name)) ??
        voices.find((v) => /natural/i.test(v.name)) ??
        voices[0];
      const u = new SpeechSynthesisUtterance(text);
      u.lang = pick?.lang ?? 'en-US';
      if (pick) u.voice = pick;
      u.pitch = who === 'radio' ? 1.15 : who === 'self' ? 1.1 : who === 'memory' ? 1.0 : 0.95;   // the radio is a plain tired voice, the whispers are lower
      u.rate = who === 'radio' ? 0.88 : who === 'self' ? 0.78 : who === 'memory' ? 0.8 : 0.74;
      u.volume = Math.min(1, this.state.settings().volume * (who === 'radio' ? 0.8 : 0.6));
      let done = false;
      const end = () => { if (!done) { done = true; resolve(); } };
      revealOver(words.length * 560);
      u.onend = end; u.onerror = end;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
      setTimeout(end, words.length * 800 + 4000);
    });
  }
}
