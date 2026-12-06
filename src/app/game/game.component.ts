import { DecimalPipe, NgTemplateOutlet, UpperCasePipe } from '@angular/common';
import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, ViewChild, effect, inject, signal } from '@angular/core';
import { AuthService } from '../core/auth.service';
import { GAME_CONFIG } from '../core/game-config';
import { GameStateService } from '../core/game-state.service';
import { DEFAULT_STATS, RunResult } from '../core/game-types';
import { NarratorService } from '../core/narrator.service';
import { ScoreRow, ScoreService } from '../core/score.service';
import { DOOR_LOCKED, DOOR_OPEN, ENDING, FRAGMENTS, FRAGMENT_TOTAL, RADIO, SIGHTING, STAGE_NAMES, WAKE_THOUGHTS } from '../core/story';
import { SoundtrackService } from '../core/soundtrack.service';
import { SettingsFormComponent } from '../shared/settings-form.component';
import { BackroomsEngine } from './backrooms-engine';
import { HudComponent } from './hud.component';
import { MemoryComponent } from './memory.component';
import { SubtitleComponent } from './subtitle.component';

type Phase = 'loading' | 'ready' | 'playing' | 'paused' | 'dead' | 'won' | 'error';

@Component({
  selector: 'app-game',
  standalone: true,
  imports: [HudComponent, MemoryComponent, SubtitleComponent, SettingsFormComponent, UpperCasePipe, DecimalPipe, NgTemplateOutlet],
  template: `
    <canvas #cv></canvas>

    @if (phase() === 'playing') {
      <app-hud />
      <app-memory />
    }
    <app-subtitle />
    @if (dying()) { <div class="flash"></div> }
    @if (waking()) {
      <div class="wake" [class.short]="introShort()" [class.paused]="phase() === 'paused'">
        <div class="lid top"></div><div class="lid bot"></div><div class="swim"></div>
        @if (!introShort()) {
          <div class="title"><span class="t1">THE BACKROOMS</span><span class="t2">IT REMEMBERS</span>@if (state.subject().name) { <span class="t3">SUBJECT {{ state.subject().name | uppercase }}</span> }</div>
        }
      </div>
    }
    @if (blackout()) { <div class="blackout"></div> }

    @switch (phase()) {
      @case ('loading') {
        <div class="veil"><p class="k">LEVEL 0</p><div class="bar"><b [style.width.%]="progress() * 100"></b></div><p class="s">LOADING</p></div>
      }
      @case ('ready') {
        <div class="veil click" (click)="enter()">
          <p class="k">{{ state.subject().name ? 'SUBJECT ' + (state.subject().name | uppercase) : 'LEVEL 0' }}</p>
          <h2>CLICK TO ENTER</h2>
          <p class="s">WASD move · SHIFT sprint (stamina) · F flashlight · ESC pause</p>
          <p class="s hint">You do not remember how you got here.</p>
        </div>
      }
      @case ('paused') {
        <div class="veil">
          <h2>SIGNAL LOST</h2>
          <div class="panel"><app-settings-form /></div>
          <div class="btns">
            <button (click)="enter()">RESUME</button>
            <button class="dim" (click)="leave()">ABANDON</button>
          </div>
        </div>
      }
      @case ('dead') {
        <div class="veil end dead">
          <h1 class="die">YOU DIED</h1>
          <p class="rem">THE BACKROOMS REMEMBER.</p>
          <ng-container [ngTemplateOutlet]="summary" />
        </div>
      }
      @case ('won') {
        <div class="veil end won">
          <h1 class="attempt">{{ ending }}</h1>
          <div class="after"><ng-container [ngTemplateOutlet]="summary" /></div>
        </div>
      }
      @case ('error') {
        <div class="veil"><h2>THE LEVEL REFUSES YOU</h2><p class="s">{{ error() }}</p>
          <div class="btns"><button (click)="leave()">BACK</button></div></div>
      }
    }

    <ng-template #summary>
      @if (result(); as r) {
        <p class="sum">TIME {{ clock(r.seconds) }} &nbsp;·&nbsp; MEMORIES {{ state.stats().fragments }}/{{ total }} &nbsp;·&nbsp; SCORE {{ r.score | number: '1.0-0' }} &nbsp;·&nbsp; RANK #{{ rank() }}</p>
        <table class="board">
          <tr><th>#</th><th>PLAYER</th><th>SCORE</th><th>TIME</th></tr>
          @for (row of board(); track row.date; let i = $index) {
            <tr [class.me]="row.date === mine()?.date"><td>{{ i + 1 }}</td><td>{{ row.user }}</td><td>{{ row.score | number: '1.0-0' }}</td><td>{{ clock(row.seconds) }}</td></tr>
          }
        </table>
        <div class="btns">
          <button (click)="retry()">TRY AGAIN</button>
          <button class="dim" (click)="leave()">MENU</button>
        </div>
      }
    </ng-template>
  `,
  styles: [`
    :host{position:fixed;inset:0;background:#000;overflow:hidden}
    canvas{width:100%;height:100%;display:block}
    .veil{position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:22px;text-align:center;
      background:radial-gradient(ellipse at center,rgba(0,0,0,.55),rgba(0,0,0,.94));color:#cfc7ae;font-family:'Barlow','Segoe UI',system-ui,sans-serif}
    .click{cursor:pointer}
    .k{margin:0;font-size:12px;letter-spacing:.5em;color:#a3281d;font-weight:600}
    .s{margin:0;font-size:13px;letter-spacing:.2em;color:#9a9480}
    .hint{color:#7a7562;font-style:italic;letter-spacing:.12em}
    h2{margin:0;font:500 34px 'Barlow Condensed','Barlow','Segoe UI',sans-serif;letter-spacing:.3em;color:#efe8d0}
    .bar{width:220px;height:2px;background:#26231b}.bar b{display:block;height:100%;background:#b9ae86;transition:width .2s}
    .panel{width:min(360px,80vw);text-align:left;padding:22px 24px;border:1px solid #2c281f;background:rgba(8,7,5,.8)}
    .btns{display:flex;gap:18px}
    button{background:none;border:1px solid #4a4434;color:#cfc7ae;padding:12px 26px;font:600 13px 'Barlow','Segoe UI',system-ui,sans-serif;letter-spacing:.28em;cursor:pointer;transition:.2s}
    button:hover{border-color:#c4382b;color:#fff;background:rgba(142,28,20,.22)}
    button.dim{color:#7d7765}

    /* ---- death / win ---- */
    .flash{position:fixed;inset:0;pointer-events:none;animation:flash 1.95s ease-in forwards;z-index:5}
    @keyframes flash{
      0%{background:rgba(0,0,0,0)} 12%{background:rgba(190,10,0,.55)} 20%{background:rgba(0,0,0,.2)}
      34%{background:rgba(160,0,0,.5)} 60%{background:rgba(0,0,0,.82)} 100%{background:#000}}
    .end{background:#000;z-index:6;animation:fadein 1.2s ease-out both;gap:16px}
    @keyframes fadein{from{opacity:0}to{opacity:1}}
    /* the wake-up (9 s): black + title, two slow blinks, the eyes open, the world swims into focus */
    .wake{position:fixed;inset:0;pointer-events:none;z-index:4;overflow:hidden}
    .wake.paused,.wake.paused *{animation-play-state:paused !important}
    .lid{position:absolute;left:0;right:0;height:52vh;background:#000;box-shadow:0 0 60px 30px #000}
    .lid.top{top:0;animation:lidT 9s linear forwards}
    .lid.bot{bottom:0;animation:lidB 9s linear forwards}
    @keyframes lidT{0%,34%{transform:translateY(0)}38%{transform:translateY(-5vh)}43%{transform:translateY(0)}49%{transform:translateY(-15vh)}55%{transform:translateY(0)}61%{transform:translateY(-34vh)}72%,100%{transform:translateY(-60vh)}}
    @keyframes lidB{0%,34%{transform:translateY(0)}38%{transform:translateY(5vh)}43%{transform:translateY(0)}49%{transform:translateY(15vh)}55%{transform:translateY(0)}61%{transform:translateY(34vh)}72%,100%{transform:translateY(60vh)}}
    .swim{position:absolute;inset:0;animation:swim 9s ease-out forwards}
    @keyframes swim{0%,36%{backdrop-filter:blur(22px) brightness(.7);background:rgba(0,0,0,.45)}60%{backdrop-filter:blur(12px);background:rgba(0,0,0,.28)}100%{backdrop-filter:blur(0);background:rgba(0,0,0,0)}}
    .title{position:absolute;inset:0;display:grid;place-content:center;justify-items:center;gap:10px;text-align:center;opacity:0;animation:title 3.6s .5s ease-in-out forwards}
    .t1{font:500 clamp(28px,5.5vw,64px) 'Barlow Condensed','Barlow',sans-serif;letter-spacing:.42em;color:#e9e1c6;text-shadow:0 0 30px rgba(230,210,140,.25);padding-left:.42em}
    .t2{font:600 clamp(12px,1.6vw,18px) 'Barlow',sans-serif;letter-spacing:.7em;color:#a3281d;padding-left:.7em}
    .t3{margin-top:26px;font:600 11px 'Barlow',sans-serif;letter-spacing:.45em;color:#6f6a58}
    @keyframes title{0%{opacity:0;transform:scale(1.04)}25%{opacity:1}75%{opacity:1}100%{opacity:0;transform:scale(.98)}}
    .wake.short .lid.top{animation:lidTs 3.4s ease-out forwards}
    .wake.short .lid.bot{animation:lidBs 3.4s ease-out forwards}
    .wake.short .swim{animation:swimS 3.6s ease-out forwards}
    @keyframes lidTs{from{transform:translateY(0)}to{transform:translateY(-60vh)}}
    @keyframes lidBs{from{transform:translateY(0)}to{transform:translateY(60vh)}}
    @keyframes swimS{0%{backdrop-filter:blur(14px)}100%{backdrop-filter:blur(0)}}
    .blackout{position:fixed;inset:0;background:#000;pointer-events:none;z-index:5;animation:fadein 2.2s ease-in both}
    .rem{margin:0;font:500 13px 'Barlow',sans-serif;letter-spacing:.5em;color:#7d1a12;opacity:0;animation:appear 2.4s 2.8s forwards}
    .attempt{margin:0;font:500 clamp(26px,5vw,58px)/1.2 'Barlow Condensed','Barlow',sans-serif;letter-spacing:.3em;color:#e8e0c4;text-shadow:0 0 30px rgba(230,210,140,.3);opacity:0;animation:appear 3.6s 4.2s forwards}
    .after{display:grid;justify-items:center;gap:16px;opacity:0;animation:appear 2.4s 10.5s forwards}
    @keyframes appear{from{opacity:0}to{opacity:1}}
    .die{margin:0;font:600 clamp(48px,9vw,120px)/1 'Barlow Condensed','Barlow',sans-serif;animation:title 2.6s ease-out both,flick 5s 2.6s infinite}
    .die{color:#a01b13;text-shadow:0 0 40px rgba(180,20,10,.55)}
    @keyframes title{from{letter-spacing:.02em;filter:blur(14px);opacity:0}to{letter-spacing:.24em;filter:blur(0);opacity:1}}
    @keyframes flick{0%,92%,100%{opacity:1}93%{opacity:.35}94%{opacity:1}96%{opacity:.5}97%{opacity:1}}
    .sum{margin:6px 0 4px;font:600 15px 'Barlow',sans-serif;letter-spacing:.28em;color:#d8d0b6}
    .board{border-collapse:collapse;min-width:min(440px,86vw);font:500 14px 'Barlow',sans-serif;letter-spacing:.1em;color:#a8a28c}
    .board th{font-weight:600;font-size:11px;letter-spacing:.3em;color:#6f6a58;padding:6px 14px;text-align:left;border-bottom:1px solid #2c281f}
    .board td{padding:6px 14px;text-align:left}
    .board tr.me td{color:#fff;background:rgba(160,27,19,.25)}
  `],
})
export class GameComponent implements AfterViewInit, OnDestroy {
  readonly state = inject(GameStateService);
  private readonly narrator = inject(NarratorService);
  private readonly music = inject(SoundtrackService);
  private readonly scores = inject(ScoreService);
  private readonly auth = inject(AuthService);
  private readonly zone = inject(NgZone);

