import { Injectable, signal } from '@angular/core';
import { SUPABASE_KEY, SUPABASE_URL } from './supabase-config';

export interface AuthResult { ok: boolean; error?: string; needsConfirm?: boolean; unconfirmed?: boolean }

interface Session { access: string; refresh: string; exp: number; email: string }
const KEY = 'backrooms.sb.session.v1';

/**
 * Supabase Auth over plain HTTP (no extra package): sign up with email verification, log in, log out.
 * Only the session tokens are kept in this browser (so a refresh keeps you logged in); no profile, no table, nothing else is stored.
 * The name shown in the game is the part of the email before the @.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private session: Session | null = this.read();
  /** the name of the logged-in player (null = nobody) */
  readonly user = signal<string | null>(this.session ? this.nameOf(this.session.email) : null);

  constructor() {
    if (this.session && this.session.exp < Date.now() / 1000 + 30) void this.refresh();   // an old session: renew it quietly
  }

  get configured(): boolean { return !SUPABASE_URL.includes('YOUR-PROJECT-REF'); }

  async signUp(email: string, password: string): Promise<AuthResult> {
    if (!this.configured) return { ok: false, error: 'Supabase URL is not set yet (src/app/core/supabase-config.ts).' };
    const r = await this.call(`/auth/v1/signup?redirect_to=${encodeURIComponent(window.location.origin)}`, { email, password });
    if (!r.ok) return { ok: false, error: this.message(r.body) };
    const b = r.body as { access_token?: string; identities?: unknown[] };
    if (b.access_token) { this.store(b as unknown as TokenBody, email); return { ok: true }; }                    // email confirmation is switched off in Supabase
    if (Array.isArray(b.identities) && b.identities.length === 0) return { ok: false, error: 'That email is already registered. Log in instead.' };
    return { ok: true, needsConfirm: true };                                                                       // a verification email was sent
  }

  async logIn(email: string, password: string): Promise<AuthResult> {
    if (!this.configured) return { ok: false, error: 'Supabase URL is not set yet (src/app/core/supabase-config.ts).' };
    const r = await this.call('/auth/v1/token?grant_type=password', { email, password });
    if (!r.ok) {
      const code = this.code(r.body);
      return { ok: false, unconfirmed: code === 'email_not_confirmed', error: this.message(r.body) };
    }
    this.store(r.body as TokenBody, email);
    return { ok: true };
  }

  /** sends the verification email again */
  async resend(email: string): Promise<AuthResult> {
    const r = await this.call('/auth/v1/resend', { type: 'signup', email, options: { emailRedirectTo: window.location.origin } });
    return r.ok ? { ok: true } : { ok: false, error: this.message(r.body) };
  }

  logOut(): void {
    const s = this.session;
    this.clear();
    if (s) void fetch(`${SUPABASE_URL}/auth/v1/logout`, { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${s.access}` } }).catch(() => undefined);
  }

  // ---------------------------------------------------------------- internals
  private async refresh(): Promise<void> {
    const s = this.session;
    if (!s) return;
    const r = await this.call('/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh });
    if (r.ok) this.store(r.body as TokenBody, s.email); else if (r.status >= 400 && r.status < 500) this.clear();
  }

  private async call(path: string, body: unknown): Promise<{ ok: boolean; status: number; body: unknown }> {
    try {
      const res = await fetch(SUPABASE_URL + path, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY }, body: JSON.stringify(body) });
      return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
    } catch {
      return { ok: false, status: 0, body: { msg: 'Cannot reach Supabase. Check the internet connection and the Project URL.' } };
    }
  }

  private code(b: unknown): string { const o = b as { error_code?: string; code?: string | number }; return String(o.error_code ?? o.code ?? ''); }

  private message(b: unknown): string {
    const o = b as { msg?: string; message?: string; error_description?: string };
    switch (this.code(b)) {
      case 'invalid_credentials': return 'Wrong email or password.';
      case 'email_not_confirmed': return 'Your email is not verified yet. Open the link we sent you.';
      case 'user_already_exists': case 'email_exists': return 'That email is already registered. Log in instead.';
      case 'weak_password': return 'Password too weak: use at least 6 characters.';
      case 'over_email_send_rate_limit': case 'over_request_rate_limit': return 'Too many tries. Wait a minute and try again.';
      case 'validation_failed': return 'Enter a valid email and password.';
      default: return o.msg ?? o.message ?? o.error_description ?? 'Something went wrong. Try again.';
    }
  }

  private store(t: TokenBody, email: string): void {
    this.session = { access: t.access_token, refresh: t.refresh_token, exp: t.expires_at ?? Math.floor(Date.now() / 1000) + (t.expires_in ?? 3600), email: (t.user?.email ?? email).toLowerCase() };
    try { localStorage.setItem(KEY, JSON.stringify(this.session)); } catch { /* private mode */ }
    this.user.set(this.nameOf(this.session.email));
  }

  private clear(): void {
    this.session = null;
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
    this.user.set(null);
  }

  private nameOf(email: string): string { const n = email.split('@')[0].replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 16); return n ? n[0].toUpperCase() + n.slice(1) : 'Stranger'; }

  private read(): Session | null {
    try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null; } catch { return null; }
  }
}

interface TokenBody { access_token: string; refresh_token: string; expires_in?: number; expires_at?: number; user?: { email?: string } }
