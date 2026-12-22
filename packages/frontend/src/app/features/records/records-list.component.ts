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

@Component({
  selector: "app-records-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScrollingModule, ReactiveFormsModule, CanDirective, DynamicFormComponent],
  template: `
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 class="text-xl font-semibold text-slate-900 font-mono">{{ entityKey() }}</h1>
          <p class="mt-1 text-sm text-slate-600" i18n="@@records.subtitle">
            Metadata-driven records with saved views and field-level access.
          </p>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            (click)="showFilters.set(!showFilters())"
            class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
            i18n="@@records.filtersBtn"
          >
            Filters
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
        <div class="bg-slate-100 px-4 py-2.5 text-xs font-semibold uppercase text-slate-700 grid grid-cols-3 gap-4 border-b border-slate-200">
          <span>Title</span>
          <span>Attributes</span>
          <span>ID</span>
        </div>
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96">
          <div
            *cdkVirtualFor="let row of records()"
            class="grid grid-cols-3 gap-4 px-4 py-3 text-sm border-b border-slate-200 hover:bg-slate-50"
          >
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
  readonly showFilters = signal(false);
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
    this.http
      .post(`${environment.apiBaseUrl}/records/${this.entityKey()}`, raw)
      .subscribe(() => {
        this.showCreate.set(false);
        this.load();
      });
  }

  formatAttrs(attrs?: Record<string, unknown>): string {
    return attrs ? JSON.stringify(attrs) : "{}";
  }
}