  @ViewChild('cv', { static: true }) canvas!: ElementRef<HTMLCanvasElement>;
  readonly phase = signal<Phase>('loading');
  readonly progress = signal(0);
  readonly error = signal('');
  readonly dying = signal(false);
  readonly waking = signal(false);
  readonly introShort = signal(false);
  private introDone = false;
  readonly blackout = signal(false);
  readonly total = FRAGMENT_TOTAL;
  readonly ending = ENDING;
  readonly result = signal<RunResult | null>(null);
  readonly mine = signal<ScoreRow | null>(null);
  readonly rank = signal(0);
  readonly board = signal<ScoreRow[]>([]);

  private engine?: BackroomsEngine;
  private runStarted = false;
  private musicStarted = false;
  private seen = new Set<number>();

  constructor() {
    // real-time: any settings change is applied to the running engine immediately
    effect(() => {
      const s = this.state.settings();
      this.engine?.setSettings({ brightness: s.brightness, sensitivity: s.sensitivity, volume: s.volume });
    });
  }

  clock(sec: number): string {
    const t = Math.floor(sec);
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }

  ngAfterViewInit(): void {
    this.narrator.preload();                         // the voices of the first minutes are generated while you read the start screen
    this.zone.runOutsideAngular(() => {
      this.engine = new BackroomsEngine(this.canvas.nativeElement, {
        onProgress: (p) => this.zone.run(() => this.progress.set(p)),
        onStats: (s) => this.zone.run(() => { this.state.stats.set(s); this.narrator.observe(s); this.music.update(s); }),
        onLockChange: (locked) => this.zone.run(() => this.onLock(locked)),
        onDying: () => this.zone.run(() => this.dying.set(true)),
        onRunEnd: (r) => this.zone.run(() => this.onRunEnd(r)),
        onFragment: (order, total) => this.zone.run(() => this.onFragment(order, total)),
        onStage: (stage) => this.zone.run(() => this.onStage(stage)),
        onCreature: (kind) => this.zone.run(() => this.onCreature(kind)),
        onExit: (phase) => this.zone.run(() => this.onExit(phase)),
        canScream: () => !this.narrator.busy(),
      });
      const s = this.state.settings();
      this.engine.setSettings({ brightness: s.brightness, sensitivity: s.sensitivity, volume: s.volume });
      this.engine.setDifficulty(this.state.difficultyMul());
      this.engine.load(GAME_CONFIG.glbUrl, GAME_CONFIG.mapUrl, {
        characters: GAME_CONFIG.characters, hunters: GAME_CONFIG.hunters, watcher: GAME_CONFIG.watcher, screams: GAME_CONFIG.screams,
      }).then(
        () => this.zone.run(() => this.phase.set('ready')),
        (e: unknown) => this.zone.run(() => { this.error.set(String(e)); this.phase.set('error'); }),
      );
    });
  }

