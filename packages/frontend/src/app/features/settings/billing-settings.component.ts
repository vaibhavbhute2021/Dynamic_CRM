import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { environment } from "../../../environments/environment";

interface TenantBillingResponse {
  tenant: {
    name: string;
    slug: string;
    subscription_status: string;
    plan_name: string | null;
    plan_key: string | null;
    limits: { maxUsers?: number; maxRecords?: number } | null;
    delete_scheduled_at: string | null;
  };
  modules: Array<{ module_key: string; enabled: boolean }>;
  invoices: Array<{
    id: string;
    invoice_number: string;
    currency_code: string;
    grand_total_minor: string;
    status: string;
  }>;
}

interface SupportGrantRow {
  id: string;
  reason: string;
  allow_write: boolean;
  expires_at: string;
  revoked_at: string | null;
}

@Component({
  selector: "app-billing-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule],
  template: `
    <div class="space-y-6">
      <div>
        <h1 class="text-xl font-semibold text-slate-900" i18n="@@billing.title">Plan, Billing &amp; Governance</h1>
        <p class="mt-1 text-sm text-slate-600" i18n="@@billing.subtitle">
          Review subscription status, enabled modules, support access grants, and tenant data export.
        </p>
      </div>

      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }
      @if (message()) {
        <div class="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {{ message() }}
        </div>
      }

      @if (billing(); as b) {
        <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-2">
            <h2 class="text-sm font-semibold text-slate-900" i18n="@@billing.planSummary">Subscription &amp; Plan</h2>
            <div class="text-sm text-slate-700">
              <span class="font-medium">{{ b.tenant.plan_name ?? "Starter" }}</span>
              <span class="ml-2 rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800">
                {{ b.tenant.subscription_status }}
              </span>
            </div>
            @if (b.tenant.limits) {
              <div class="font-mono text-xs text-slate-600">
                maxUsers: {{ b.tenant.limits.maxUsers ?? "-" }} · maxRecords: {{ b.tenant.limits.maxRecords ?? "-" }}
              </div>
            }
          </div>

          <div class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-2">
            <h2 class="text-sm font-semibold text-slate-900" i18n="@@billing.modules">Enabled Modules</h2>
            <div class="flex flex-wrap gap-2">
              @for (m of b.modules; track m.module_key) {
                <span
                  class="rounded-md px-2 py-1 text-xs font-mono"
                  [class]="m.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'"
                >
                  {{ m.module_key }}: {{ m.enabled ? "on" : "off" }}
                </span>
              }
            </div>
          </div>
        </div>
      }

      <div class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4">
        <h2 class="text-sm font-semibold text-slate-900" i18n="@@billing.supportGrants">Support Access Grants</h2>
        <form [formGroup]="grantForm" (ngSubmit)="createGrant()" class="flex flex-wrap items-end gap-3">
          <div class="w-32">
            <label class="block text-sm font-medium text-slate-700" i18n="@@billing.duration">Duration</label>
            <select
              formControlName="duration"
              class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30"
            >
              <option value="1h">1 hour</option>
              <option value="4h">4 hours</option>
              <option value="24h">24 hours</option>
            </select>
          </div>
          <div class="flex-1 min-w-48">
            <label class="block text-sm font-medium text-slate-700" i18n="@@billing.reason">Reason</label>
            <input
              formControlName="reason"
              placeholder="Investigate billing or inventory sync"
              class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30"
            />
          </div>
          <button
            type="submit"
            [disabled]="grantForm.invalid"
            class="rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50"
            i18n="@@billing.grantButton"
          >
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
                  class="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50"
                  i18n="@@billing.revoke"
                >
                  Revoke
                </button>
              } @else {
                <span class="text-xs text-slate-500" i18n="@@billing.revoked">Revoked</span>
              }
            </div>
          }
        </div>
      </div>

      <div class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-sm font-semibold text-slate-900" i18n="@@billing.exportTitle">Tenant Data Export &amp; Deletion</h2>
          <p class="text-sm text-slate-600" i18n="@@billing.exportHelp">
            Export tenant records as a schema-versioned bundle or schedule workspace deletion (14-day grace).
          </p>
        </div>
        <div class="flex gap-2">
          <button
            type="button"
            (click)="exportData()"
            class="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
            i18n="@@billing.exportButton"
          >
            Export Tenant Bundle
          </button>
          <button
            type="button"
            (click)="scheduleDelete()"
            class="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800"
            i18n="@@billing.deleteButton"
          >
            Schedule Deletion
          </button>
        </div>
      </div>
    </div>
  `,
})
export class BillingSettingsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);

  readonly billing = signal<TenantBillingResponse | null>(null);
  readonly grants = signal<SupportGrantRow[]>([]);
  readonly error = signal<string | null>(null);
  readonly message = signal<string | null>(null);

  readonly grantForm = this.fb.nonNullable.group({
    duration: ["4h" as "1h" | "4h" | "24h", [Validators.required]],
    reason: ["", [Validators.required, Validators.minLength(3)]],
  });

  ngOnInit(): void {
    this.loadAll();
  }

  loadAll(): void {
    this.http
      .get<TenantBillingResponse>(`${environment.apiBaseUrl}/tenant/billing`, { withCredentials: true })
      .subscribe({
        next: (res) => this.billing.set(res),
        error: () => this.error.set("Unable to load tenant billing"),
      });

    this.http
      .get<{ items: SupportGrantRow[] }>(`${environment.apiBaseUrl}/support-access-grants`, { withCredentials: true })
      .subscribe({
        next: (res) => this.grants.set(res.items),
        error: () => {},
      });
  }

  createGrant(): void {
    if (this.grantForm.invalid) return;
    this.http
      .post(`${environment.apiBaseUrl}/support-access-grants`, this.grantForm.getRawValue(), { withCredentials: true })
      .subscribe({
        next: () => {
          this.grantForm.reset({ duration: "4h", reason: "" });
          this.message.set("Support access grant created.");
          this.loadAll();
        },
        error: () => this.error.set("Only tenant Owner can grant support access"),
      });
  }

  revokeGrant(id: string): void {
    this.http
      .delete(`${environment.apiBaseUrl}/support-access-grants/${id}`, { withCredentials: true })
      .subscribe({
        next: () => {
          this.message.set("Support access grant revoked.");
          this.loadAll();
        },
        error: () => this.error.set("Unable to revoke support grant"),
      });
  }

  exportData(): void {
    this.http
      .post<{ id: string }>(`${environment.apiBaseUrl}/tenant/export`, {}, { withCredentials: true })
      .subscribe({
        next: (res) => this.message.set(`Export completed (${res.id}).`),
        error: () => this.error.set("Only tenant Owner can export tenant data"),
      });
  }

  scheduleDelete(): void {
    this.http
      .post<{ delete_scheduled_at: string }>(`${environment.apiBaseUrl}/tenant/delete`, {}, { withCredentials: true })
      .subscribe({
        next: (res) => this.message.set(`Deletion scheduled for ${res.delete_scheduled_at}.`),
        error: () => this.error.set("Only tenant Owner can schedule deletion"),
      });
  }
}
