import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { environment } from "../../../environments/environment";

interface SupportGrantRow {
  id: string;
  reason: string;
  allow_write: boolean;
  expires_at: string;
  revoked_at: string | null;
}

@Component({
  selector: "app-support-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule],
  template: `
    <div class="space-y-6">
      <h1 class="text-xl font-semibold text-slate-900">Support access</h1>
      <p class="text-sm text-slate-600">Grant time-limited support access and revoke it immediately when the work is done.</p>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }
      @if (message()) {
        <div class="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{{ message() }}</div>
      }
      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4">
        <h2 class="text-sm font-semibold text-slate-900">Support Access Card</h2>
        <form [formGroup]="grantForm" (ngSubmit)="createGrant()" class="flex flex-wrap items-end gap-3">
          <div class="w-32">
            <label class="block text-sm font-medium text-slate-700">Duration</label>
            <select formControlName="duration" class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm">
              <option value="1h">1 hour</option>
              <option value="4h">4 hours</option>
              <option value="24h">24 hours</option>
            </select>
          </div>
          <div class="flex-1 min-w-48">
            <label class="block text-sm font-medium text-slate-700">Reason</label>
            <input formControlName="reason" class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm" />
          </div>
          <button type="submit" class="rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-800">
            Grant Access
          </button>
        </form>
        <div class="divide-y divide-slate-100">
          @for (g of grants(); track g.id) {
            <div class="flex items-center justify-between py-2 text-sm">
              <div>
                <span class="font-medium text-slate-900">{{ g.reason }}</span>
                <span class="ml-2 font-mono text-xs text-slate-500">expires {{ g.expires_at }}</span>
              </div>
              @if (!g.revoked_at) {
                <button
                  type="button"
                  (click)="revokeGrant(g.id)"
                  class="rounded-md bg-red-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-800"
                >
                  Revoke
                </button>
              } @else {
                <span class="text-xs text-slate-500">Revoked</span>
              }
            </div>
          }
        </div>
      </section>
    </div>
  `,
})
export class SupportSettingsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  readonly grants = signal<SupportGrantRow[]>([]);
  readonly error = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  readonly grantForm = this.fb.nonNullable.group({
    duration: ["4h" as "1h" | "4h" | "24h", [Validators.required]],
    reason: ["", [Validators.required, Validators.minLength(3)]],
  });

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.http.get<{ items: SupportGrantRow[] }>(`${environment.apiBaseUrl}/support-access-grants`).subscribe({
      next: (res) => this.grants.set(res.items ?? []),
      error: () => this.error.set("Only the tenant Owner can manage support access."),
    });
  }

  createGrant(): void {
    if (this.grantForm.invalid) return;
    this.http.post(`${environment.apiBaseUrl}/support-access-grants`, this.grantForm.getRawValue()).subscribe({
      next: () => {
        this.grantForm.reset({ duration: "4h", reason: "" });
        this.message.set("Support access grant created.");
        this.load();
      },
      error: () => this.error.set("Only the tenant Owner can grant support access."),
    });
  }

  revokeGrant(id: string): void {
    this.http.delete(`${environment.apiBaseUrl}/support-access-grants/${id}`).subscribe({
      next: () => {
        this.message.set("Support access grant revoked.");
        this.load();
      },
      error: () => this.error.set("Unable to revoke support grant."),
    });
  }
}
