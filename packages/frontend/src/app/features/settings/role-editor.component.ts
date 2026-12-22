import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from "@angular/core";
import { ActivatedRoute } from "@angular/router";
import {
  PERMISSION_CATALOG,
  type FieldAccess,
  type PermissionCatalogEntry,
  type RbacScope,
} from "@dynamic-crm/shared-types";
import { environment } from "../../../environments/environment";

interface RoleDetailResponse {
  role: {
    id: string;
    key: string;
    name: string;
    isSystem: boolean;
    isOwner: boolean;
    revision: number;
  };
  grants: Array<{ permissionKey: string; scope: RbacScope; requireRecentMfa: boolean }>;
  fields: Array<{ entityKey: string; fieldKey: string; access: FieldAccess }>;
}

const CORE_ENTITY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  crm_customer: ["name", "legalName", "billingEmail", "notes", "gstin", "stateCode"],
  crm_order_line: ["description", "quantity", "unitAmountMinor", "vendor", "serialOrLicenseRef"],
  crm_ticket: ["title", "description", "priority", "statusKey", "timeSpentHours"],
};

@Component({
  selector: "app-role-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="space-y-6">
      @if (previewMode()) {
        <div class="rounded-md border border-sky-700/20 bg-sky-50 px-4 py-2 text-sm text-sky-800" i18n="@@roleEditor.previewBanner">
          Preview mode active: showing effective UI access for this role. Server enforcement remains authoritative.
        </div>
      }

      @if (role(); as r) {
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div class="flex items-center gap-3">
            <h1 class="text-xl font-semibold text-slate-900">{{ r.name }}</h1>
            @if (r.isSystem) {
              <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">System</span>
            }
            <span class="font-mono text-sm text-slate-600">r{{ r.revision }}</span>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              (click)="previewMode.set(!previewMode())"
              class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
              i18n="@@roleEditor.previewToggle"
            >
              Preview as this role
            </button>
            @if (!r.isOwner) {
              <button
                type="button"
                (click)="save()"
                class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
                i18n="@@roleEditor.saveButton"
              >
                Save permissions
              </button>
            }
          </div>
        </div>

        <div class="rounded-md bg-slate-100 px-4 py-2.5 text-sm text-slate-700" i18n="@@roleEditor.unionBanner">
          Multi-role policy: when a user holds multiple roles, permissions combine by union (most permissive scope and field access wins).
        </div>

        <div class="flex gap-2 border-b border-slate-200">
          <button
            type="button"
            (click)="activeTab.set('matrix')"
            [class]="activeTab() === 'matrix'
              ? 'border-b-2 border-sky-700 px-3 py-2 text-sm font-medium text-sky-800'
              : 'px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900'"
            i18n="@@roleEditor.tabMatrix"
          >
            Permission Matrix
          </button>
          <button
            type="button"
            (click)="activeTab.set('fields')"
            [class]="activeTab() === 'fields'
              ? 'border-b-2 border-sky-700 px-3 py-2 text-sm font-medium text-sky-800'
              : 'px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900'"
            i18n="@@roleEditor.tabFields"
          >
            Field Access
          </button>
        </div>

        @if (activeTab() === 'matrix') {
          <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-x-auto">
            <table class="min-w-full divide-y divide-slate-200 text-sm">
              <thead class="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-700">
                <tr>
                  <th class="px-4 py-3 sticky left-0 bg-slate-100">Resource &amp; Action</th>
                  <th class="px-4 py-3">Scope</th>
                  <th class="px-4 py-3">Sensitivity</th>
                  <th class="px-4 py-3">Require Recent MFA</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200">
                @for (entry of catalog; track entry.key) {
                  <tr>
                    <td class="px-4 py-2.5 sticky left-0 bg-white font-mono text-sm text-slate-900">
                      {{ entry.key }}
                    </td>
                    <td class="px-4 py-2.5">
                      <select
                        [disabled]="r.isOwner"
                        [value]="scopeFor(entry.key)"
                        (change)="setScope(entry.key, $any($event.target).value)"
                        class="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
                      >
                        @for (sc of entry.allowedScopes; track sc) {
                          <option [value]="sc">{{ sc }}</option>
                        }
                      </select>
                    </td>
                    <td class="px-4 py-2.5">
                      @if (entry.dangerous) {
                        <span class="rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                          Sensitive
                        </span>
                      } @else {
                        <span class="text-xs text-slate-500">Standard</span>
                      }
                    </td>
                    <td class="px-4 py-2.5">
                      <input
                        type="checkbox"
                        [disabled]="r.isOwner"
                        [checked]="mfaFor(entry.key)"
                        (change)="setMfa(entry.key, $any($event.target).checked)"
                        class="h-4 w-4 rounded border-slate-300"
                      />
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <div class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4">
            <div>
              <label for="field-entity" class="block text-sm font-medium text-slate-800" i18n="@@roleEditor.entitySelect">
                Entity
              </label>
              <select
                id="field-entity"
                [value]="selectedEntity()"
                (change)="selectedEntity.set($any($event.target).value)"
                class="mt-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              >
                @for (entity of entityKeys; track entity) {
                  <option [value]="entity">{{ entity }}</option>
                }
              </select>
            </div>

            <table class="min-w-full divide-y divide-slate-200 text-sm">
              <thead class="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-700">
                <tr>
                  <th class="px-4 py-2.5">Field</th>
                  <th class="px-4 py-2.5">Access</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200">
                @for (fieldKey of currentEntityFields(); track fieldKey) {
                  <tr>
                    <td class="px-4 py-2.5 font-mono text-sm text-slate-900">{{ fieldKey }}</td>
                    <td class="px-4 py-2.5">
                      <div class="inline-flex rounded-md border border-slate-300 overflow-hidden">
                        @for (acc of accessOptions; track acc) {
                          <button
                            type="button"
                            [disabled]="r.isOwner"
                            (click)="setFieldAccess(selectedEntity(), fieldKey, acc)"
                            [class]="fieldAccessFor(selectedEntity(), fieldKey) === acc
                              ? 'bg-sky-50 px-3 py-1 text-xs font-medium text-sky-800'
                              : 'bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50'"
                          >
                            {{ acc }}
                          </button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }
    </div>
  `,
})
export class RoleEditorComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);

  readonly catalog: readonly PermissionCatalogEntry[] = PERMISSION_CATALOG;
  readonly entityKeys = Object.keys(CORE_ENTITY_FIELDS);
  readonly accessOptions: readonly FieldAccess[] = ["hidden", "read", "write"];

  readonly role = signal<RoleDetailResponse["role"] | null>(null);
  readonly activeTab = signal<"matrix" | "fields">("matrix");
  readonly previewMode = signal(false);
  readonly selectedEntity = signal<string>("crm_customer");
  readonly grantMap = signal<Map<string, { scope: RbacScope; requireRecentMfa: boolean }>>(new Map());
  readonly fieldMap = signal<Map<string, FieldAccess>>(new Map());

  readonly currentEntityFields = computed(() => CORE_ENTITY_FIELDS[this.selectedEntity()] ?? []);

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get("id");
    if (!id) return;
    this.http.get<RoleDetailResponse>(`${environment.apiBaseUrl}/roles/${id}`).subscribe((res) => {
      this.role.set(res.role);
      const gm = new Map<string, { scope: RbacScope; requireRecentMfa: boolean }>();
      for (const g of res.grants) {
        gm.set(g.permissionKey, { scope: g.scope, requireRecentMfa: g.requireRecentMfa });
      }
      this.grantMap.set(gm);

      const fm = new Map<string, FieldAccess>();
      for (const f of res.fields) {
        fm.set(`${f.entityKey}:${f.fieldKey}`, f.access);
      }
      this.fieldMap.set(fm);
    });
  }

  scopeFor(key: string): RbacScope {
    if (this.role()?.isOwner) return "all";
    return this.grantMap().get(key)?.scope ?? "none";
  }

  mfaFor(key: string): boolean {
    return this.grantMap().get(key)?.requireRecentMfa ?? false;
  }

  setScope(key: string, scope: RbacScope): void {
    const next = new Map(this.grantMap());
    const cur = next.get(key) ?? { scope: "none" as RbacScope, requireRecentMfa: false };
    next.set(key, { ...cur, scope });
    this.grantMap.set(next);
  }

  setMfa(key: string, requireRecentMfa: boolean): void {
    const next = new Map(this.grantMap());
    const cur = next.get(key) ?? { scope: "none" as RbacScope, requireRecentMfa: false };
    next.set(key, { ...cur, requireRecentMfa });
    this.grantMap.set(next);
  }

  fieldAccessFor(entity: string, fieldKey: string): FieldAccess {
    if (this.role()?.isOwner) return "write";
    return this.fieldMap().get(`${entity}:${fieldKey}`) ?? "read";
  }

  setFieldAccess(entity: string, fieldKey: string, access: FieldAccess): void {
    const next = new Map(this.fieldMap());
    next.set(`${entity}:${fieldKey}`, access);
    this.fieldMap.set(next);
  }

  save(): void {
    const r = this.role();
    if (!r || r.isOwner) return;

    const grants = [...this.grantMap().entries()].map(([permissionKey, val]) => ({
      permissionKey,
      scope: val.scope,
      requireRecentMfa: val.requireRecentMfa,
    }));

    const fields = [...this.fieldMap().entries()].map(([composite, access]) => {
      const [entityKey, fieldKey] = composite.split(":");
      return { entityKey: entityKey!, fieldKey: fieldKey!, access };
    });

    this.http
      .put(`${environment.apiBaseUrl}/roles/${r.id}/permissions`, { grants })
      .subscribe(() => {
        this.http
          .put(`${environment.apiBaseUrl}/roles/${r.id}/field-permissions`, { fields })
          .subscribe();
      });
  }
}
