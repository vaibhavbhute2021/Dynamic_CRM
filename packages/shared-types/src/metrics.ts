export type MetricName =
  | "heartbeat.ok"
  | "ping.rtt_ms"
  | "http.latency_ms"
  | "http.up"
  | "ssl.up"
  | "ssl.days_remaining"
  | "cpu.util_pct"
  | "mem.util_pct"
  | "disk.util_pct"
  | "app.error_count"
  | "app.ex_rate";

export const METRIC_UNITS: Readonly<Record<MetricName, string>> = {
  "heartbeat.ok": "boolean",
  "ping.rtt_ms": "ms",
  "http.latency_ms": "ms",
  "http.up": "boolean",
  "ssl.up": "boolean",
  "ssl.days_remaining": "days",
  "cpu.util_pct": "percent",
  "mem.util_pct": "percent",
  "disk.util_pct": "percent",
  "app.error_count": "count",
  "app.ex_rate": "count_per_min",
};
