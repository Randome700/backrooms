import { DecimalPipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { FRAGMENT_TOTAL, STAGE_NAMES } from '../core/story';
import { GameStateService } from '../core/game-state.service';

@Component({
  selector: 'app-hud',
  standalone: true,
  imports: [DecimalPipe],
  template: `
    <div class="top">
      <span class="lbl">MEMORIES</span>
      <span class="time" [class.full]="s().fragments >= total">{{ s().fragments }} / {{ total }}</span>
      <span class="lbl stage">STAGE {{ roman() }} · {{ stageName() }}</span>
      <span class="score">SCORE {{ s().score | number: '1.0-0' }}</span>
      @if (s().senseKind > 0) {
        <span class="sense" [class.hot]="s().sense < 15" [style.opacity]="senseOpacity()">
          <i class="arrow" [style.transform]="'rotate(' + arrow() + 'deg)'"></i>{{ s().senseKind === 2 ? 'EXIT' : 'MEMORY' }} · {{ band() }}
        </span>
      }
    </div>
    @if (state.toast(); as t) { <div class="toast">{{ t.text }}</div> }
    @if (state.banner(); as b) { <div class="banner" [attr.data-id]="b.id"><b>{{ b.text }}</b>@if (b.sub) { <i>{{ b.sub }}</i> }</div> }
    <div class="hud">
      <div class="row"><span>LAMP</span><i><b [style.width.%]="s().battery" [class.low]="s().battery < 20"></b></i></div>
      <div class="row"><span>STAM</span><i><b class="stam" [style.width.%]="s().stamina" [class.low]="s().stamina < 25"></b></i></div>
      <div class="row"><span>MIND</span><i><b class="mind" [style.width.%]="s().sanity" [class.low]="s().sanity < 35"></b></i></div>
    </div>
  `,
  styles: [`
    .top{position:fixed;top:22px;left:50%;transform:translateX(-50%);display:grid;justify-items:center;gap:6px;pointer-events:none;user-select:none;
      font-family:'Barlow','Segoe UI',system-ui,sans-serif;text-shadow:0 0 10px #000}
    .lbl{font:600 11px 'Barlow',sans-serif;letter-spacing:.5em;color:#8d8772}
    .time{font:500 34px 'Barlow Condensed','Barlow',sans-serif;letter-spacing:.12em;color:#f0e9d2}
    .time.full{color:#e8d9a0;text-shadow:0 0 18px rgba(230,200,120,.45)}
    .stage{color:#6f6a58;letter-spacing:.34em}
    .sense{display:flex;align-items:center;gap:10px;margin-top:6px;font:600 11px 'Barlow',sans-serif;letter-spacing:.34em;color:#cdbf8a;transition:opacity .6s}
    .sense.hot{color:#f0e2a8;animation:pulse 1s steps(2) infinite}
    .arrow{display:block;width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-bottom:13px solid currentColor;transition:transform .5s ease-out}
    .score{font:600 12px 'Barlow',sans-serif;letter-spacing:.3em;color:#a8a28c}
    .hud{position:fixed;left:28px;bottom:26px;font:600 12px/1 'Barlow','Segoe UI',system-ui,sans-serif;letter-spacing:.24em;color:#b0aa94;opacity:.85;pointer-events:none;user-select:none}
    .row{display:flex;align-items:center;gap:14px;margin-bottom:9px}
    .row span{width:44px}
    i{display:block;width:120px;height:2px;background:#26231b}
    b{display:block;height:100%;background:#bdb28a;transition:width .3s linear}
    b.mind{background:#7f9078}
    b.stam{background:#b9a46a}
    b.low{background:#8e1c14;animation:pulse 1s steps(2) infinite}
    .toast{position:fixed;left:50%;bottom:22vh;transform:translateX(-50%);font:600 14px 'Barlow',sans-serif;letter-spacing:.3em;color:#f0e9d2;text-shadow:0 0 12px #000;animation:toast 2.2s ease-out forwards;pointer-events:none}
    @keyframes toast{0%{opacity:0;transform:translate(-50%,8px)}12%{opacity:1;transform:translate(-50%,0)}80%{opacity:1}100%{opacity:0}}
    .banner{position:fixed;left:50%;top:30vh;transform:translateX(-50%);text-align:center;pointer-events:none;user-select:none;display:grid;gap:10px;animation:banner 5.2s ease-in-out forwards}
    .banner b{font:500 clamp(26px,4vw,46px) 'Barlow Condensed','Barlow',sans-serif;letter-spacing:.36em;color:#efe8d0;text-shadow:0 0 24px #000,0 0 6px #000}
    .banner i{font:500 13px 'Barlow',sans-serif;letter-spacing:.34em;color:#a3281d;font-style:normal;text-shadow:0 0 10px #000}
    @keyframes banner{0%{opacity:0;letter-spacing:.2em}18%{opacity:1}78%{opacity:1}100%{opacity:0}}
    @keyframes pulse{50%{opacity:.3}}
  `],
})
export class HudComponent {
  readonly state = inject(GameStateService);
  readonly s = this.state.stats;
  readonly total = FRAGMENT_TOTAL;
  readonly stageName = computed(() => STAGE_NAMES[this.s().stage] ?? '');
  /** direction to the nearest memory / the exit, in 45 degree steps: a hint, never an exact line */
  readonly arrow = computed(() => Math.round((-this.s().senseRel * 180) / Math.PI / 45) * 45);
  readonly band = computed(() => { const d = this.s().sense; return (d < 15 ? 'VERY CLOSE' : d < 40 ? 'CLOSE' : d < 100 ? 'NEAR' : 'FAR') + ' · ' + Math.max(5, Math.round(d / 10) * 10) + ' M'; });
  readonly senseOpacity = computed(() => { const d = this.s().sense; return d < 40 ? 1 : d < 100 ? 0.8 : 0.6; });
  readonly roman = computed(() => ['', 'I', 'II', 'III', 'IV'][this.s().stage] ?? '');
}
