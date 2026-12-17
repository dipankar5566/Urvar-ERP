// Dashboard date range. Plain module (no server-only imports) so the server page
// and the client filter bar share one definition of the URL shape and the limits.
//
// URL: ?range=today|7d|month|quarter|fy|custom&from=YYYY-MM-DD&to=YYYY-MM-DD
// All dates are IST calendar days (this box runs IST), inclusive at both ends,
// handled as ISO strings with UTC arithmetic so DST/zone never shifts a day.

import { localDateISO } from "@/lib/dates";
import { financialYearLabel, financialYearOf } from "@/lib/accounting/fiscal";

export const RANGES = ["today", "7d", "month", "quarter", "fy", "custom"] as const;
export type RangeKey = (typeof RANGES)[number];

export const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Today",
  "7d": "7 days",
  month: "This month",
  quarter: "This quarter",
  fy: "This FY",
  custom: "Custom",
};

export const MAX_CUSTOM_DAYS = 400;
export const MIN_TREND_DAYS = 7;

export type DateSpan = { from: string; to: string };
export type Period = {
  range: RangeKey;
  label: string;
  today: string;
  current: DateSpan;
  previous: DateSpan;
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function toUtc(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function isValidISODate(s: string | undefined): s is string {
  if (!s || !ISO.test(s)) return false;
  return fromUtc(toUtc(s)) === s;
}

export function addDays(iso: string, n: number): string {
  return fromUtc(toUtc(iso) + n * 86_400_000);
}

/** Inclusive day count between two ISO dates (same day = 1). */
export function spanDays(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000) + 1;
}

function monthStart(year: number, month0: number): string {
  return fromUtc(Date.UTC(year, month0, 1));
}

function minISO(a: string, b: string): string {
  return a <= b ? a : b;
}

// Like-for-like: the same number of elapsed days from the start of the
// previous calendar unit, never running past that unit's own end.
function likeForLike(curStart: string, prevStart: string, today: string): DateSpan {
  const elapsed = spanDays(curStart, today);
  const prevUnitEnd = addDays(curStart, -1);
  return { from: prevStart, to: minISO(addDays(prevStart, elapsed - 1), prevUnitEnd) };
}

function precedingWindow(span: DateSpan): DateSpan {
  const len = spanDays(span.from, span.to);
  return { from: addDays(span.from, -len), to: addDays(span.from, -1) };
}

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function resolve(range: RangeKey, today: string): { current: DateSpan; previous: DateSpan; label: string } {
  const [y, m] = today.split("-").map(Number);
  const month0 = m - 1;
  switch (range) {
    case "today": {
      const current = { from: today, to: today };
      return { current, previous: precedingWindow(current), label: "Today" };
    }
    case "7d": {
      const current = { from: addDays(today, -6), to: today };
      return { current, previous: precedingWindow(current), label: "Last 7 days" };
    }
    case "quarter": {
      // Fiscal quarters (Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar), matching the FY.
      const offset = (month0 - 3 + 12) % 12;
      const startMonth0 = month0 - (offset % 3);
      const start = monthStart(y, startMonth0);
      return {
        current: { from: start, to: today },
        previous: likeForLike(start, monthStart(y, startMonth0 - 3), today),
        label: "This quarter",
      };
    }
    case "fy": {
      const fy = financialYearOf(new Date(y, month0, 1));
      const start = `${fy}-04-01`;
      return {
        current: { from: start, to: today },
        previous: likeForLike(start, `${fy - 1}-04-01`, today),
        label: `FY ${financialYearLabel(fy)}`,
      };
    }
    default: {
      const start = monthStart(y, month0);
      return {
        current: { from: start, to: today },
        previous: likeForLike(start, monthStart(y, month0 - 1), today),
        label: "This month",
      };
    }
  }
}

export function parsePeriod(sp: SearchParams, today: string = localDateISO()): Period {
  const raw = one(sp.range);
  const range: RangeKey = (RANGES as readonly string[]).includes(raw ?? "") ? (raw as RangeKey) : "month";

  if (range === "custom") {
    const from = one(sp.from);
    const to = one(sp.to);
    if (isValidISODate(from) && isValidISODate(to) && from <= to && spanDays(from, to) <= MAX_CUSTOM_DAYS) {
      const current = { from, to };
      return { range, label: `${from} to ${to}`, today, current, previous: precedingWindow(current) };
    }
    // Unusable custom span: fall back to the default rather than error.
    return { range: "month", today, ...resolve("month", today) };
  }
  return { range, today, ...resolve(range, today) };
}

/** IST local midnight → 23:59:59.999, for timestamptz columns. */
export function toInstantRange(span: DateSpan): { start: Date; end: Date } {
  const [fy, fm, fd] = span.from.split("-").map(Number);
  const [ty, tm, td] = span.to.split("-").map(Number);
  return { start: new Date(fy, fm - 1, fd, 0, 0, 0, 0), end: new Date(ty, tm - 1, td, 23, 59, 59, 999) };
}

/** A trend needs a few points to be a trend: widen a very short span backwards. */
export function trendSpan(p: Period): DateSpan {
  if (spanDays(p.current.from, p.current.to) >= MIN_TREND_DAYS) return p.current;
  return { from: addDays(p.current.to, -(MIN_TREND_DAYS - 1)), to: p.current.to };
}

/** Query string for a drill-down link: carries the dashboard range plus extras. */
export function drillQuery(p: Period, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({ from: p.current.from, to: p.current.to, ...extra });
  return `?${q.toString()}`;
}

/** URL for the dashboard itself at a given range (used by the filter bar). */
export function periodHref(range: RangeKey, span?: DateSpan): string {
  const q = new URLSearchParams({ range });
  if (range === "custom" && span) {
    q.set("from", span.from);
    q.set("to", span.to);
  }
  return `/dashboard?${q.toString()}`;
}
