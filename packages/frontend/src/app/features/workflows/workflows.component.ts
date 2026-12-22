import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { environment } from "../../../environments/environment";

interface WorkflowRow {
  id: string;
  name: string;
  trigger_event?: string;
  triggerEvent?: string;
  active?: boolean;
}

@Component({
  selector: "app-workflows",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink],
  template: `
    <div class="space-y-6">
      <h1 class="text-xl font-semibold text-slate-900" i18n="@@workflows.title">Workflows</h1>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 class="text-sm font-semibold text-slate-900">Trigger</h2>
        <p class="mt-1 text-sm text-slate-600">Choose the entity event that starts this rule.</p>
      </section>
      <div class="ml-4 border-l-2 border-slate-300 pl-4">
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 class="text-sm font-semibold text-slate-900">Conditions</h2>
          <p class="mt-1 text-sm text-slate-600">ALL matching conditions must pass before actions run.</p>
        </section>
      </div>
      <div class="ml-4 border-l-2 border-slate-300 pl-4">
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 class="text-sm font-semibold text-slate-900">Actions</h2>
          <form class="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3" [formGroup]="form" (ngSubmit)="create()">
            <input
              formControlName="name"
              class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              placeholder="Rule name"
            />
            <select
              formControlName="triggerEvent"
              class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            >
              <option value="record.created">record.created</option>
              <option value="record.updated">record.updated</option>
              <option value="status.changed">status.changed</option>
            </select>
            <button
              type="submit"
              class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800"
            >
              Save workflow
            </button>
          </form>
        </section>
      </div>

      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 class="text-sm font-semibold text-slate-900">Saved rules</h2>
        <ul class="mt-3 space-y-2 text-sm text-slate-700">
          @for (rule of rules(); track rule.id) {
            <li class="flex justify-between border-b border-slate-100 py-2">
              <a class="text-sky-700" [routerLink]="['/settings/workflows', rule.id]">{{ rule.name }}</a>
              <span class="font-mono text-sm text-slate-600">{{ rule.triggerEvent || rule.trigger_event }}</span>
            </li>
          }
        </ul>
      </section>
    </div>
  `,
})
export class WorkflowsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  readonly rules = signal<WorkflowRow[]>([]);
  readonly error = signal<string | null>(null);
  readonly form = this.fb.nonNullable.group({
    name: ["", Validators.required],
    triggerEvent: ["record.created", Validators.required],
  });

  ngOnInit(): void {
    this.reload();
  }

  reload(): void {
    this.http.get<{ items: WorkflowRow[] }>(`${environment.apiBaseUrl}/workflows`).subscribe({
      next: (res) => this.rules.set(res.items ?? []),
      error: () => this.error.set("Unable to load workflows."),
    });
  }

  create(): void {
    if (this.form.invalid) return;
    const value = this.form.getRawValue();
    this.http
      .post(`${environment.apiBaseUrl}/workflows`, {
        name: value.name,
        triggerEvent: value.triggerEvent,
        actions: [{ type: "emit_event", value: "workflow.created" }],
      })
      .subscribe({
        next: () => {
          this.form.reset({ name: "", triggerEvent: "record.created" });
          this.reload();
        },
        error: () => this.error.set("Unable to save the workflow."),
      });
  }
}
