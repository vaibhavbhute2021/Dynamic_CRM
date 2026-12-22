import type { Routes } from "@angular/router";
import { authRequiredGuard, permissionGuard } from "./core/auth/permission.guard";
import { ForgotPasswordComponent } from "./features/auth/forgot-password.component";
import { LoginComponent } from "./features/auth/login.component";
import { CustomersListComponent } from "./features/crm/customers-list.component";
import { InventoryListComponent } from "./features/inventory/inventory-list.component";
import { OrdersListComponent } from "./features/orders/orders-list.component";
import { TicketsListComponent } from "./features/tickets/tickets-list.component";
import { RecordsListComponent } from "./features/records/records-list.component";
import { RoleEditorComponent } from "./features/settings/role-editor.component";
import { RolesListComponent } from "./features/settings/roles-list.component";
import { BillingSettingsComponent } from "./features/settings/billing-settings.component";
import { StatusOverviewComponent } from "./features/status/status-overview.component";

export const appRoutes: Routes = [
  {
    path: "login",
    component: LoginComponent,
  },
  {
    path: "forgot-password",
    component: ForgotPasswordComponent,
  },
  {
    path: "customers",
    canMatch: [permissionGuard("customers.read")],
    component: CustomersListComponent,
  },
  {
    path: "orders",
    canMatch: [permissionGuard("products.read")],
    component: OrdersListComponent,
  },
  {
    path: "inventory",
    canMatch: [permissionGuard("inventory.read")],
    component: InventoryListComponent,
  },
  {
    path: "tickets",
    canMatch: [permissionGuard("tickets.read")],
    component: TicketsListComponent,
  },
  {
    path: "records/:entity",
    canMatch: [permissionGuard("records.read")],
    component: RecordsListComponent,
  },
  {
    path: "settings/roles",
    canMatch: [permissionGuard("roles.read")],
    component: RolesListComponent,
  },
  {
    path: "settings/roles/:id",
    canMatch: [permissionGuard("roles.read")],
    component: RoleEditorComponent,
  },
  {
    path: "settings/billing",
    canMatch: [permissionGuard("billing.read")],
    component: BillingSettingsComponent,
  },
  {
    path: "",
    canMatch: [authRequiredGuard],
    component: StatusOverviewComponent,
  },
  {
    path: "**",
    redirectTo: "",
  },
];
