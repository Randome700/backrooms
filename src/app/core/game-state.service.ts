import { Injectable, computed, effect, signal } from '@angular/core';
import {
  DEFAULT_SETTINGS, DEFAULT_STATS, Difficulty, EngineStats, GameSettings, Subject,
} from './game-types';

/** how long a memory text stays on screen (ms): just enough to read it, about as long as the voice takes */
export const fragmentHoldMs = (text: string): number => Math.min(7000, 2500 + text.length * 45);

export type Screen = 'menu' | 'game';
const KEY = 'backrooms.settings.v2';

@Injectable({ providedIn: 'root' })
export class GameStateService {
  readonly screen = signal<Screen>('menu');
  readonly settings = signal<GameSettings>(this.load());
  readonly subject = signal<Subject>({ name: '', difficulty: 'uneasy' });
  readonly stats = signal<EngineStats>({ ...DEFAULT_STATS });
  /** short message shown on the HUD. */
  readonly toast = signal<{ text: string; id: number } | null>(null);
  private toastId = 0;
  showToast(text: string): void {
    const id = ++this.toastId;
    this.toast.set({ text, id });
    setTimeout(() => { if (this.toast()?.id === id) this.toast.set(null); }, 2200);
  }

  /** big centred message (story stage changes, the exit opening...). */
  readonly banner = signal<{ text: string; sub?: string; id: number } | null>(null);
  private bannerId = 0;
  showBanner(text: string, sub?: string): void {
    const id = ++this.bannerId;
    this.banner.set({ text, sub, id });
    setTimeout(() => { if (this.banner()?.id === id) this.banner.set(null); }, 5200);
  }

  /** the memory fragment being read (shown as a few small lines of text for a few seconds). */
  readonly fragment = signal<{ n: number; total: number; title: string; text: string; id: number } | null>(null);
  private fragId = 0;
  showFragment(n: number, total: number, title: string, text: string): void {
    const id = ++this.fragId;
    this.fragment.set({ n, total, title, text, id });
    setTimeout(() => { if (this.fragment()?.id === id) this.fragment.set(null); }, fragmentHoldMs(text));
  }

  readonly difficultyMul = computed(() => {
    const table: Record<Difficulty, number> = { calm: 0.6, uneasy: 1, nightmare: 1.7 };
    return table[this.subject().difficulty];
  });

  constructor() {
    effect(() => {
      const s = this.settings();
      try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
    });
  }

  patchSettings(p: Partial<GameSettings>): void {
    this.settings.update((s) => ({ ...s, ...p }));
  }

  startGame(subject: Subject): void {
    this.subject.set(subject);
    this.stats.set({ ...DEFAULT_STATS });
    this.screen.set('game');
  }

  backToMenu(): void {
    this.screen.set('menu');
  }

  private load(): GameSettings {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch { /* ignore */ }
    return { ...DEFAULT_SETTINGS };
  }
}
