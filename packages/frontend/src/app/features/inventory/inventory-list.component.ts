import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { environment } from "../../../environments/environment";

interface StockLevelRow {
  id: string;
  sku: string;
  product_name: string;
  warehouse_code: string;
  location_code: string;
  on_hand: string;
  reserved: string;
  available: string;
}

@Component({
  selector: "app-inventory-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScrollingModule],
  template: `
    <div class="space-y-6">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold text-slate-900" i18n="@@inventory.title">Inventory &amp; Warehouses</h1>
          <p class="mt-1 text-sm text-slate-600" i18n="@@inventory.subtitle">
            Real-time stock levels, reservations, and append-only ledger verification.
          </p>
        </div>
        <button
          type="button"
          (click)="reconcile()"
          class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
          i18n="@@inventory.reconcileButton"
        >
          Verify Ledger Parity
        </button>
      </div>

      @if (reconcileMessage()) {
        <div
          class="rounded-md px-3 py-2 text-sm"
          [class]="reconcileBalanced() ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'"
        >
          {{ reconcileMessage() }}
        </div>
      }

      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div class="border-b border-slate-200 px-4 py-3 flex items-center justify-between">
          <h2 class="text-sm font-semibold text-slate-900" i18n="@@inventory.stockLevelsTitle">Stock Levels</h2>
          <span class="font-mono text-xs text-slate-500">{{ stockLevels().length }}</span>
        </div>
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96 w-full">
          <div
            *cdkVirtualFor="let row of stockLevels()"
            class="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="font-mono text-xs text-slate-600">{{ row.sku }}</span>
              <span class="truncate font-medium text-slate-900">{{ row.product_name }}</span>
              <span class="font-mono text-xs text-slate-500">{{ row.warehouse_code }}/{{ row.location_code }}</span>
            </div>
            <div class="flex items-center gap-4 shrink-0 font-mono text-sm">
              <span class="text-slate-600">On hand: {{ row.on_hand }}</span>
              <span class="text-amber-700">Reserved: {{ row.reserved }}</span>
              <span class="font-semibold text-slate-900">Avail: {{ row.available }}</span>
            </div>
          </div>
        </cdk-virtual-scroll-viewport>
      </div>
    </div>
  `,
})
export class InventoryListComponent implements OnInit {
  private readonly http = inject(HttpClient);

  readonly stockLevels = signal<StockLevelRow[]>([]);
  readonly error = signal<string | null>(null);
  readonly reconcileMessage = signal<string | null>(null);
  readonly reconcileBalanced = signal(true);

  ngOnInit(): void {
    this.http
      .get<{ items: StockLevelRow[] }>(`${environment.apiBaseUrl}/stock-levels`, { withCredentials: true })
      .subscribe({
        next: (res) => this.stockLevels.set(res.items),
        error: () => this.error.set("Unable to load stock levels"),
      });
  }

  reconcile(): void {
    this.http
      .post<{ balanced: boolean; mismatches: unknown[] }>(
        `${environment.apiBaseUrl}/inventory/reconcile`,
        {},
        { withCredentials: true },
      )
      .subscribe({
        next: (res) => {
          this.reconcileBalanced.set(res.balanced);
          this.reconcileMessage.set(
            res.balanced
              ? "Ledger balanced: stock_levels.on_hand matches SUM(stock_movements.qty_delta)."
              : `Ledger mismatch detected (${res.mismatches.length} rows).`,
          );
        },
        error: () => this.error.set("Unable to run ledger reconciliation"),
      });
  }
}
