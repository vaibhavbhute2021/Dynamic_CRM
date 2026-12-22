import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import { environment } from "../../../environments/environment";

interface DashboardResponse {
  widgets: { customers: number; tickets: number; openIncidents: number };
  onboarding: {
    templateName: string;
    progressPct: number;
    steps: Array<{ key: string; label: string; done: boolean }>;
  };
}

@Component({
  selector: "app-dashboard-home",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <div class="space-y-6">
      <h1 class="text-xl font-semibold text-slate-900" i18n="@@dashboard.title">Dashboard</h1>

      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      @if (data(); as dash) {
        @if (!dismissed() && dash.onboarding.progressPct < 100) {
          <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div class="flex items-start justify-between gap-3">
              <div>
                <h2 class="text-sm font-semibold text-slate-900" i18n="@@dashboard.onboarding">Onboarding checklist</h2>
                <p class="mt-1 text-sm text-slate-600">{{ dash.onboarding.templateName }}</p>
              </div>
              <button
                type="button"
                class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
                (click)="dismissed.set(true)"
                i18n="@@dashboard.dismiss"
              >
                Dismiss
              </button>
            </div>
            <div class="mt-3 h-2 rounded-md bg-slate-100">
              <div class="h-2 rounded-md bg-sky-700" [style.width.%]="dash.onboarding.progressPct"></div>
            </div>
            <ul class="mt-4 space-y-2">
              @for (step of dash.onboarding.steps; track step.key) {
                <li class="flex items-center justify-between text-sm">
                  <span [class]="step.done ? 'text-emerald-700' : 'text-slate-700'">
                    {{ step.done ? "Done" : "Pending" }} · {{ step.label }}
                  </span>
                  @if (!step.done) {
                    <a class="text-sky-700" [routerLink]="stepLink(step.key)">Open</a>
                  }
                </li>
              }
            </ul>
          </section>
        }

        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div class="flex items-center justify-between">
            <h2 class="text-sm font-semibold text-slate-900">Dashboard widgets</h2>
            <button
              type="button"
              class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              (click)="saveLayout()"
            >
              Save layout
            </button>
          </div>
          <p class="mt-1 text-sm text-slate-600">Personal layout is capped at 8 widgets.</p>
        </section>

        <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
          <article class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <h2 class="text-sm font-semibold text-slate-900">Customers</h2>
            <p class="mt-2 font-mono text-sm text-slate-900">{{ dash.widgets.customers }}</p>
          </article>
          <article class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <h2 class="text-sm font-semibold text-slate-900">Tickets</h2>
            <p class="mt-2 font-mono text-sm text-slate-900">{{ dash.widgets.tickets }}</p>
          </article>
          <article class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <h2 class="text-sm font-semibold text-slate-900">Open incidents</h2>
            <p class="mt-2 font-mono text-sm text-slate-900">{{ dash.widgets.openIncidents }}</p>
          </article>
        </div>
      }
    </div>
  `,
})
export class DashboardHomeComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly data = signal<DashboardResponse | null>(null);
  readonly error = signal<string | null>(null);
  readonly dismissed = signal(false);

  ngOnInit(): void {
    this.http.get<DashboardResponse>(`${environment.apiBaseUrl}/dashboard`).subscribe({
      next: (res) => this.data.set(res),
      error: () => this.error.set("Unable to load the dashboard."),
    });
  }

  stepLink(key: string): string {
    if (key === "invite_team" || key === "review_roles") return "/settings/roles";
    if (key === "first_record") return "/customers";
    return "/settings/billing";
  }

  saveLayout(): void {
    this.http
      .put(`${environment.apiBaseUrl}/dashboard/layout`, {
        name: "Personal",
        widgets: [
          { id: "customers", type: "metric" },
          { id: "tickets", type: "metric" },
          { id: "openIncidents", type: "metric" },
        ],
      })
      .subscribe({
        error: () => this.error.set("Unable to save the dashboard layout."),
      });
  }
}
