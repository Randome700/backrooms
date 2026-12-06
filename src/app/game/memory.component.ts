import { Component, inject } from '@angular/core';
import { GameStateService, fragmentHoldMs } from '../core/game-state.service';

/** The memory fragment you just picked up: a few small lines of text near the bottom of the view, nothing around them. */
@Component({
  selector: 'app-memory',
  standalone: true,
  template: `
    @if (state.fragment(); as f) {
      <p class="note" [attr.data-id]="f.id" [style.--out-delay]="outDelay(f.text)" aria-live="polite">{{ f.text }}</p>
    }
  `,
  styles: [`
    .note{position:fixed;left:28px;bottom:250px;width:min(520px,60vw);margin:0;text-align:left;pointer-events:none;user-select:none;
      font:400 20px/1.45 'Special Elite','Courier New',monospace;letter-spacing:.02em;color:#e9dfba;
      text-shadow:0 0 3px #000,0 0 8px #000,0 2px 3px #000;animation:note .2s ease-out both,noteOut .3s ease-in var(--out-delay,4s) forwards}
    @keyframes note{from{opacity:0}to{opacity:1}}
    @keyframes noteOut{from{opacity:1}to{opacity:0}}
  `],
})
export class MemoryComponent {
  readonly state = inject(GameStateService);
  /** quick fade in, and a quick fade out that ends exactly when the text is removed */
  outDelay(text: string): string { return `${(fragmentHoldMs(text) - 300) / 1000}s`; }
}
