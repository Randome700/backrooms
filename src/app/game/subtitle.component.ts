import { Component, inject } from '@angular/core';
import { NarratorService } from '../core/narrator.service';

/** The story is told in text: big, high-contrast, in an eerie old-book face. */
@Component({
  selector: 'app-subtitle',
  standalone: true,
  template: `
    @if (narrator.visible()) {
      <div class="sub" aria-live="polite">
        <span class="who" [class.radio]="narrator.who() === 'RADIO'" [class.you]="narrator.who() === 'YOU'">{{ narrator.who() || '???' }}</span>
        <p [class.radio]="narrator.who() === 'RADIO'" [class.you]="narrator.who() === 'YOU'">{{ narrator.text() }}</p>
      </div>
    }
  `,
  styles: [`
    .sub{position:fixed;left:28px;bottom:112px;width:min(520px,60vw);text-align:left;pointer-events:none;animation:in .5s ease-out}
    .who{display:block;font:400 13px 'Special Elite','Courier New',monospace;letter-spacing:.35em;color:#d3261a;margin-bottom:4px;text-shadow:0 0 6px #000,0 1px 2px #000}
    .who.radio{color:#e6c35a}
    .who.you{color:#b8d2de}
    p{margin:0;font:400 22px/1.4 'Special Elite','Courier New',monospace;letter-spacing:.02em;min-height:1.4em;color:#f2ecd8;
      text-shadow:0 0 3px #000,0 0 8px #000,0 2px 3px #000}
    p.radio{color:#fff0c0}
    p.you{color:#e6f1f8}
    @keyframes in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
  `],
})
export class SubtitleComponent {
  readonly narrator = inject(NarratorService);
}
