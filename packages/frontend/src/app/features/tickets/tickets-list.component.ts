import { ScrollingModule } from "@angular/cdk/scrolling";
import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { environment } from "../../../environments/environment";

interface TicketRow {
  id: string;
  title: string;
  priority: string;
  status_key: string;
  response_breached: boolean;
  resolution_breached: boolean;
}

@Component({
  selector: "app-tickets-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScrollingModule],
  template: `
    <div class="space-y-6">
      <div>
        <h1 class="text-xl font-semibold text-slate-900" i18n="@@tickets.title">Service Desk Tickets</h1>
        <p class="mt-1 text-sm text-slate-600" i18n="@@tickets.subtitle">
          Track support tickets, SLA deadlines, and breach status.
        </p>
      </div>

      @if (error()) {
        <div class="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{{ error() }}</div>
      }

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div class="border-b border-slate-200 px-4 py-3 flex items-center justify-between">
          <h2 class="text-sm font-semibold text-slate-900" i18n="@@tickets.listTitle">Tickets</h2>
          <span class="font-mono text-xs text-slate-500">{{ tickets().length }}</span>
        </div>
        <cdk-virtual-scroll-viewport itemSize="48" class="h-96 w-full">
          <div
            *cdkVirtualFor="let tk of tickets()"
            class="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="truncate font-medium text-slate-900">{{ tk.title }}</span>
              <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-mono text-slate-700">
                {{ tk.priority }}
              </span>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              @if (tk.response_breached || tk.resolution_breached) {
                <span class="rounded-md bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">SLA Breached</span>
              }
              <span class="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800">
                {{ tk.status_key }}
              </span>
            </div>
          </div>
        </cdk-virtual-scroll-viewport>
      </div>
    </div>
  `,
})
export class TicketsListComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly tickets = signal<TicketRow[]>([]);
  readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.http
      .get<{ items: TicketRow[] }>(`${environment.apiBaseUrl}/tickets`, { withCredentials: true })
      .subscribe({
        next: (res) => this.tickets.set(res.items),
        error: () => this.error.set("Unable to load tickets"),
      });
  }
}
