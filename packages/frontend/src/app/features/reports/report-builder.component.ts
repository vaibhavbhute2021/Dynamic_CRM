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
import { ActivatedRoute, RouterLink } from "@angular/router";
import { Chart, registerables } from "chart.js";
import { environment } from "../../../environments/environment";

Chart.register(...registerables);

interface ReportDef {
  id: string;
  name: string;
  entityKey: string;
  spec: {
    chartType?: "table" | "bar" | "line";
    groupBy?: string[];
    aggregates?: Array<{ field: string; fn: string }>;
  };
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
  selector: "app-report-builder",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, ScrollingModule, RouterLink],
  template: `
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <h1 class="text-xl font-semibold text-slate-900">Report builder</h1>
        <a routerLink="/reports" class="text-sm text-sky-700">Back to reports</a>
      </div>
      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-[20rem_1fr]">
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 class="text-sm font-semibold text-slate-900">Configuration</h2>
          <form class="mt-3 space-y-3" [formGroup]="form">
            <select formControlName="entityKey" class="w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
              <option value="crm_customer">Customers</option>
              <option value="crm_opportunity">Opportunities</option>
              <option value="crm_order">Orders</option>
              <option value="crm_ticket">Tickets</option>
            </select>
            <select formControlName="groupBy" class="w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
              <option value="statusKey">statusKey</option>
              <option value="status">status</option>
            </select>
            <select formControlName="aggregate" class="w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
              <option value="count">count</option>
              <option value="sum">sum</option>
              <option value="avg">avg</option>
              <option value="min">min</option>
              <option value="max">max</option>
            </select>
            <select formControlName="chartType" class="w-full rounded-md border border-slate-300 px-3 py-2 text-sm">
              <option value="table">Table</option>
              <option value="bar">Bar</option>
              <option value="line">Line</option>
            </select>
            <button type="button" class="rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800" (click)="run()">
              Run preview
            </button>
            <button type="button" class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" (click)="schedule()">
              Schedule
            </button>
          </form>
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
            <table class="sr-only">
              <caption>Accessible report rows</caption>
              @for (row of result.rows; track row["id"]) {
                <tr><td>{{ row["id"] }}</td></tr>
              }
            </table>
          }
        </section>
      </div>
    </div>
  `,
})
export class ReportBuilderComponent implements OnInit, AfterViewInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  @ViewChild("chartCanvas") chartCanvas?: ElementRef<HTMLCanvasElement>;
  readonly runResult = signal<ReportRun | null>(null);
  readonly error = signal<string | null>(null);
  readonly form = this.fb.nonNullable.group({
    entityKey: ["crm_customer", Validators.required],
    groupBy: ["statusKey", Validators.required],
    aggregate: ["count", Validators.required],
    chartType: ["bar" as "table" | "bar" | "line", Validators.required],
  });
  private chart: Chart | null = null;
  private id = "";

  ngOnInit(): void {
    this.id = this.route.snapshot.paramMap.get("id") ?? "";
    if (!this.id) return;
    this.http.get<ReportDef>(`${environment.apiBaseUrl}/reports/${this.id}`).subscribe({
      next: (report) => {
        this.form.patchValue({
          entityKey: report.entityKey,
          groupBy: report.spec.groupBy?.[0] ?? "statusKey",
          aggregate: report.spec.aggregates?.[0]?.fn ?? "count",
          chartType: report.spec.chartType ?? "bar",
        });
        this.run();
      },
      error: () => this.error.set("Unable to load the report."),
    });
  }

  ngAfterViewInit(): void {
    this.renderChart();
  }

  run(): void {
    this.http.post<ReportRun>(`${environment.apiBaseUrl}/reports/${this.id}/run`, {}).subscribe({
      next: (res) => {
        this.runResult.set(res);
        queueMicrotask(() => this.renderChart());
      },
      error: () => this.error.set("Unable to run the report."),
    });
  }

  schedule(): void {
    this.http
      .post(`${environment.apiBaseUrl}/reports/${this.id}/schedule`, {
        cronExpr: "0 8 * * 1",
        recipientEmails: ["reports@example.com"],
        format: "csv",
      })
      .subscribe({
        error: () => this.error.set("Unable to schedule the report."),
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
      data: { labels, datasets: [{ data: values, backgroundColor: "#0369a1", borderColor: "#0369a1" }] },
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
