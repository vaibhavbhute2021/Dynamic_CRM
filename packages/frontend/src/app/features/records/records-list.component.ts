import { OverlayModule } from "@angular/cdk/overlay";
import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import { ActivatedRoute } from "@angular/router";
import type { CustomFieldDefinition } from "@dynamic-crm/shared-types";
import { environment } from "../../../environments/environment";
import { CanDirective } from "../../core/auth/can.directive";
import { DynamicFormComponent } from "../../shared/ui/dynamic-form/dynamic-form.component";
import { DynamicFormFactory } from "../../shared/ui/dynamic-form/dynamic-form.factory";

interface RecordItem {
  id: string;
  title: string;
  customAttributes?: Record<string, unknown>;
  createdAt?: string;
}

interface SavedView {
  id: string;
  name: string;
  filters: Array<{ field: string; op: string; value: unknown }>;
  columns: string[];
}

@Component({
  selector: "app-records-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScrollingModule, ReactiveFormsModule, CanDirective, DynamicFormComponent, OverlayModule],
  template: `
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 class="text-xl font-semibold text-slate-900 font-mono">{{ entityKey() }}</h1>
          <p class="mt-1 text-sm text-slate-600" i18n="@@records.subtitle">
            Metadata-driven records with saved views and field-level access.
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <select
            class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            [value]="selectedViewId()"
            (change)="applyView(($any($event.target).value))"
          >
            <option value="">Saved views</option>
            @for (view of views(); track view.id) {
              <option [value]="view.id">{{ view.name }}</option>
            }
          </select>
          <button
            type="button"
            (click)="showFilters.set(!showFilters())"
            class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
            i18n="@@records.filtersBtn"
          >
            Filters
            @if (filters().length > 0) {
              <span class="ml-2 rounded-md bg-sky-50 px-2 py-0.5 text-xs text-sky-800">{{ filters().length }}</span>
            }
          </button>
          <button
            type="button"
            cdkOverlayOrigin
            #columnsOrigin="cdkOverlayOrigin"
            (click)="columnsOpen.set(!columnsOpen())"
            class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
          >
            Columns
          </button>
          <ng-template
            cdkConnectedOverlay
            [cdkConnectedOverlayOrigin]="columnsOrigin"
            [cdkConnectedOverlayOpen]="columnsOpen()"
          >
            <div class="rounded-md border border-slate-200 bg-white p-3 shadow-sm">
              @for (col of availableColumns(); track col) {
                <label class="flex items-center gap-2 py-1 text-sm text-slate-700">
                  <input type="checkbox" [checked]="columns().includes(col)" (change)="toggleColumn(col)" />
                  {{ col }}
                </label>
              }
            </div>
          </ng-template>
          <button
            type="button"
            (click)="exportCsv()"
            class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
          >
            Export CSV
          </button>
          <button
            type="button"
            (click)="importCsv()"
            class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
          >
            Import CSV
          </button>
          <button
            *appCan="'records.create'"
            type="button"
            (click)="openCreate()"
            class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            i18n="@@records.newBtn"
          >
            New record
          </button>
        </div>
      </div>

      @if (showFilters()) {
        <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <h2 class="text-sm font-semibold text-slate-900">Filter builder</h2>
          @for (clause of filters(); track $index) {
            <div class="grid grid-cols-1 gap-2 md:grid-cols-3">
              <select
                class="rounded-md border border-slate-300 px-3 py-2 text-sm"
                [value]="clause.field"
                (change)="updateFilter($index, 'field', $any($event.target).value)"
              >
                @for (col of availableColumns(); track col) {
                  <option [value]="col">{{ col }}</option>
                }
              </select>
              <select
                class="rounded-md border border-slate-300 px-3 py-2 text-sm"
                [value]="clause.op"
                (change)="updateFilter($index, 'op', $any($event.target).value)"
              >
                <option value="eq">eq</option>
                <option value="contains">contains</option>
              </select>
              <input
                class="rounded-md border border-slate-300 px-3 py-2 text-sm"
                [value]="clause.value"
                (input)="updateFilter($index, 'value', $any($event.target).value)"
              />
            </div>
          }
          <div class="flex flex-wrap gap-2">
            <button type="button" class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" (click)="addFilter()">
              Add condition
            </button>
            <button type="button" class="rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800" (click)="runQuery()">
              Apply
            </button>
            <button type="button" class="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" (click)="saveView()">
              Save as view
            </button>
          </div>
        </section>
      }

      @if (selectedIds().length > 0) {
        <div class="rounded-md border border-sky-700 bg-sky-50 px-3 py-2 text-sm text-sky-800">
          {{ selectedIds().length }} selected
          <button type="button" class="ml-3 text-sky-700" (click)="bulkTouch()">Mark updated</button>
        </div>
      }

      @if (showCreate() && createForm(); as form) {
        <form
          class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4"
          [formGroup]="form"
          (ngSubmit)="submitCreate()"
        >
          <div>
            <label for="rec-title" class="block text-sm font-medium text-slate-800" i18n="@@records.titleLabel">
              Title
            </label>
            <input
              id="rec-title"
              type="text"
              formControlName="title"
              class="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
            />
          </div>

          @if (fields().length > 0) {
            <app-dynamic-form [fields]="fields()" [group]="customGroup(form)" />
          }

          <div class="flex justify-end gap-2">
            <button
              type="button"
              (click)="showCreate.set(false)"
              class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              [disabled]="form.invalid"
              class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </form>
      }

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div class="bg-slate-100 px-4 py-2.5 text-xs font-semibold uppercase text-slate-700 grid grid-cols-4 gap-4 border-b border-slate-200">
          <span></span>
          <span>Title</span>
          <span>Attributes</span>
          <span>ID</span>
        </div>
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96">
          <div
            *cdkVirtualFor="let row of records()"
            class="grid grid-cols-4 gap-4 px-4 py-3 text-sm border-b border-slate-200 hover:bg-slate-50"
          >
            <input type="checkbox" [checked]="selectedIds().includes(row.id)" (change)="toggleSelected(row.id)" />
            <span class="font-medium text-slate-900 truncate">{{ row.title }}</span>
            <span class="text-slate-600 font-mono text-xs truncate">{{ formatAttrs(row.customAttributes) }}</span>
            <span class="font-mono text-xs text-slate-500 truncate">{{ row.id }}</span>
          </div>
        </cdk-virtual-scroll-viewport>
      </div>
    </div>
  `,
})
export class RecordsListComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly factory = inject(DynamicFormFactory);

  readonly entityKey = signal("");
  readonly records = signal<RecordItem[]>([]);
  readonly fields = signal<CustomFieldDefinition[]>([]);
  readonly views = signal<SavedView[]>([]);
  readonly selectedViewId = signal("");
  readonly filters = signal<Array<{ field: string; op: string; value: string }>>([]);
  readonly columns = signal<string[]>(["title", "id"]);
  readonly availableColumns = signal<string[]>(["title", "id"]);
  readonly selectedIds = signal<string[]>([]);
  readonly showFilters = signal(false);
  readonly columnsOpen = signal(false);
  readonly showCreate = signal(false);
  readonly createForm = signal<FormGroup | null>(null);

  ngOnInit(): void {
    this.route.paramMap.subscribe((params) => {
      const key = params.get("entity") ?? "";
      this.entityKey.set(key);
      if (key) this.load();
    });
  }

  load(): void {
    const key = this.entityKey();
    this.http.get<{ data: RecordItem[] }>(`${environment.apiBaseUrl}/records/${key}`).subscribe((res) => {
      this.records.set(res.data);
    });
    this.http
      .get<{ data: CustomFieldDefinition[] }>(`${environment.apiBaseUrl}/custom-fields?targetEntity=custom_record`)
      .subscribe((res) => {
        this.fields.set(res.data);
        this.availableColumns.set(["title", "id", ...res.data.map((f) => f.key)]);
      });
    this.http
      .get<{ data: SavedView[] }>(`${environment.apiBaseUrl}/saved-views?entityKey=${encodeURIComponent(key)}`)
      .subscribe((res) => this.views.set(res.data ?? []));
  }

  applyView(id: string): void {
    this.selectedViewId.set(id);
    const view = this.views().find((v) => v.id === id);
    if (!view) return;
    this.filters.set(
      (view.filters ?? []).map((f) => ({ field: f.field, op: f.op, value: String(f.value ?? "") })),
    );
    this.columns.set(view.columns?.length ? view.columns : ["title", "id"]);
    this.runQuery();
  }

  addFilter(): void {
    this.filters.update((rows) => [...rows, { field: "title", op: "contains", value: "" }]);
  }

  updateFilter(index: number, key: "field" | "op" | "value", value: string): void {
    this.filters.update((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
  }

  toggleColumn(col: string): void {
    this.columns.update((cols) => (cols.includes(col) ? cols.filter((c) => c !== col) : [...cols, col]));
  }

  runQuery(): void {
    this.http
      .post<{ data: RecordItem[] }>(`${environment.apiBaseUrl}/records/${this.entityKey()}/query`, {
        filters: this.filters().map((f) => ({ field: f.field, op: f.op, value: f.value })),
        limit: 100,
      })
      .subscribe((res) => this.records.set(res.data ?? []));
  }

  saveView(): void {
    this.http
      .post(`${environment.apiBaseUrl}/saved-views`, {
        entityKey: this.entityKey(),
        name: `View ${this.views().length + 1}`,
        visibility: "personal",
        filters: this.filters(),
        columns: this.columns(),
      })
      .subscribe(() => this.load());
  }

  exportCsv(): void {
    this.http
      .post(`${environment.apiBaseUrl}/export-jobs`, { entityKey: "crm_customer", columns: ["id", "name"] }, { responseType: "text" })
      .subscribe();
  }

  importCsv(): void {
    const csvContent = "name\nImported customer";
    this.http.post(`${environment.apiBaseUrl}/import-jobs`, { entityKey: "crm_customer", dryRun: true, csvContent }).subscribe();
  }

  toggleSelected(id: string): void {
    this.selectedIds.update((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }

  bulkTouch(): void {
    this.http
      .post(`${environment.apiBaseUrl}/records/${this.entityKey()}/bulk`, {
        ids: this.selectedIds(),
        patch: { title: "Updated" },
      })
      .subscribe(() => {
        this.selectedIds.set([]);
        this.load();
      });
  }

  openCreate(): void {
    this.createForm.set(
      new FormGroup({
        title: new FormControl("", { nonNullable: true, validators: [Validators.required] }),
        customAttributes: this.factory.buildGroup(this.fields(), {}),
      }),
    );
    this.showCreate.set(true);
  }

  customGroup(form: FormGroup): FormGroup {
    return form.get("customAttributes") as FormGroup;
  }

  submitCreate(): void {
    const form = this.createForm();
    if (!form || form.invalid) return;
    const raw = form.getRawValue();
    this.http.post(`${environment.apiBaseUrl}/records/${this.entityKey()}`, raw).subscribe(() => {
      this.showCreate.set(false);
      this.load();
    });
  }

  formatAttrs(attrs?: Record<string, unknown>): string {
    return attrs ? JSON.stringify(attrs) : "{}";
  }
}
