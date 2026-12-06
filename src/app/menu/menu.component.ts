import { Component, HostListener, computed, inject, signal } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { AuthService } from '../core/auth.service';
import { GameStateService } from '../core/game-state.service';
import { BackdropComponent } from './backdrop.component';

type View = 'main' | 'login' | 'signup';
type Action = 'play' | 'login' | 'signup' | 'logout';

function samePassword(group: AbstractControl): ValidationErrors | null {
  return group.get('password')?.value === group.get('confirm')?.value ? null : { mismatch: true };
}

@Component({
  selector: 'app-menu',
  standalone: true,
  imports: [ReactiveFormsModule, BackdropComponent],
  template: `
    <app-backdrop />
    <div class="shade"></div>
    <div class="vig"></div>

    <div class="wordmark">THE BACKROOMS</div>

    <p class="credits">3D characters on Sketchfab: Ghost Character (Joshmalosh) · Nurse of Horror (Sebastian Kansik) · Terrifying Hooded Horror Woman (Purple.Point) &nbsp;|&nbsp; Music: leberch, atlasaudio &nbsp;|&nbsp; Screams: jusatti890</p>

    @if (view() === 'main') {
      <nav>
        @if (auth.user(); as u) { <p class="who">SIGNED IN AS {{ u.toUpperCase() }}</p> }
        @for (it of items(); track it.action; let i = $index) {
          <button [class.on]="sel() === i" (mouseenter)="sel.set(i)" (click)="run(it.action)">
            <span class="dot"></span>{{ it.label }}
          </button>
        }
      </nav>
    }

    @if (view() === 'login') {
      <section class="panel">
        <h2>LOG IN</h2>
        <form [formGroup]="loginForm" (ngSubmit)="doLogin()">
          <label>Email
            <input type="email" formControlName="id" autocomplete="email" />
          </label>
          <label>Password
            <input type="password" formControlName="password" autocomplete="current-password" />
          </label>
          @if (notice()) { <p class="ok">{{ notice() }}</p> }
          @if (error()) { <p class="err">{{ error() }}</p> }
          @if (unconfirmed()) { <p class="alt"><a (click)="resend()">Send the verification email again</a></p> }
          <div class="row">
            <button type="submit" class="go" [disabled]="loginForm.invalid || busy()">LOG IN</button>
            <button type="button" class="back" (click)="go('main')">BACK</button>
          </div>
          <p class="alt">No account? <a (click)="go('signup')">Sign up</a></p>
        </form>
      </section>
    }

    @if (view() === 'signup') {
      <section class="panel">
        <h2>SIGN UP</h2>
        <form [formGroup]="signupForm" (ngSubmit)="doSignup()">
          <label>Email
            <input type="email" formControlName="email" autocomplete="email" />
            @if (bad(signupForm.controls.email)) { <small>Enter a valid email.</small> }
          </label>
          <label>Password
            <input type="password" formControlName="password" autocomplete="new-password" />
            @if (bad(signupForm.controls.password)) { <small>At least 6 characters.</small> }
          </label>
          <label>Confirm password
            <input type="password" formControlName="confirm" autocomplete="new-password" />
            @if (signupForm.controls.confirm.touched && signupForm.hasError('mismatch')) { <small>Passwords do not match.</small> }
          </label>
          @if (error()) { <p class="err">{{ error() }}</p> }
          <div class="row">
            <button type="submit" class="go" [disabled]="signupForm.invalid || busy()">CREATE ACCOUNT</button>
            <button type="button" class="back" (click)="go('main')">BACK</button>
          </div>
          <p class="alt">Already have one? <a (click)="go('login')">Log in</a></p>
        </form>
      </section>
    }
  `,
  styles: [`
    :host{position:fixed;inset:0;overflow:hidden;background:#000;color:#e6e0cd;
      font-family:'Barlow','Segoe UI',system-ui,-apple-system,sans-serif;user-select:none}
    .shade{position:absolute;inset:0;pointer-events:none;
      background:linear-gradient(90deg,rgba(0,0,0,.88) 0%,rgba(0,0,0,.62) 28%,rgba(0,0,0,.12) 60%,rgba(0,0,0,0) 100%)}
    .vig{position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at 60% 50%,transparent 45%,rgba(0,0,0,.6) 100%)}

    .credits{position:absolute;left:7vw;right:7vw;bottom:3.5vh;margin:0;font:500 11px 'Barlow',sans-serif;letter-spacing:.08em;color:#6f6a58}
    .wordmark{position:absolute;left:7vw;top:6vh;font:600 14px 'Barlow Condensed','Barlow',sans-serif;letter-spacing:.55em;color:#8f8a76}

    nav{position:absolute;left:7vw;top:50%;transform:translateY(-50%);display:grid;gap:4px}
    .who{margin:0 0 18px;font:500 12px 'Barlow',sans-serif;letter-spacing:.22em;color:#8f8a76}
    nav button{display:flex;align-items:center;background:none;border:0;padding:9px 0;cursor:pointer;text-align:left;
      font:500 17px 'Barlow','Segoe UI',sans-serif;letter-spacing:.2em;color:#a8a28c;transition:color .2s}
    .dot{width:6px;height:6px;border-radius:50%;background:transparent;margin-right:0;transition:margin .2s,background .2s}
    nav button.on{color:#fff}
    nav button.on .dot{background:#e6e0cd;margin-right:14px}

    .panel{position:absolute;left:7vw;top:50%;transform:translateY(-50%);width:min(380px,86vw);padding:6px 0;animation:in .45s ease-out}
    @keyframes in{from{opacity:0;transform:translateY(calc(-50% + 8px))}to{opacity:1;transform:translateY(-50%)}}
    h2{margin:0 0 24px;font:600 15px 'Barlow',sans-serif;letter-spacing:.4em;color:#c8c2ac}
    form{display:grid;gap:18px}
    label{display:grid;gap:6px;font:500 13px 'Barlow',sans-serif;letter-spacing:.12em;color:#a8a28c}
    input{background:rgba(0,0,0,.45);border:1px solid #4a4638;border-radius:2px;color:#fff;padding:11px 12px;
      font:500 16px 'Barlow','Segoe UI',sans-serif;letter-spacing:.06em;outline:none;transition:border-color .2s}
    input:focus{border-color:#cfc8ae}
    small{color:#d0584a;font:500 12px 'Barlow',sans-serif;letter-spacing:.06em}
    .ok{margin:0;color:#8fd19a;font:500 14px 'Barlow',sans-serif;line-height:1.4}
    .err{margin:0;color:#e0604f;font:500 14px 'Barlow',sans-serif}
    .row{display:flex;gap:14px;margin-top:4px}
    .row button{background:none;border:1px solid #6a6552;color:#f1ecda;padding:12px 22px;border-radius:2px;
      font:600 13px 'Barlow',sans-serif;letter-spacing:.22em;cursor:pointer;transition:.2s}
    .row button:hover:not(:disabled){background:rgba(255,255,255,.1);border-color:#fff}
    .row button:disabled{opacity:.35;cursor:not-allowed}
    .row .back{border-color:transparent;color:#8f8a76}
    .alt{margin:2px 0 0;font:500 13px 'Barlow',sans-serif;letter-spacing:.08em;color:#8f8a76}
    .alt a{color:#e6e0cd;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
  `],
})
export class MenuComponent {
  readonly auth = inject(AuthService);
  private readonly state = inject(GameStateService);
  private readonly fb = inject(FormBuilder);

