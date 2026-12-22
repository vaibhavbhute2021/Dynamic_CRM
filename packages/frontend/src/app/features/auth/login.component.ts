import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import { Router, RouterLink } from "@angular/router";
import { switchMap } from "rxjs";
import { AuthApiService } from "../../core/auth/auth-api.service";

@Component({
  selector: "app-login",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <div class="min-h-dvh flex items-center justify-center bg-slate-50 p-6">
      <div class="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 class="text-xl font-semibold text-slate-900" i18n="@@auth.loginTitle">
          Sign in to Dynamic CRM
        </h1>
        <p class="mt-1 text-sm text-slate-600" i18n="@@auth.loginSubtitle">
          Enter your workspace email and password.
        </p>

        @if (errorMessage(); as err) {
          <div
            role="alert"
            class="mt-4 rounded-md border border-red-700/20 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {{ err }}
          </div>
        }

        @if (challengeToken() === null) {
          <form class="mt-5 space-y-4" [formGroup]="loginForm" (ngSubmit)="submitLogin()">
            <div>
              <label for="login-email" class="block text-sm font-medium text-slate-800" i18n="@@auth.emailLabel">
                Email
              </label>
              <input
                id="login-email"
                type="email"
                autocomplete="email"
                formControlName="email"
                class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>

            <div>
              <div class="flex items-center justify-between">
                <label for="login-password" class="block text-sm font-medium text-slate-800" i18n="@@auth.passwordLabel">
                  Password
                </label>
                <a routerLink="/forgot-password" class="text-sm text-sky-700 hover:text-sky-800" i18n="@@auth.forgotLink">
                  Forgot password?
                </a>
              </div>
              <input
                id="login-password"
                type="password"
                autocomplete="current-password"
                formControlName="password"
                class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>

            <button
              type="submit"
              [disabled]="submitting() || loginForm.invalid"
              class="w-full justify-center inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:opacity-50"
              i18n="@@auth.signInButton"
            >
              Sign in
            </button>
          </form>
          <a routerLink="/signup" class="mt-4 inline-block text-sm text-sky-700" i18n="@@auth.signupLink">
            Create a workspace
          </a>
        } @else {
          <form class="mt-5 space-y-4" [formGroup]="mfaForm" (ngSubmit)="submitMfa()">
            <div>
              <label for="mfa-code" class="block text-sm font-medium text-slate-800" i18n="@@auth.mfaCodeLabel">
                Authenticator or recovery code
              </label>
              <input
                id="mfa-code"
                type="text"
                autocomplete="one-time-code"
                formControlName="code"
                class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <button
              type="submit"
              [disabled]="submitting() || mfaForm.invalid"
              class="w-full justify-center inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:opacity-50"
              i18n="@@auth.verifyMfaButton"
            >
              Verify code
            </button>
          </form>
        }
      </div>
    </div>
  `,
})
export class LoginComponent {
  private readonly authApi = inject(AuthApiService);
  private readonly router = inject(Router);

  readonly submitting = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly challengeToken = signal<string | null>(null);

  readonly loginForm = new FormGroup({
    email: new FormControl("", { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl("", { nonNullable: true, validators: [Validators.required] }),
  });

  readonly mfaForm = new FormGroup({
    code: new FormControl("", { nonNullable: true, validators: [Validators.required] }),
  });

  submitLogin(): void {
    if (this.loginForm.invalid) return;
    this.submitting.set(true);
    this.errorMessage.set(null);
    const { email, password } = this.loginForm.getRawValue();

    this.authApi.login(email, password).subscribe({
      next: (res) => {
        if (res.status === "authenticated") {
          this.authApi.loadEffectivePermissions().subscribe({
            next: () => void this.router.navigateByUrl("/"),
            error: () => void this.router.navigateByUrl("/"),
          });
          return;
        }
        if (res.status === "mfa_required" && res.challengeToken) {
          this.challengeToken.set(res.challengeToken);
          this.submitting.set(false);
          return;
        }
        this.errorMessage.set($localize`:@@auth.mfaEnrollNotice:MFA enrollment is required by your organization.`);
        this.submitting.set(false);
      },
      error: () => {
        this.errorMessage.set($localize`:@@auth.invalidCredentials:Invalid email or password.`);
        this.submitting.set(false);
      },
    });
  }

  submitMfa(): void {
    const token = this.challengeToken();
    if (!token || this.mfaForm.invalid) return;
    this.submitting.set(true);
    this.errorMessage.set(null);

    this.authApi
      .verifyMfa(token, this.mfaForm.getRawValue().code)
      .pipe(switchMap(() => this.authApi.loadEffectivePermissions()))
      .subscribe({
        next: () => void this.router.navigateByUrl("/"),
        error: () => {
          this.errorMessage.set($localize`:@@auth.invalidMfaCode:Invalid authentication code.`);
          this.submitting.set(false);
        },
      });
  }
}
