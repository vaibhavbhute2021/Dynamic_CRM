import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import type { CustomFieldDefinition } from "@dynamic-crm/shared-types";
import { environment } from "../../../environments/environment";
import { CanDirective } from "../../core/auth/can.directive";
import { DynamicFormComponent } from "../../shared/ui/dynamic-form/dynamic-form.component";
import { DynamicFormFactory } from "../../shared/ui/dynamic-form/dynamic-form.factory";

interface CustomerSummary {
  id: string;
  name: string;
  statusKey: string;
  currencyCode: string;
}

@Component({
  selector: "app-customers-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScrollingModule, ReactiveFormsModule, CanDirective, DynamicFormComponent],
  template: `
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-xl font-semibold text-slate-900" i18n="@@customers.title">Customers</h1>
          <p class="mt-1 text-sm text-slate-600" i18n="@@customers.subtitle">
            Client accounts, contacts, and custom attributes.
          </p>
        </div>
        <button
          *appCan="'customers.create'"
          type="button"
          (click)="openCreate()"
          class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
          i18n="@@customers.newBtn"
        >
          New customer
        </button>
      </div>

      @if (showCreate() && form(); as f) {
        <form
          class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4"
          [formGroup]="f"
          (ngSubmit)="submit()"
        >
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label for="cust-name" class="block text-sm font-medium text-slate-800">Name</label>
              <input
                id="cust-name"
                type="text"
                formControlName="name"
                class="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <div>
              <label for="cust-cur" class="block text-sm font-medium text-slate-800">Currency</label>
              <input
                id="cust-cur"
                type="text"
                formControlName="currencyCode"
                class="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
          </div>

          @if (fields().length > 0) {
            <app-dynamic-form [fields]="fields()" [group]="customGroup(f)" />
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
              [disabled]="f.invalid"
              class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:opacity-50"
            >
              Create
            </button>
          </div>
        </form>
      }

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div class="bg-slate-100 px-4 py-2.5 text-xs font-semibold uppercase text-slate-700 grid grid-cols-3 gap-4 border-b border-slate-200">
          <span>Account</span>
          <span>Status</span>
          <span>Currency</span>
        </div>
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96">
          <div
            *cdkVirtualFor="let c of customers()"
            class="grid grid-cols-3 gap-4 px-4 py-3 text-sm border-b border-slate-200 hover:bg-slate-50"
          >
            <span class="font-medium text-slate-900">{{ c.name }}</span>
            <span>
              <span class="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700">{{ c.statusKey }}</span>
            </span>
            <span class="font-mono text-sm text-slate-700">{{ c.currencyCode }}</span>
          </div>
        </cdk-virtual-scroll-viewport>
      </div>
    </div>
  `,
})
export class CustomersListComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly factory = inject(DynamicFormFactory);

  readonly customers = signal<CustomerSummary[]>([]);
  readonly fields = signal<CustomFieldDefinition[]>([]);
  readonly showCreate = signal(false);
  readonly form = signal<FormGroup | null>(null);

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.http.get<{ data: CustomerSummary[] }>(`${environment.apiBaseUrl}/customers`).subscribe((res) => {
      this.customers.set(res.data);
    });
    this.http
      .get<{ data: CustomFieldDefinition[] }>(`${environment.apiBaseUrl}/custom-fields?targetEntity=crm_customer`)
      .subscribe((res) => {
        this.fields.set(res.data);
      });
  }

  openCreate(): void {
    this.form.set(
      new FormGroup({
        name: new FormControl("", { nonNullable: true, validators: [Validators.required] }),
        currencyCode: new FormControl("INR", { nonNullable: true, validators: [Validators.required] }),
        customAttributes: this.factory.buildGroup(this.fields(), {}),
      }),
    );
    this.showCreate.set(true);
  }

  customGroup(form: FormGroup): FormGroup {
    return form.get("customAttributes") as FormGroup;
  }

  submit(): void {
    const f = this.form();
    if (!f || f.invalid) return;
    this.http.post(`${environment.apiBaseUrl}/customers`, f.getRawValue()).subscribe(() => {
      this.showCreate.set(false);
      this.load();
    });
  }
}
