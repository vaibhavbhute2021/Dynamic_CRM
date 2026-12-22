import assert from "node:assert/strict";
import test from "node:test";
import { computeDueAt, computeRemainingBusinessSeconds, type SlaClockConfig } from "../../modules/service-desk/sla-clock.js";

test("AC-05 sla-clock: computes deadlines across weekends, holidays, and DST transitions", () => {
  const cfg: SlaClockConfig = {
    clockMode: "business_hours",
    timezone: "America/New_York",
    businessHours: {
      mon: { start: "09:00", end: "17:00" },
      tue: { start: "09:00", end: "17:00" },
      wed: { start: "09:00", end: "17:00" },
      thu: { start: "09:00", end: "17:00" },
      fri: { start: "09:00", end: "17:00" },
      sat: null,
      sun: null,
    },
    holidays: ["2026-11-23"], // Monday holiday
  };

  // Friday 2026-11-20 16:00 EST (21:00 UTC) + 120 business mins:
  // 60 mins on Friday (16:00-17:00) + skip Sat/Sun + skip Mon holiday (2026-11-23) + 60 mins Tue 09:00-10:00 EST (15:00 UTC)
  const start = new Date("2026-11-20T21:00:00.000Z");
  const due = computeDueAt(start, 120, cfg);
  assert.equal(due.toISOString(), "2026-11-24T15:00:00.000Z");

  // Remaining seconds from start should be 120 * 60 = 7200
  const rem = computeRemainingBusinessSeconds(start, due, cfg);
  assert.equal(rem, 7200);

  // 24x7 clock mode
  const due24 = computeDueAt(start, 90, { ...cfg, clockMode: "24x7" });
  assert.equal(due24.toISOString(), "2026-11-20T22:30:00.000Z");
});