  readonly view = signal<View>('main');
  readonly sel = signal(0);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly unconfirmed = signal(false);

  readonly items = computed<{ action: Action; label: string }[]>(() =>
    this.auth.user()
      ? [{ action: 'play', label: 'ENTER THE GAME' }, { action: 'logout', label: 'LOG OUT' }]
      : [{ action: 'play', label: 'ENTER THE GAME' }, { action: 'login', label: 'LOG IN' }, { action: 'signup', label: 'SIGN UP' }],
  );

  readonly loginForm = this.fb.nonNullable.group({
    id: ['', Validators.required],
    password: ['', Validators.required],
  });

  readonly signupForm = this.fb.nonNullable.group(
    {
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(6)]],
      confirm: ['', Validators.required],
    },
    { validators: samePassword },
  );

  bad(c: AbstractControl): boolean { return c.touched && c.invalid; }

  go(v: View): void { this.error.set(''); this.notice.set(''); this.unconfirmed.set(false); this.view.set(v); }

  run(a: Action): void {
    switch (a) {
      case 'play': this.state.startGame({ name: this.auth.user() ?? '', difficulty: 'uneasy' }); break;
      case 'login': this.go('login'); break;
      case 'signup': this.go('signup'); break;
      case 'logout': this.auth.logOut(); this.sel.set(0); break;
    }
  }

  async doLogin(): Promise<void> {
    if (this.loginForm.invalid) return;
    this.busy.set(true); this.error.set(''); this.notice.set(''); this.unconfirmed.set(false);
    const v = this.loginForm.getRawValue();
    const r = await this.auth.logIn(v.id.trim(), v.password);
    this.busy.set(false);
    if (r.ok) { this.loginForm.reset(); this.go('main'); } else { this.error.set(r.error ?? 'Login failed.'); this.unconfirmed.set(!!r.unconfirmed); }
  }

  async resend(): Promise<void> {
    const email = this.loginForm.getRawValue().id.trim();
    if (!email) { this.error.set('Type your email first.'); return; }
    const r = await this.auth.resend(email);
    if (r.ok) { this.error.set(''); this.unconfirmed.set(false); this.notice.set('Verification email sent again. Check your inbox (and spam).'); } else this.error.set(r.error ?? 'Could not send the email.');
  }

  async doSignup(): Promise<void> {
    if (this.signupForm.invalid) { this.signupForm.markAllAsTouched(); return; }
    this.busy.set(true); this.error.set('');
    const v = this.signupForm.getRawValue();
    const r = await this.auth.signUp(v.email.trim(), v.password);
    this.busy.set(false);
    if (!r.ok) { this.error.set(r.error ?? 'Sign up failed.'); return; }
    this.signupForm.reset();
    if (r.needsConfirm) { this.go('login'); this.notice.set('Almost there: we sent you a verification email. Click the link in it, then log in here.'); } else this.go('main');
  }

  @HostListener('window:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    if (this.view() !== 'main') { if (e.key === 'Escape') this.go('main'); return; }
    const n = this.items().length;
    if (e.key === 'ArrowDown') { this.sel.update((i) => (i + 1) % n); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { this.sel.update((i) => (i + n - 1) % n); e.preventDefault(); }
    else if (e.key === 'Enter') this.run(this.items()[this.sel()].action);
  }
}
