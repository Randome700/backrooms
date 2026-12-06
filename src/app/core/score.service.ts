import { Injectable, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { RunResult } from './game-types';

export interface ScoreRow { user: string; score: number; seconds: number; outcome: 'dead' | 'win'; date: number }
const KEY = 'backrooms.scores.v1';

/** Per-account leaderboard, stored in this browser (localStorage). */
@Injectable({ providedIn: 'root' })
export class ScoreService {
  private readonly auth = inject(AuthService);
  readonly rows = signal<ScoreRow[]>(this.load());

  add(r: RunResult): ScoreRow {
    const row: ScoreRow = { user: this.auth.user() ?? 'Guest', score: r.score, seconds: Math.floor(r.seconds), outcome: r.outcome, date: Date.now() };
    const all = [...this.rows(), row].sort((a, b) => b.score - a.score).slice(0, 100);
    this.rows.set(all);
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private mode */ }
    return row;
  }

  top(n: number): ScoreRow[] { return this.rows().slice(0, n); }
  rankOf(row: ScoreRow): number { return this.rows().findIndex((x) => x.date === row.date) + 1; }
  bestOf(user: string): number { return Math.max(0, ...this.rows().filter((r) => r.user === user).map((r) => r.score)); }

  private load(): ScoreRow[] {
    try { return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as ScoreRow[]).sort((a, b) => b.score - a.score); } catch { return []; }
  }
}
