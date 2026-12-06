import { Component, inject } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { GameStateService } from '../core/game-state.service';
import { GameSettings } from '../core/game-types';

/** Reactive form: every change is pushed live to the game (light, volume, sensitivity, voice...). */
@Component({
  selector: 'app-settings-form',
  standalone: true,
  imports: [ReactiveFormsModule],
  template: `
    <form [formGroup]="form" class="f">
      <label>BRIGHTNESS <output>{{ pct(form.value.brightness) }}</output>
        <input type="range" formControlName="brightness" min="0" max="1" step="0.01" /></label>
      <label>VOLUME <output>{{ pct(form.value.volume) }}</output>
        <input type="range" formControlName="volume" min="0" max="1" step="0.01" /></label>
      <label>MOUSE <output>{{ form.value.sensitivity }}×</output>
        <input type="range" formControlName="sensitivity" min="0.3" max="2" step="0.05" /></label>
      <label class="chk"><input type="checkbox" formControlName="voice" /> WHISPERING VOICE</label>
      <label class="chk"><input type="checkbox" formControlName="subtitles" /> SUBTITLES</label>
    </form>
  `,
  styles: [`
    .f{display:grid;gap:18px;font:500 13px/1.2 'Barlow','Segoe UI',system-ui,sans-serif;letter-spacing:.16em;color:#c9c3ae}
    label{display:grid;gap:8px}
    output{float:right;color:#8d8772}
    input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:2px;background:#3a352a;outline:none}
    input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:10px;height:18px;background:#b9ae86;border:0;cursor:pointer}
    input[type=range]::-moz-range-thumb{width:10px;height:18px;background:#b9ae86;border:0;border-radius:0}
    .chk{display:flex;gap:12px;align-items:center;cursor:pointer}
    input[type=checkbox]{accent-color:#8e1c14;width:14px;height:14px}
      `],
})
export class SettingsFormComponent {
  private readonly state = inject(GameStateService);
  readonly form = inject(FormBuilder).nonNullable.group({ ...this.state.settings() });

  constructor() {
    this.form.valueChanges.subscribe((v) => this.state.patchSettings(v as Partial<GameSettings>));
  }
  pct(v?: number): string { return Math.round((v ?? 0) * 100) + '%'; }
}
