export type CustomFieldType =
  | "text"
  | "number"
  | "boolean"
  | "enum"
  | "date"
  | "currency"
  | "lookup"
  | "formula"
  | "rollup";

export type FieldWidth = "half" | "full";

export interface EnumOption {
  value: string;
  label: string;
  retired?: boolean | undefined;
}

export interface FieldValidation {
  minLength?: number | undefined;
  maxLength?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  pattern?: string | undefined;
  precision?: number | undefined;
  currencyCode?: string | undefined;
}

export interface FieldLayout {
  section: string;
  width: FieldWidth;
}

export interface CustomFieldDefinition {
  id: string;
  targetEntity: string;
  customEntityId: string | null;
  key: string;
  label: string;
  dataType: CustomFieldType;
  required: boolean;
  isFilterable: boolean;
  exposedToClient: boolean;
  helpText: string | null;
  enumOptions: EnumOption[];
  validation: FieldValidation;
  layout: FieldLayout;
  sortOrder: number;
  archivedAt: string | null;
}