  enter(): void { this.engine?.requestLock(); }
  leave(): void { this.state.backToMenu(); }

  retry(): void {
    // after a death the memories you found are kept (the Backrooms remember); after a win everything starts again
    const kept = this.phase() === 'dead' ? this.state.stats() : undefined;
    this.engine?.reset(!!kept);
    this.state.stats.set(kept ? { ...DEFAULT_STATS, fragments: kept.fragments, stage: kept.stage } : { ...DEFAULT_STATS });
    this.dying.set(false);
    this.waking.set(false);
    this.blackout.set(false);
    this.seen.clear();
    this.state.fragment.set(null); this.state.banner.set(null);
    this.result.set(null);
    this.runStarted = false;
    this.phase.set('ready');
  }

  private onLock(locked: boolean): void {
    const p = this.phase();
    if (p === 'dead' || p === 'won') return;
    if (locked) {
      this.phase.set('playing');
      if (!this.runStarted) {
        this.runStarted = true;
        this.narrator.start();
        // the first time: the full 9 s wake-up with your own thoughts; a retry only plays the end of it
        const first = !this.introDone;
        this.introDone = true; this.introShort.set(!first);
        if (first) WAKE_THOUGHTS.forEach((line, i) => this.narrator.say(line, 'self', [4.6, 6.9, 9.3][i], true, { patience: 1200 }));
        const st = this.state.stats();
        if (!first) {                                           // you died and woke up again, with your memories
          if (st.stage > 1) this.narrator.setStage(st.stage);
          if (st.fragments > 0) this.narrator.noteFragment(st.fragments - 1);
          this.narrator.radio(RADIO.retry, 9);
        } else this.narrator.radio(RADIO.opening, 30);          // after a while on the carpet, the radio comes alive
        this.waking.set(true); setTimeout(() => this.waking.set(false), first ? 9300 : 3800);
        if (!this.musicStarted) { this.musicStarted = true; this.music.start(); } else { this.music.setPaused(false); }
      } else { this.narrator.resume(); this.music.setPaused(false); }
    } else if (p === 'playing') {
      this.phase.set('paused');
      this.narrator.pause();
      this.music.setPaused(true);
    }
  }

