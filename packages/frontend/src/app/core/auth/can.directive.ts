import { Directive, TemplateRef, ViewContainerRef, effect, inject, input } from "@angular/core";
import type { PermissionKey } from "@dynamic-crm/shared-types";
import { PermissionStore } from "./permission.store";

@Directive({
  selector: "[appCan]",
  standalone: true,
})
export class CanDirective {
  readonly appCan = input.required<PermissionKey>();

  private readonly templateRef = inject(TemplateRef<unknown>);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly permissionStore = inject(PermissionStore);
  private hasView = false;

  constructor() {
    effect(() => {
      const allowed = this.permissionStore.can(this.appCan());
      if (allowed && !this.hasView) {
        this.viewContainer.createEmbeddedView(this.templateRef);
        this.hasView = true;
      } else if (!allowed && this.hasView) {
        this.viewContainer.clear();
        this.hasView = false;
      }
    });
  }
}
