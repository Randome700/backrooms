import { Component, inject } from '@angular/core';
import { GameStateService } from './core/game-state.service';
import { GameComponent } from './game/game.component';
import { MenuComponent } from './menu/menu.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [MenuComponent, GameComponent],
  template: `
    @if (state.screen() === 'menu') {
      <app-menu />
    } @else {
      <app-game />
    }
  `,
})
export class AppComponent {
  readonly state = inject(GameStateService);
}
