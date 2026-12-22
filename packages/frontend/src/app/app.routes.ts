import type { Routes } from "@angular/router";
import { authRequiredGuard, permissionGuard } from "./core/auth/permission.guard";
import { ForgotPasswordComponent } from "./features/auth/forgot-password.component";
import { LoginComponent } from "./features/auth/login.component";
import { SignupComponent } from "./features/auth/signup.component";
import { CustomersListComponent } from "./features/crm/customers-list.component";
import { DashboardHomeComponent } from "./features/dashboard/dashboard-home.component";
import { InventoryListComponent } from "./features/inventory/inventory-list.component";
import { NodesComponent } from "./features/monitoring/nodes.component";
import { OrdersListComponent } from "./features/orders/orders-list.component";
import { ReportBuilderComponent } from "./features/reports/report-builder.component";
import { ReportsComponent } from "./features/reports/reports.component";
import { TicketsListComponent } from "./features/tickets/tickets-list.component";
import { RecordsListComponent } from "./features/records/records-list.component";
import { RoleEditorComponent } from "./features/settings/role-editor.component";
import { RolesListComponent } from "./features/settings/roles-list.component";
import { BillingSettingsComponent } from "./features/settings/billing-settings.component";
import { LifecycleComponent } from "./features/settings/lifecycle.component";
import { SupportSettingsComponent } from "./features/settings/support-settings.component";
import { WorkflowBuilderComponent } from "./features/workflows/workflow-builder.component";
import { WorkflowsComponent } from "./features/workflows/workflows.component";

export const appRoutes: Routes = [
  {
    path: "login",
    component: LoginComponent,
  },
  {
    path: "signup",
    component: SignupComponent,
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
    path: "settings/support",
    canMatch: [permissionGuard("support_access.manage")],
    component: SupportSettingsComponent,
  },
  {
    path: "settings/lifecycles",
    canMatch: [permissionGuard("custom_fields.read")],
    component: LifecycleComponent,
  },
  {
    path: "settings/workflows",
    canMatch: [permissionGuard("workflows.read")],
    component: WorkflowsComponent,
  },
  {
    path: "settings/workflows/:id",
    canMatch: [permissionGuard("workflows.read")],
    component: WorkflowBuilderComponent,
  },
  {
    path: "reports",
    canMatch: [permissionGuard("reports.read")],
    component: ReportsComponent,
  },
  {
    path: "reports/:id",
    canMatch: [permissionGuard("reports.read")],
    component: ReportBuilderComponent,
  },
  {
    path: "nodes",
    canMatch: [permissionGuard("nodes.read")],
    component: NodesComponent,
  },
  {
    path: "",
    canMatch: [authRequiredGuard],
    component: DashboardHomeComponent,
  },
  {
    path: "**",
    redirectTo: "",
  },
];
