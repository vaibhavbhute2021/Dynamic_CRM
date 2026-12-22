export type AppErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "TYPE_IMMUTABLE"
  | "RATE_LIMITED"
  | "PLAN_LIMIT_EXCEEDED"
  | "TENANT_SUSPENDED"
  | "PRIVILEGE_ESCALATION"
  | "LAST_OWNER_PROTECTED"
  | "INSUFFICIENT_STOCK"
  | "MFA_REQUIRED"
  | "ACCOUNT_LOCKED"
  | "INTERNAL";

export interface ApiErrorDetail {
  path: string;
  code: string;
  message: string;
}

export interface ApiErrorBody {
  error: {
    code: AppErrorCode;
    message: string;
    requestId: string;
    details?: ApiErrorDetail[];
  };
}
