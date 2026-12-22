import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { environment } from "../../../environments/environment";

interface WorkflowRule {
  id: string;
  name: string;
  trigger_event?: string;
  triggerEvent?: string;
  condition_json?: Record<string, unknown>;
  actions_json?: Array<{ type: string; value?: string }>;
  active?: boolean;
}

interface WorkflowRun {
  id: string;
  status: string;
  trigger_event?: string;
}

@Component({
  selector: "app-workflow-builder",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <h1 class="text-xl font-semibold text-slate-900">Workflow builder</h1>
        <a routerLink="/settings/workflows" class="text-sm text-sky-700">Back to workflows</a>
      </div>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 class="text-sm font-semibold text-slate-900">Trigger</h2>
        <form class="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2" [formGroup]="form">
          <input formControlName="name" class="rounded-md border border-slate-300 px-3 py-2 text-sm" />
          <select formControlName="triggerEvent" class="rounded-md border border-slate-300 px-3 py-2 text-sm">
            <option value="record.created">record.created</option>
            <option value="record.updated">record.updated</option>
            <option value="status.changed">status.changed</option>
            <option value="schedule">schedule</option>
          </select>
        </form>
      </section>
      <div class="ml-4 border-l-2 border-slate-300 pl-4">
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 class="text-sm font-semibold text-slate-900">Conditions</h2>
          <p class="mt-1 text-sm text-slate-600">ALL matching conditions must pass before actions run.</p>
          <input
            class="mt-3 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            [value]="conditionField()"
            (input)="conditionField.set($any($event.target).value)"
            placeholder="Field equals value, e.g. statusKey=open"
          />
        </section>
      </div>
      <div class="ml-4 border-l-2 border-slate-300 pl-4">
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <h2 class="text-sm font-semibold text-slate-900">Actions</h2>
          <select
            class="rounded-md border border-slate-300 px-3 py-2 text-sm"
            [value]="actionType()"
            (change)="actionType.set($any($event.target).value)"
          >
            <option value="emit_event">emit_event</option>
            <option value="set_priority">set_priority</option>
            <option value="require_approval">require_approval</option>
          </select>
          <button
            type="button"
            class="rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800"
            (click)="save()"
          >
            Save workflow
          </button>
        </section>
      </div>

      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 class="text-sm font-semibold text-slate-900">Run history</h2>
        <table class="mt-3 w-full text-sm">
          <thead class="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-700">
            <tr>
              <th class="px-3 py-2">Run ID</th>
              <th class="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody>
            @for (run of runs(); track run.id) {
              <tr class="border-b border-slate-100">
                <td class="px-3 py-2 font-mono text-sm">{{ run.id }}</td>
                <td class="px-3 py-2">
                  <span
                    class="rounded-md px-2 py-0.5 text-xs"
                    [class]="run.status === 'succeeded' ? 'bg-emerald-50 text-emerald-700' : run.status === 'failed' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'"
                  >
                    {{ run.status }}
                  </span>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </section>
    </div>
  `,
})
export class WorkflowBuilderComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  readonly error = signal<string | null>(null);
  readonly runs = signal<WorkflowRun[]>([]);
  readonly conditionField = signal("");
  readonly actionType = signal("emit_event");
  readonly form = this.fb.nonNullable.group({
    name: ["", Validators.required],
    triggerEvent: ["record.created", Validators.required],
  });
  private id = "";

  ngOnInit(): void {
    this.id = this.route.snapshot.paramMap.get("id") ?? "";
    if (!this.id) return;
    this.http.get<WorkflowRule>(`${environment.apiBaseUrl}/workflows/${this.id}`).subscribe({
      next: (rule) => {
        this.form.setValue({
          name: rule.name,
          triggerEvent: rule.triggerEvent ?? rule.trigger_event ?? "record.created",
        });
        const cond = rule.condition_json ?? {};
        this.conditionField.set(typeof cond["field"] === "string" ? String(cond["field"]) : "");
        const action = rule.actions_json?.[0]?.type;
        if (action) this.actionType.set(action);
      },
      error: () => this.error.set("Unable to load the workflow."),
    });
    this.http.get<{ items: WorkflowRun[] }>(`${environment.apiBaseUrl}/workflows/runs`).subscribe({
      next: (res) => this.runs.set(res.items ?? []),
    });
  }

  save(): void {
    if (this.form.invalid) return;
    const value = this.form.getRawValue();
    this.http
      .patch(`${environment.apiBaseUrl}/workflows/${this.id}`, {
        name: value.name,
        triggerEvent: value.triggerEvent,
        condition: this.conditionField() ? { field: this.conditionField() } : {},
        actions: [{ type: this.actionType(), value: "workflow.updated" }],
      })
      .subscribe({
        error: () => this.error.set("Unable to save the workflow."),
      });
  }
}
