import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { environment } from "../../../environments/environment";

interface StatusRow {
  key: string;
  label: string;
  sort_order?: number;
  sortOrder?: number;
  category: string;
  is_initial?: boolean;
  isInitial?: boolean;
  is_terminal?: boolean;
  isTerminal?: boolean;
}

@Component({
  selector: "app-lifecycle",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule],
  template: `
    <div class="space-y-6">
      <h1 class="text-xl font-semibold text-slate-900">Status lifecycles</h1>
      <p class="text-sm text-slate-600">Review and save the tenant status keys and allowed transitions.</p>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }
      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <label class="block text-sm font-medium text-slate-800">Entity</label>
        <select
          class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          [value]="entity()"
          (change)="load($any($event.target).value)"
        >
          <option value="crm_customer">Customers</option>
          <option value="crm_opportunity">Opportunities</option>
          <option value="crm_order">Orders</option>
          <option value="crm_ticket">Tickets</option>
        </select>
        <ul class="divide-y divide-slate-100">
          @for (status of statuses(); track status.key) {
            <li class="flex items-center justify-between py-2 text-sm">
              <span class="font-mono text-sm text-slate-900">{{ status.key }}</span>
              <span class="text-slate-700">{{ status.label }}</span>
              <span class="text-slate-600">{{ status.category }}</span>
            </li>
          }
        </ul>
        <form class="grid grid-cols-1 gap-3 md:grid-cols-3" [formGroup]="form" (ngSubmit)="addStatus()">
          <input formControlName="key" placeholder="status_key" class="rounded-md border border-slate-300 px-3 py-2 text-sm" />
          <input formControlName="label" placeholder="Label" class="rounded-md border border-slate-300 px-3 py-2 text-sm" />
          <button type="submit" class="rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800">
            Add status
          </button>
        </form>
      </section>
    </div>
  `,
})
export class LifecycleComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  readonly entity = signal("crm_customer");
  readonly statuses = signal<StatusRow[]>([]);
  readonly transitions = signal<Array<{ from_key?: string; to_key?: string; fromKey?: string; toKey?: string }>>([]);
  readonly error = signal<string | null>(null);
  readonly form = this.fb.nonNullable.group({
    key: ["", Validators.required],
    label: ["", Validators.required],
  });

  ngOnInit(): void {
    this.load(this.entity());
  }

  load(entity: string): void {
    this.entity.set(entity);
    this.http
      .get<{ statuses: StatusRow[]; transitions: Array<{ from_key: string; to_key: string }> }>(
        `${environment.apiBaseUrl}/status-lifecycles/${entity}`,
      )
      .subscribe({
        next: (res) => {
          this.statuses.set(res.statuses ?? []);
          this.transitions.set(res.transitions ?? []);
        },
        error: () => this.error.set("Unable to load the status lifecycle."),
      });
  }

  addStatus(): void {
    if (this.form.invalid) return;
    const value = this.form.getRawValue();
    const statuses = [
      ...this.statuses().map((s, i) => ({
        key: s.key,
        label: s.label,
        sortOrder: s.sortOrder ?? s.sort_order ?? i,
        category: (s.category as "open" | "pending" | "closed") ?? "open",
        isInitial: Boolean(s.isInitial ?? s.is_initial),
        isTerminal: Boolean(s.isTerminal ?? s.is_terminal),
      })),
      {
        key: value.key,
        label: value.label,
        sortOrder: this.statuses().length,
        category: "open" as const,
        isInitial: this.statuses().length === 0,
        isTerminal: false,
      },
    ];
    const transitions = this.transitions().map((t) => ({
      fromKey: t.fromKey ?? t.from_key ?? "",
      toKey: t.toKey ?? t.to_key ?? "",
    }));
    this.http.put(`${environment.apiBaseUrl}/status-lifecycles/${this.entity()}`, { statuses, transitions }).subscribe({
      next: () => {
        this.form.reset({ key: "", label: "" });
        this.load(this.entity());
      },
      error: () => this.error.set("Unable to save the status lifecycle."),
    });
  }
}
