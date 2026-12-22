import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { environment } from "../../../environments/environment";

interface NodeRow {
  id: string;
  name: string;
  status: string;
  checkType?: string;
  check_type?: string;
}

@Component({
  selector: "app-nodes",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, ScrollingModule],
  template: `
    <div class="space-y-6">
      <h1 class="text-xl font-semibold text-slate-900" i18n="@@nodes.title">Monitoring</h1>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 class="text-sm font-semibold text-slate-900">Add node</h2>
        <form class="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2" [formGroup]="form" (ngSubmit)="create()">
          <input
            formControlName="name"
            class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            placeholder="Node name"
          />
          <input
            formControlName="target"
            class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            placeholder="https://status.example.com"
          />
          <button
            type="submit"
            class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800"
          >
            Create node
          </button>
        </form>
      </section>

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96 w-full">
          <div
            *cdkVirtualFor="let node of nodes()"
            class="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm"
          >
            <span>{{ node.name }}</span>
            <span
              class="inline-flex items-center gap-2 rounded-md px-2 py-1 text-sm"
              [class]="statusClass(node.status)"
            >
              <span class="h-2 w-2 rounded-full bg-current" aria-hidden="true"></span>
              {{ node.status }}
            </span>
          </div>
        </cdk-virtual-scroll-viewport>
      </div>
    </div>
  `,
})
export class NodesComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  readonly nodes = signal<NodeRow[]>([]);
  readonly error = signal<string | null>(null);
  readonly form = this.fb.nonNullable.group({
    name: ["", Validators.required],
    target: ["", Validators.required],
  });

  ngOnInit(): void {
    this.reload();
  }

  reload(): void {
    this.http.get<{ data: NodeRow[] }>(`${environment.apiBaseUrl}/nodes`).subscribe({
      next: (res) => this.nodes.set(res.data ?? []),
      error: () => this.error.set("Unable to load monitored nodes."),
    });
  }

  create(): void {
    if (this.form.invalid) return;
    const value = this.form.getRawValue();
    this.http
      .post(`${environment.apiBaseUrl}/nodes`, {
        name: value.name,
        kind: "website",
        checkType: "http",
        target: value.target,
        checkIntervalSeconds: 60,
      })
      .subscribe({
        next: () => {
          this.form.reset({ name: "", target: "" });
          this.reload();
        },
        error: () => this.error.set("Unable to create the node."),
      });
  }

  statusClass(status: string): string {
    if (status === "up") return "bg-emerald-50 text-emerald-700";
    if (status === "down") return "bg-red-50 text-red-700";
    if (status === "degraded") return "bg-amber-50 text-amber-700";
    return "bg-slate-100 text-slate-600";
  }
}
