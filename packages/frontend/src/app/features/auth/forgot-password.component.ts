import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { AuthApiService } from "../../core/auth/auth-api.service";

@Component({
  selector: "app-forgot-password",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <div class="min-h-dvh flex items-center justify-center bg-slate-50 p-6">
      <div class="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 class="text-xl font-semibold text-slate-900" i18n="@@auth.forgotTitle">
          Reset your password
        </h1>
        @if (submitted()) {
          <p class="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-700" i18n="@@auth.forgotSubmitted">
            If an account exists for that email, a reset link has been sent.
          </p>
        } @else {
          <form class="mt-4 space-y-4" [formGroup]="form" (ngSubmit)="submit()">
            <div>
              <label for="forgot-email" class="block text-sm font-medium text-slate-800" i18n="@@auth.emailLabel">
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                formControlName="email"
                class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <button
              type="submit"
              [disabled]="form.invalid"
              class="w-full justify-center inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:opacity-50"
              i18n="@@auth.sendResetButton"
            >
              Send reset link
            </button>
          </form>
        }
        <div class="mt-4 text-sm">
          <a routerLink="/login" class="text-sky-700 hover:text-sky-800" i18n="@@auth.backToLogin">
            Back to sign in
          </a>
        </div>
      </div>
    </div>
  `,
})
export class ForgotPasswordComponent {
  private readonly authApi = inject(AuthApiService);
  readonly submitted = signal(false);
  readonly form = new FormGroup({
    email: new FormControl("", { nonNullable: true, validators: [Validators.required, Validators.email] }),
  });

  submit(): void {
    if (this.form.invalid) return;
    this.authApi.forgotPassword(this.form.getRawValue().email).subscribe({
      next: () => this.submitted.set(true),
      error: () => this.submitted.set(true),
    });
  }
}
