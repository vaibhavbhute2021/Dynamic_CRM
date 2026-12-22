const SENSITIVE_KEY_PATTERN = /password|token|authorization|secret|hash/i;

/**
 * Recursively redacts secret keys before writing audit logs or structured logs.
 */
export function redact<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item)) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = "[redacted]";
    } else {
      out[k] = redact(v);
    }
  }
  return out as T;
}
