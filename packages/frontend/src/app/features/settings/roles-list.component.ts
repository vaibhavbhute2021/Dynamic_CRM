import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from "@angular/core";
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { environment } from "../../../environments/environment";
import { CanDirective } from "../../core/auth/can.directive";

interface RoleSummary {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isOwner: boolean;
  revision: number;
}

@Component({
  selector: "app-roles-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ReactiveFormsModule, CanDirective],
  template: `
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-xl font-semibold text-slate-900" i18n="@@roles.title">Roles &amp; Permissions</h1>
          <p class="mt-1 text-sm text-slate-600" i18n="@@roles.subtitle">
            Configure custom roles, record scopes, and field access for your workspace.
          </p>
        </div>
        <button
          *appCan="'roles.manage'"
          type="button"
          (click)="showCreate.set(!showCreate())"
          class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
          i18n="@@roles.newButton"
        >
          New role
        </button>
      </div>

      @if (showCreate()) {
        <form
          class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm space-y-4"
          [formGroup]="createForm"
          (ngSubmit)="createRole()"
        >
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label for="role-name" class="block text-sm font-medium text-slate-800" i18n="@@roles.nameLabel">
                Role name
              </label>
              <input
                id="role-name"
                type="text"
                formControlName="name"
                class="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
            <div>
              <label for="role-key" class="block text-sm font-medium text-slate-800" i18n="@@roles.keyLabel">
                Key
              </label>
              <input
                id="role-key"
                type="text"
                formControlName="key"
                class="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30"
              />
            </div>
          </div>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              (click)="showCreate.set(false)"
              class="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
              i18n="@@common.cancel"
            >
              Cancel
            </button>
            <button
              type="submit"
              [disabled]="createForm.invalid"
              class="inline-flex items-center rounded-md bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:opacity-50"
              i18n="@@common.create"
            >
              Create
            </button>
          </div>
        </form>
      }

      <div class="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <table class="min-w-full divide-y divide-slate-200 text-sm">
          <thead class="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-700">
            <tr>
              <th class="px-4 py-3" i18n="@@roles.colName">Role</th>
              <th class="px-4 py-3" i18n="@@roles.colKey">Key</th>
              <th class="px-4 py-3" i18n="@@roles.colType">Type</th>
              <th class="px-4 py-3" i18n="@@roles.colRevision">Revision</th>
              <th class="px-4 py-3 text-right" i18n="@@roles.colActions">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
            @for (role of roles(); track role.id) {
              <tr class="hover:bg-slate-50">
                <td class="px-4 py-3 font-medium text-slate-900">{{ role.name }}</td>
                <td class="px-4 py-3 font-mono text-sm text-slate-700">{{ role.key }}</td>
                <td class="px-4 py-3">
                  @if (role.isSystem) {
                    <span class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">System</span>
                  } @else {
                    <span class="rounded-md bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800">Custom</span>
                  }
                </td>
                <td class="px-4 py-3 font-mono text-sm text-slate-600">r{{ role.revision }}</td>
                <td class="px-4 py-3 text-right">
                  <a
                    [routerLink]="['/settings/roles', role.id]"
                    class="text-sky-700 hover:text-sky-800 font-medium"
                    i18n="@@roles.configure"
                  >
                    Configure
                  </a>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
})
export class RolesListComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly roles = signal<RoleSummary[]>([]);
  readonly showCreate = signal(false);

  readonly createForm = new FormGroup({
    name: new FormControl("", { nonNullable: true, validators: [Validators.required] }),
    key: new FormControl("", {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^[a-z][a-z0-9_]{0,49}$/)],
    }),
  });

  ngOnInit(): void {
    this.loadRoles();
  }

  loadRoles(): void {
    this.http.get<{ data: RoleSummary[] }>(`${environment.apiBaseUrl}/roles`).subscribe((res) => {
      this.roles.set(res.data);
    });
  }

  createRole(): void {
    if (this.createForm.invalid) return;
    this.http.post(`${environment.apiBaseUrl}/roles`, this.createForm.getRawValue()).subscribe(() => {
      this.createForm.reset();
      this.showCreate.set(false);
      this.loadRoles();
    });
  }
}
