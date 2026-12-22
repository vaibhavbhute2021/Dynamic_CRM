import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { environment } from "../../../environments/environment";
import { CanDirective } from "../../core/auth/can.directive";

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  hsn_sac_code?: string;
  tax_rate_bps: number;
  default_unit_price_minor: string;
  currency_code: string;
  active: boolean;
}

@Component({
  selector: "app-orders-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, ScrollingModule, CanDirective],
  template: `
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold text-slate-900" i18n="@@orders.title">Orders &amp; Catalog</h1>
          <p class="mt-1 text-sm text-slate-600" i18n="@@orders.subtitle">
            Manage GST-ready product catalog, quotes, orders, and invoices.
          </p>
        </div>
        <button
          *appCan="'products.create'"
          type="button"
          (click)="showProductForm.set(!showProductForm())"
          class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800"
          i18n="@@orders.newProduct"
        >
          New Product
        </button>
      </div>

      @if (showProductForm()) {
        <form
          [formGroup]="productForm"
          (ngSubmit)="createProduct()"
          class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4"
        >
          <h2 class="text-sm font-semibold text-slate-900" i18n="@@orders.createProductHeading">Create Product</h2>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div>
              <label class="block text-sm font-medium text-slate-700" i18n="@@orders.sku">SKU</label>
              <input
                formControlName="sku"
                class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <div>
              <label class="block text-sm font-medium text-slate-700" i18n="@@orders.name">Name</label>
              <input
                formControlName="name"
                class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <div>
              <label class="block text-sm font-medium text-slate-700" i18n="@@orders.gstBps">GST Rate (bps)</label>
              <input
                type="number"
                formControlName="gstRateBps"
                class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <div>
              <label class="block text-sm font-medium text-slate-700" i18n="@@orders.unitPriceMinor">Unit Price (minor)</label>
              <input
                type="number"
                formControlName="unitPriceMinor"
                class="mt-1 block w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm font-mono focus:border-sky-700 focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              (click)="showProductForm.set(false)"
              class="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              i18n="@@common.cancel"
            >
              Cancel
            </button>
            <button
              type="submit"
              [disabled]="productForm.invalid"
              class="rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50"
              i18n="@@common.save"
            >
              Save
            </button>
          </div>
        </form>
      }

      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div class="border-b border-slate-200 px-4 py-3 flex items-center justify-between">
          <h2 class="text-sm font-semibold text-slate-900" i18n="@@orders.catalogTitle">Products</h2>
          <span class="font-mono text-xs text-slate-500">{{ products().length }}</span>
        </div>
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96 w-full">
          <div
            *cdkVirtualFor="let p of products()"
            class="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="font-mono text-xs text-slate-600">{{ p.sku }}</span>
              <span class="truncate font-medium text-slate-900">{{ p.name }}</span>
            </div>
            <div class="flex items-center gap-4 shrink-0 font-mono text-sm">
              <span class="text-slate-600">{{ p.tax_rate_bps / 100 }}% GST</span>
              <span class="text-slate-900">{{ p.currency_code }} {{ p.default_unit_price_minor }}</span>
              <span
                class="rounded-md px-2 py-0.5 text-xs font-sans font-medium"
                [class]="p.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'"
              >
                {{ p.active ? 'Active' : 'Inactive' }}
              </span>
            </div>
          </div>
        </cdk-virtual-scroll-viewport>
      </div>
    </div>
  `,
})
export class OrdersListComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);

  readonly products = signal<ProductRow[]>([]);
  readonly showProductForm = signal(false);
  readonly error = signal<string | null>(null);

  readonly productForm = this.fb.nonNullable.group({
    sku: ["", [Validators.required]],
    name: ["", [Validators.required]],
    gstRateBps: [1800, [Validators.required, Validators.min(0)]],
    unitPriceMinor: [100000, [Validators.required, Validators.min(0)]],
  });

  ngOnInit(): void {
    this.loadProducts();
  }

  loadProducts(): void {
    this.http
      .get<{ data: ProductRow[] }>(`${environment.apiBaseUrl}/products`, { withCredentials: true })
      .subscribe({
        next: (res) => this.products.set(res.data),
        error: () => this.error.set("Unable to load products"),
      });
  }

  createProduct(): void {
    if (this.productForm.invalid) return;
    const val = this.productForm.getRawValue();
    this.http
      .post<ProductRow>(
        `${environment.apiBaseUrl}/products`,
        {
          sku: val.sku,
          name: val.name,
          kind: "hardware",
          trackInventory: true,
          taxRateBps: Number(val.gstRateBps),
          defaultUnitPriceMinor: Number(val.unitPriceMinor),
        },
        { withCredentials: true },
      )
      .subscribe({
        next: () => {
          this.showProductForm.set(false);
          this.productForm.reset({ sku: "", name: "", gstRateBps: 1800, unitPriceMinor: 100000 });
          this.loadProducts();
        },
        error: () => this.error.set("Unable to create product"),
      });
  }
}
