import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import { environment } from "../environments/environment";
import { AuthApiService } from "./core/auth/auth-api.service";
import { CanDirective } from "./core/auth/can.directive";
import { SessionStore } from "./core/auth/session.store";
import { RealtimeStore } from "./core/realtime/realtime.store";

@Component({
  selector: "app-root",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, CanDirective],
  template: `
    @if (!sessionStore.isAuthenticated()) {
      <router-outlet />
    } @else {
      <div class="min-h-dvh flex bg-slate-50 text-slate-900">
        <aside
          class="hidden md:block w-60 shrink-0 border-r border-slate-200 bg-white"
          aria-label="Primary navigation"
        >
          <div class="flex h-14 items-center border-b border-slate-200 px-4">
            <span class="text-sm font-semibold text-slate-900" i18n="@@shell.brand">Dynamic CRM</span>
          </div>
          <nav class="p-3 space-y-1">
            <a
              routerLink="/"
              routerLinkActive="bg-sky-50 text-sky-800"
              [routerLinkActiveOptions]="{ exact: true }"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.overview"
            >
              Overview
            </a>
            <a
              *appCan="'customers.read'"
              routerLink="/customers"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.customers"
            >
              Customers
            </a>
            <a
              *appCan="'products.read'"
              routerLink="/orders"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.orders"
            >
              Orders &amp; Catalog
            </a>
            <a
              *appCan="'inventory.read'"
              routerLink="/inventory"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.inventory"
            >
              Inventory
            </a>
            <a
              *appCan="'tickets.read'"
              routerLink="/tickets"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.tickets"
            >
              Service Desk
            </a>
            <a
              *appCan="'nodes.read'"
              routerLink="/nodes"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.nodes"
            >
              Monitoring
            </a>
            <a
              *appCan="'reports.read'"
              routerLink="/reports"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.reports"
            >
              Reports
            </a>
            <a
              *appCan="'workflows.read'"
              routerLink="/settings/workflows"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.workflows"
            >
              Workflows
            </a>
            <a
              *appCan="'records.read'"
              routerLink="/records/site"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Records
            </a>
            <a
              *appCan="'custom_fields.read'"
              routerLink="/settings/lifecycles"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Lifecycles
            </a>
            <a
              *appCan="'roles.read'"
              routerLink="/settings/roles"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.roles"
            >
              Roles &amp; Permissions
            </a>
            <a
              *appCan="'billing.read'"
              routerLink="/settings/billing"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              i18n="@@nav.billing"
            >
              Plan &amp; Billing
            </a>
            <a
              *appCan="'support_access.manage'"
              routerLink="/settings/support"
              routerLinkActive="bg-sky-50 text-sky-800"
              class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Support
            </a>
          </nav>
        </aside>

        <div class="flex-1 min-w-0 flex flex-col">
          <header class="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4">
            <button
              type="button"
              class="md:hidden inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              (click)="mobileNavOpen.set(!mobileNavOpen())"
              [attr.aria-expanded]="mobileNavOpen()"
              i18n="@@shell.menuButton"
            >
              Menu
            </button>
            <span class="text-sm text-slate-600">{{ sessionStore.session()?.fullName }}</span>
            <button
              type="button"
              class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              (click)="toggleNotifications()"
            >
              Notifications
              @if (unreadCount() > 0) {
                <span class="ml-2 rounded-md bg-sky-50 px-2 py-0.5 text-xs text-sky-800">{{ unreadCount() }}</span>
              }
            </button>
            <button
              type="button"
              (click)="logout()"
              class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50"
              i18n="@@shell.signOut"
            >
              Sign out
            </button>
          </header>

          @if (mobileNavOpen()) {
            <nav class="md:hidden border-b border-slate-200 bg-white p-3 space-y-1">
              <a
                routerLink="/"
                (click)="mobileNavOpen.set(false)"
                class="block rounded-md bg-sky-50 px-3 py-2 text-sm font-medium text-sky-800"
                i18n="@@nav.overviewMobile"
              >
                Overview
              </a>
              <a
                *appCan="'roles.read'"
                routerLink="/settings/roles"
                (click)="mobileNavOpen.set(false)"
                class="block rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                i18n="@@nav.rolesMobile"
              >
                Roles &amp; Permissions
              </a>
            </nav>
          }

          @if (notificationsOpen()) {
            <div class="border-b border-slate-200 bg-white px-4 py-3">
              <h2 class="text-sm font-semibold text-slate-900">Notifications</h2>
              <ul class="mt-2 space-y-2 text-sm text-slate-700">
                @for (item of notifications(); track item.id) {
                  <li>{{ item.title }} · {{ item.body }}</li>
                }
              </ul>
            </div>
          }

          <main class="flex-1 p-6">
            <router-outlet />
          </main>
        </div>
      </div>
    }
  `,
})
export class AppComponent implements OnInit {
  readonly sessionStore = inject(SessionStore);
  private readonly authApi = inject(AuthApiService);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  readonly realtime = inject(RealtimeStore);
  readonly mobileNavOpen = signal(false);
  readonly notificationsOpen = signal(false);
  readonly notifications = signal<Array<{ id: string; title: string; body: string }>>([]);
  readonly unreadCount = signal(0);

  ngOnInit(): void {
    if (!this.sessionStore.isAuthenticated()) return;
    const token = this.sessionStore.session()?.accessToken;
    if (token) this.realtime.connect(token);
    this.http.get<{ items: Array<{ id: string; title: string; body: string; read_at?: string | null }> }>(
      `${environment.apiBaseUrl}/notifications`,
    ).subscribe({
      next: (res) => {
        this.notifications.set(res.items ?? []);
        this.unreadCount.set((res.items ?? []).filter((n) => !n.read_at).length);
      },
    });
  }

  toggleNotifications(): void {
    this.notificationsOpen.set(!this.notificationsOpen());
  }

  logout(): void {
    this.authApi.logout().subscribe({
      next: () => void this.router.navigateByUrl("/login"),
      error: () => void this.router.navigateByUrl("/login"),
    });
  }
}
