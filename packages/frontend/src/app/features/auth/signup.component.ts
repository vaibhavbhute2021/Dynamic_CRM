import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { Router, RouterLink } from "@angular/router";
import { environment } from "../../../environments/environment";

@Component({
  selector: "app-signup",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <div class="min-h-dvh flex items-center justify-center bg-slate-50 p-6">
      <div class="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 class="text-xl font-semibold text-slate-900" i18n="@@auth.signupTitle">Create a workspace</h1>
        <p class="mt-1 text-sm text-slate-600">Start a 14-day trial and pick an industry template.</p>
        @if (error()) {
          <div class="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
        }
        @if (done()) {
          <p class="mt-4 text-sm text-emerald-700">Workspace created. You can sign in now.</p>
        }
        <form class="mt-5 space-y-4" [formGroup]="form" (ngSubmit)="submit()">
          <input formControlName="companyName" placeholder="Company name" class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30" />
          <input formControlName="slug" placeholder="workspace-slug" class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30" />
          <input formControlName="fullName" placeholder="Your name" class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30" />
          <input formControlName="email" type="email" placeholder="Email" class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30" />
          <input formControlName="password" type="password" placeholder="Password" class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30" />
          <select formControlName="template" class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30">
            <option value="it_services">IT services</option>
            <option value="ops_helpdesk">Ops helpdesk</option>
            <option value="distribution_inventory">Distribution inventory</option>
          </select>
          <button type="submit" class="inline-flex w-full items-center justify-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800">
            Create workspace
          </button>
        </form>
        <a routerLink="/login" class="mt-4 inline-block text-sm text-sky-700">Back to sign in</a>
      </div>
    </div>
  `,
})
export class SignupComponent {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  private readonly router = inject(Router);
  readonly error = signal<string | null>(null);
  readonly done = signal(false);
  readonly form = this.fb.nonNullable.group({
    companyName: ["", Validators.required],
    slug: ["", Validators.required],
    fullName: ["", Validators.required],
    email: ["", [Validators.required, Validators.email]],
    password: ["", [Validators.required, Validators.minLength(12)]],
    template: ["it_services" as const, Validators.required],
  });

  submit(): void {
    if (this.form.invalid) return;
    const publicBase = environment.apiBaseUrl.replace(/\/api\/v1$/, "");
    this.http.post(`${publicBase}/public/signup`, this.form.getRawValue()).subscribe({
      next: () => {
        this.done.set(true);
        void this.router.navigateByUrl("/login");
      },
      error: () => this.error.set("Unable to create the workspace."),
    });
  }
}
