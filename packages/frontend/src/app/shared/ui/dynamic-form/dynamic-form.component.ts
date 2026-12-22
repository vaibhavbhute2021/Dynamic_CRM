import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { type FormGroup, ReactiveFormsModule } from "@angular/forms";
import type { CustomFieldDefinition, EnumOption } from "@dynamic-crm/shared-types";

@Component({
  selector: "app-dynamic-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule],
  template: `
    <div [formGroup]="group()" class="space-y-6">
      @for (section of sections(); track section.label) {
        <section>
          <h2 class="text-sm font-semibold text-slate-900">{{ section.label }}</h2>
          <div class="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
            @for (field of section.fields; track field.key) {
              <div [class.md:col-span-2]="field.layout.width === 'full'">
                <label
                  class="block text-sm font-medium text-slate-800"
                  [attr.for]="controlId(field.key)"
                >
                  {{ field.label }}
                  @if (field.required) {
                    <span class="text-red-700">*</span>
                  }
                </label>

                @switch (field.dataType) {
                  @case ("text") {
                    <input
                      [id]="controlId(field.key)"
                      type="text"
                      [formControlName]="field.key"
                      class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:bg-slate-100"
                    />
                  }
                  @case ("number") {
                    <input
                      [id]="controlId(field.key)"
                      type="number"
                      step="any"
                      [formControlName]="field.key"
                      class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:bg-slate-100"
                    />
                  }
                  @case ("boolean") {
                    <input
                      [id]="controlId(field.key)"
                      type="checkbox"
                      [formControlName]="field.key"
                      class="mt-2 h-4 w-4 rounded border-slate-300"
                    />
                  }
                  @case ("date") {
                    <input
                      [id]="controlId(field.key)"
                      type="date"
                      [formControlName]="field.key"
                      class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:bg-slate-100"
                    />
                  }
                  @case ("currency") {
                    <input
                      [id]="controlId(field.key)"
                      type="text"
                      inputmode="decimal"
                      [formControlName]="field.key"
                      class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:bg-slate-100"
                    />
                  }
                  @case ("enum") {
                    <select
                      [id]="controlId(field.key)"
                      [formControlName]="field.key"
                      class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-700/30 disabled:bg-slate-100"
                    >
                      <option value="">Select</option>
                      @for (opt of activeOptions(field); track opt.value) {
                        <option [value]="opt.value" [disabled]="opt.retired">{{ opt.label }}</option>
                      }
                    </select>
                  }
                }

                @if (field.helpText) {
                  <p class="mt-1 text-sm text-slate-600">{{ field.helpText }}</p>
                }
                @if (errorMessage(field.key); as msg) {
                  <p class="mt-1 text-sm text-red-700">{{ msg }}</p>
                }
              </div>
            }
          </div>
        </section>
      }
    </div>
  `,
})
export class DynamicFormComponent {
  readonly fields = input.required<readonly CustomFieldDefinition[]>();
  readonly group = input.required<FormGroup>();

  readonly sections = computed(() => {
    const groups = new Map<string, CustomFieldDefinition[]>();
    const ordered = [...this.fields()]
      .filter((f) => f.archivedAt === null && f.dataType !== "formula" && f.dataType !== "rollup")
      .sort((a, b) => a.sortOrder - b.sortOrder);

    for (const f of ordered) {
      const list = groups.get(f.layout.section) ?? [];
      list.push(f);
      groups.set(f.layout.section, list);
    }
    return [...groups.entries()].map(([label, fields]) => ({ label, fields }));
  });

  controlId(key: string): string {
    return `cf-${key}`;
  }

  activeOptions(field: CustomFieldDefinition): EnumOption[] {
    const current = this.group().get(field.key)?.value;
    return field.enumOptions.filter((o) => !o.retired || o.value === current);
  }

  errorMessage(key: string): string | null {
    const ctrl = this.group().get(key);
    if (!ctrl || !ctrl.errors || (!ctrl.touched && !ctrl.dirty)) return null;
    if (typeof ctrl.errors["server"] === "string") return ctrl.errors["server"];
    if (ctrl.errors["required"]) return $localize`:@@dyn.errRequired:This field is required.`;
    if (ctrl.errors["pattern"]) return $localize`:@@dyn.errPattern:Invalid format.`;
    return $localize`:@@dyn.errInvalid:Invalid value.`;
  }
}
