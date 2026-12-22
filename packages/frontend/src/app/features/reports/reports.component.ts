import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnInit,
  ViewChild,
  inject,
  signal,
} from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { Chart, registerables } from "chart.js";
import { environment } from "../../../environments/environment";

Chart.register(...registerables);

interface ReportRow {
  id: string;
  name: string;
  entityKey: string;
  visibility: string;
}

interface ReportRun {
  name: string;
  chartType: "table" | "bar" | "line";
  rowCount: number;
  truncated: boolean;
  rows: Array<Record<string, unknown>>;
  groups: Array<{ key: string; count: number }>;
}

@Component({
  selector: "app-reports",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, ScrollingModule, RouterLink],
  template: `
    <div class="space-y-6">
      <h1 class="text-xl font-semibold text-slate-900" i18n="@@reports.title">Reports</h1>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-[20rem_1fr]">
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 class="text-sm font-semibold text-slate-900">New report</h2>
          <form class="mt-3 space-y-3" [formGroup]="form" (ngSubmit)="create()">
            <input
              formControlName="name"
              class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              placeholder="Report name"
            />
            <select
              formControlName="entityKey"
              class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            >
              <option value="crm_customer">Customers</option>
              <option value="crm_opportunity">Opportunities</option>
              <option value="crm_order">Orders</option>
              <option value="crm_ticket">Tickets</option>
            </select>
            <select
              formControlName="chartType"
              class="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            >
              <option value="table">Table</option>
              <option value="bar">Bar</option>
              <option value="line">Line</option>
            </select>
            <button
              type="submit"
              class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800"
            >
              Save report
            </button>
          </form>
          <ul class="mt-4 space-y-2">
            @for (report of reports(); track report.id) {
              <li>
                <a class="text-sm text-sky-700" [routerLink]="['/reports', report.id]">{{ report.name }}</a>
                <button type="button" class="ml-2 text-sm text-slate-600" (click)="run(report.id)">Run</button>
              </li>
            }
          </ul>
        </section>

        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 class="text-sm font-semibold text-slate-900">Preview</h2>
          @if (runResult(); as result) {
            @if (result.truncated) {
              <p class="mt-2 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600">Row cap reached. Results are truncated.</p>
            }
            <canvas #chartCanvas class="mt-3 max-h-64 w-full"></canvas>
            <cdk-virtual-scroll-viewport itemSize="40" class="mt-4 h-64 w-full">
              <div *cdkVirtualFor="let row of result.rows" class="border-b border-slate-100 px-2 py-2 font-mono text-sm">
                {{ row["id"] }} · {{ row["name"] || row["title"] || row["statusKey"] || row["status"] }}
              </div>
            </cdk-virtual-scroll-viewport>
          }
        </section>
      </div>
    </div>
  `,
})
export class ReportsComponent implements OnInit, AfterViewInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  @ViewChild("chartCanvas") chartCanvas?: ElementRef<HTMLCanvasElement>;
  readonly reports = signal<ReportRow[]>([]);
  readonly runResult = signal<ReportRun | null>(null);
  readonly error = signal<string | null>(null);
  private chart: Chart | null = null;

  readonly form = this.fb.nonNullable.group({
    name: ["", Validators.required],
    entityKey: ["crm_customer", Validators.required],
    chartType: ["bar" as "table" | "bar" | "line", Validators.required],
  });

  ngOnInit(): void {
    this.reload();
  }

  ngAfterViewInit(): void {
    this.renderChart();
  }

  reload(): void {
    this.http.get<{ data: ReportRow[] }>(`${environment.apiBaseUrl}/reports`).subscribe({
      next: (res) => this.reports.set(res.data ?? []),
      error: () => this.error.set("Unable to load reports."),
    });
  }

  create(): void {
    if (this.form.invalid) return;
    const value = this.form.getRawValue();
    this.http
      .post(`${environment.apiBaseUrl}/reports`, {
        name: value.name,
        entityKey: value.entityKey,
        visibility: "personal",
        spec: { chartType: value.chartType, groupBy: ["statusKey"] },
      })
      .subscribe({
        next: () => {
          this.form.reset({ name: "", entityKey: "crm_customer", chartType: "bar" });
          this.reload();
        },
        error: () => this.error.set("Unable to save the report."),
      });
  }

  run(id: string): void {
    this.http.post<ReportRun>(`${environment.apiBaseUrl}/reports/${id}/run`, {}).subscribe({
      next: (res) => {
        this.runResult.set(res);
        queueMicrotask(() => this.renderChart());
      },
      error: () => this.error.set("Unable to run the report."),
    });
  }

  private renderChart(): void {
    const result = this.runResult();
    const canvas = this.chartCanvas?.nativeElement;
    if (!result || !canvas || result.chartType === "table") return;
    this.chart?.destroy();
    const labels = result.groups.length > 0 ? result.groups.map((g) => g.key) : result.rows.map((_, i) => String(i + 1));
    const values = result.groups.length > 0 ? result.groups.map((g) => g.count) : result.rows.map(() => 1);
    this.chart = new Chart(canvas, {
      type: result.chartType,
      data: {
        labels,
        datasets: [{ data: values, backgroundColor: "#0369a1", borderColor: "#0369a1" }],
      },
      options: {
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: "#475569" }, grid: { color: "#e2e8f0" } },
          y: { ticks: { color: "#475569" }, grid: { color: "#e2e8f0" } },
        },
      },
    });
  }
}
