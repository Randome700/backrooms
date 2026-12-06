import { AfterViewInit, Component, ElementRef, NgZone, OnDestroy, ViewChild, inject, signal } from '@angular/core';
import { GAME_CONFIG } from '../core/game-config';
import { GameStateService } from '../core/game-state.service';
import { BackroomsEngine } from '../game/backrooms-engine';

/** Live picture of the real in-game map behind the menu (slow camera drift down a lit corridor). */
@Component({
  selector: 'app-backdrop',
  standalone: true,
  template: `<canvas #cv [class.on]="ready()"></canvas>`,
  styles: [`
    :host{position:absolute;inset:0;background:#000}
    canvas{width:100%;height:100%;display:block;opacity:0;transition:opacity 2.2s ease}
    canvas.on{opacity:1}
  `],
})
export class BackdropComponent implements AfterViewInit, OnDestroy {
  private readonly zone = inject(NgZone);
  private readonly state = inject(GameStateService);
  @ViewChild('cv', { static: true }) canvas!: ElementRef<HTMLCanvasElement>;
  readonly ready = signal(false);
  private engine?: BackroomsEngine;

  ngAfterViewInit(): void {
    this.zone.runOutsideAngular(() => {
      const noop = () => undefined;
      this.engine = new BackroomsEngine(this.canvas.nativeElement, { onStats: noop, onLockChange: noop, onProgress: noop });
      const s = this.state.settings();
      this.engine.setSettings({ brightness: s.brightness, sensitivity: s.sensitivity, volume: 0 });
      this.engine.load(GAME_CONFIG.glbUrl, GAME_CONFIG.mapUrl).then(
        () => { this.engine?.attract(); this.zone.run(() => this.ready.set(true)); },
        () => undefined, // the menu still works on a black background
      );
    });
  }

  ngOnDestroy(): void { this.engine?.dispose(); }
}