  // ---- the story ----------------------------------------------------------------------------------
  private onFragment(order: number, total: number): void {
    const f = FRAGMENTS[order];
    this.state.showFragment(order + 1, total, f.title, f.text);
    this.narrator.noteFragment(order);
    this.narrator.memory(f.voice);                                 // you read it out loud, in your own voice (the voice was prepared in advance: it starts at once)
    this.narrator.radio(RADIO.afterFragment[order], 0, 1500);      // and the radio answers a moment after you finish reading
  }

  private onStage(stage: number): void {
    this.narrator.setStage(stage);
    if (stage >= 2) this.state.showBanner(`STAGE ${['', 'I', 'II', 'III', 'IV'][stage]}`, STAGE_NAMES[stage]);
    if (stage === 4) setTimeout(() => this.state.showBanner(DOOR_OPEN, 'THE WAY OUT IS WHERE YOU WOKE UP'), 5600);
  }

  private onCreature(kind: number): void {
    if (this.seen.has(kind) || kind >= SIGHTING.length) return;
    this.seen.add(kind);
    this.narrator.say(SIGHTING[kind], 'whisper', 1.5, true, { maxWait: 3500 }); // who it was: hinted at, never explained
  }

  private onExit(phase: 'locked' | 'sequence' | 'black'): void {
    if (phase === 'locked') this.state.showToast(`${DOOR_LOCKED} · ${this.state.stats().fragments} / ${FRAGMENT_TOTAL}`);
    else if (phase === 'sequence') { this.narrator.hush(); this.narrator.radio(RADIO.final, 0.8); }
    else { this.blackout.set(true); this.music.setPaused(true); }
  }

  private onRunEnd(r: RunResult): void {
    const row = this.scores.add(r);
    this.mine.set(row);
    this.rank.set(this.scores.rankOf(row));
    this.board.set(this.scores.top(8));
    this.result.set(r);
    this.narrator.stop();
    this.music.setPaused(true);
    this.phase.set(r.outcome === 'win' ? 'won' : 'dead');
  }

  ngOnDestroy(): void {
    this.narrator.stop();
    this.music.stop();
    this.engine?.dispose();
  }
}
