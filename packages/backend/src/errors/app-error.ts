import type { ApiErrorDetail, AppErrorCode } from "@dynamic-crm/shared-types";

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: AppErrorCode,
    message: string,
    readonly details?: ApiErrorDetail[],
  ) {
    super(message);
    this.name = "AppError";
  }
}
