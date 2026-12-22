import { Injectable } from "@angular/core";
import { FormControl, FormGroup, type ValidatorFn, Validators } from "@angular/forms";
import type { CustomFieldDefinition } from "@dynamic-crm/shared-types";

@Injectable({ providedIn: "root" })
export class DynamicFormFactory {
  buildGroup(
    fields: readonly CustomFieldDefinition[],
    value: Record<string, unknown>,
    readonlyKeys: ReadonlySet<string> = new Set(),
  ): FormGroup {
    const group = new FormGroup({});
    const ordered = [...fields]
      .filter((f) => f.archivedAt === null && f.dataType !== "formula" && f.dataType !== "rollup")
      .sort((a, b) => a.sortOrder - b.sortOrder);

    for (const field of ordered) {
      const disabled = readonlyKeys.has(`customAttributes.${field.key}`);
      group.addControl(
        field.key,
        new FormControl(
          { value: displayValue(field, value[field.key]), disabled },
          {
            nonNullable: field.dataType === "boolean" || field.dataType === "text",
            validators: validatorsFor(field),
          },
        ),
      );
    }
    return group;
  }
}

function displayValue(field: CustomFieldDefinition, raw: unknown): unknown {
  if (raw === undefined || raw === null) {
    return field.dataType === "boolean" ? false : "";
  }
  return raw;
}

function validatorsFor(field: CustomFieldDefinition): ValidatorFn[] {
  const rules = field.validation;
  const validators: ValidatorFn[] = [];
  if (field.required && field.dataType !== "boolean") {
    validators.push(Validators.required);
  }
  if (field.dataType === "text") {
    if (rules.minLength !== undefined) validators.push(Validators.minLength(rules.minLength));
    validators.push(Validators.maxLength(Math.min(rules.maxLength ?? 2000, 2000)));
    if (rules.pattern !== undefined) validators.push(Validators.pattern(rules.pattern));
  }
  if (field.dataType === "number" || field.dataType === "currency") {
    if (rules.min !== undefined) validators.push(Validators.min(rules.min));
    if (rules.max !== undefined) validators.push(Validators.max(rules.max));
  }
  if (field.dataType === "date") validators.push(Validators.pattern(/^\d{4}-\d{2}-\d{2}$/));
  if (field.dataType === "currency") validators.push(Validators.pattern(/^-?\d+(\.\d+)?$/));
  return validators;
}

export function applyServerFieldErrors(
  group: FormGroup,
  details: readonly { path: string; message: string }[],
): void {
  for (const detail of details) {
    const prefix = "customAttributes.";
    if (!detail.path.startsWith(prefix)) continue;
    const key = detail.path.slice(prefix.length);
    const control = group.get(key);
    control?.setErrors({ server: detail.message });
    control?.markAsTouched();
  }
}
