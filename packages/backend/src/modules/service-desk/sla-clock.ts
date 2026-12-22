export interface BusinessDayWindow {
  start: string; // HH:MM
  end: string; // HH:MM
}

export interface SlaClockConfig {
  clockMode: "24x7" | "business_hours";
  timezone: string;
  businessHours: Record<string, BusinessDayWindow | null>;
  holidays: readonly string[]; // YYYY-MM-DD
}

const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function parseHhMm(hhmm: string): number {
  const [h = "0", m = "0"] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

function getLocalParts(date: Date, timeZone: string): { dateStr: string; weekday: string; minuteOfDay: number } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const rawHour = Number(get("hour"));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get("minute"));
  const wdShort = get("weekday").toLowerCase().slice(0, 3);
  const weekday = WEEKDAY_KEYS.includes(wdShort as (typeof WEEKDAY_KEYS)[number]) ? wdShort : "mon";

  return {
    dateStr: `${year}-${month}-${day}`,
    weekday,
    minuteOfDay: hour * 60 + minute,
  };
}

/**
 * Pure deterministic SLA deadline calculator across 24x7 or business hours, holidays, and IANA timezones.
 */
export function computeDueAt(startUtc: Date, durationMinutes: number, config: SlaClockConfig): Date {
  if (durationMinutes <= 0) {
    return new Date(startUtc.getTime());
  }
  if (config.clockMode === "24x7") {
    return new Date(startUtc.getTime() + durationMinutes * 60_000);
  }

  const holidaySet = new Set(config.holidays);
  let remaining = durationMinutes;
  let cursorMs = startUtc.getTime();
  // Step minute-by-minute (fast for SLA windows up to several weeks; bounded safety cap of 90 days)
  const maxIterations = 90 * 24 * 60;
  let steps = 0;

  while (remaining > 0 && steps < maxIterations) {
    const cur = new Date(cursorMs);
    const local = getLocalParts(cur, config.timezone);
    const window = holidaySet.has(local.dateStr) ? null : (config.businessHours[local.weekday] ?? null);

    if (window) {
      const startMin = parseHhMm(window.start);
      const endMin = parseHhMm(window.end);
      if (local.minuteOfDay >= startMin && local.minuteOfDay < endMin) {
        const availInWindow = endMin - local.minuteOfDay;
        const take = Math.min(remaining, availInWindow);
        remaining -= take;
        cursorMs += take * 60_000;
        continue;
      }
      if (local.minuteOfDay < startMin) {
        cursorMs += (startMin - local.minuteOfDay) * 60_000;
        continue;
      }
    }
    // Jump to next hour or next day boundary
    const minsToMidnight = 1440 - local.minuteOfDay;
    cursorMs += Math.max(1, minsToMidnight) * 60_000;
    steps += Math.max(1, minsToMidnight);
  }

  return new Date(cursorMs);
}

/**
 * Computes remaining business seconds between nowUtc and dueAtUtc (0 if already past due).
 */
export function computeRemainingBusinessSeconds(
  nowUtc: Date,
  dueAtUtc: Date,
  config: SlaClockConfig,
): number {
  if (dueAtUtc.getTime() <= nowUtc.getTime()) {
    return 0;
  }
  if (config.clockMode === "24x7") {
    return Math.ceil((dueAtUtc.getTime() - nowUtc.getTime()) / 1000);
  }

  const holidaySet = new Set(config.holidays);
  let totalMinutes = 0;
  let cursorMs = nowUtc.getTime();
  const endMs = dueAtUtc.getTime();

  while (cursorMs < endMs) {
    const local = getLocalParts(new Date(cursorMs), config.timezone);
    const window = holidaySet.has(local.dateStr) ? null : (config.businessHours[local.weekday] ?? null);
    if (window) {
      const startMin = parseHhMm(window.start);
      const endMin = parseHhMm(window.end);
      if (local.minuteOfDay >= startMin && local.minuteOfDay < endMin) {
        const minsLeftInWindow = endMin - local.minuteOfDay;
        const minsLeftToDue = Math.ceil((endMs - cursorMs) / 60_000);
        const take = Math.min(minsLeftInWindow, minsLeftToDue);
        totalMinutes += take;
        cursorMs += take * 60_000;
        continue;
      }
    }
    cursorMs += 60_000;
  }

  return totalMinutes * 60;
}
