import { HTTPException } from "hono/http-exception";

const DAY_MS = 24 * 60 * 60 * 1000;

/** worlds-api keeps this many days of counts, and reads at most as many at once. */
const KEPT_DAYS = 400;

// A date, or a date and time. Without an offset, the time is UTC. A "+" that
// wasn't escaped in the URL arrives as a space.
const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?:Z|([+ -]\d{2}):?(\d{2}))?)?$/i;

const formatDay = (day: number) =>
  new Date(day * DAY_MS).toISOString().slice(0, 10);

/** The UTC day a date or timestamp is in, as days since 1970. */
function utcDay(name: "from" | "to", text: string): number {
  const [, date, time = "00:00", hours = "+00", minutes = "00"] =
    TIMESTAMP.exec(text) ?? [];
  const midnight = Date.parse(`${date}T00:00Z`);
  const instant = Date.parse(
    `${date}T${time}${hours.replace(" ", "+")}:${minutes}`,
  );
  // JavaScript reads 30 February as 2 March.
  const real = !Number.isNaN(instant) && formatDay(midnight / DAY_MS) === date;
  if (!real) {
    throw new HTTPException(400, {
      message: `${name} must be a date (2026-12-04) or a timestamp (2026-12-04T10:00:00Z)`,
    });
  }
  return Math.floor(instant / DAY_MS);
}

/** Today as a UTC day, and the oldest one that can have counts. */
function keptRange() {
  const today = Math.floor(Date.now() / DAY_MS);
  return { oldest: today - (KEPT_DAYS - 1), today };
}

export type UsageDays = { from: string; to: string };

/** All days that can have counts. */
export function keptDays(): UsageDays {
  const { oldest, today } = keptRange();
  return { from: formatDay(oldest), to: formatDay(today) };
}

/**
 * usageDays returns the UTC days that the asked range touches, first and last
 * included, cut to the days that can have counts: the last 400 up to today.
 * Returns null when none is left, and throws a 400 for an unreadable date.
 */
export function usageDays(asked: {
  from?: string;
  to?: string;
}): UsageDays | null {
  const { oldest, today } = keptRange();
  const from = asked.from ? utcDay("from", asked.from) : oldest;
  const to = asked.to ? utcDay("to", asked.to) : today;
  const first = Math.max(from, oldest);
  const last = Math.min(to, today);
  if (first > last) return null;
  return { from: formatDay(first), to: formatDay(last) };
}
