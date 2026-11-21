// Local-timezone date strings. toISOString() is UTC and rolls the date back
// before 05:30 IST, which mislabels mfg dates on early-morning batches.

export function localDateISO(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Columns with a DB-generated default (createdAt, recordedAt, ...) are
// Postgres `timestamptz` read back as text (mode: "string" in schema.ts,
// chosen specifically to avoid every consumer of these fields needing to
// handle a native JS Date) — format is "YYYY-MM-DD HH:MM:SS.ffffff+TZ",
// space-separated, not ISO's "T". Columns the app itself writes (mfgDate,
// startedAt, ...) still use JS `toISOString()` ("...T...Z"). Normalize
// either into a real Date; also tolerates a bare "+00" offset (no minutes),
// which the JS Date constructor doesn't reliably parse on its own.
export function parseStoredDate(stored: string): Date {
  // Pure date, no time component (mfgDate/expiryDate/localDateISO() output)
  // — hand straight to Date before any offset-guessing runs, since a bare
  // "YYYY-MM-DD" string's trailing "-DD" would otherwise be misread as a
  // negative UTC offset by the checks below.
  if (/^\d{4}-\d{2}-\d{2}$/.test(stored)) return new Date(stored);

  let s = stored.includes("T") ? stored : stored.replace(" ", "T");
  if (!/[zZ]$/.test(s) && !/[+-]\d{2}:\d{2}$/.test(s)) {
    s = /[+-]\d{2}$/.test(s) ? `${s}:00` : `${s}Z`;
  }
  return new Date(s);
}

// Admin backdate input from a <input type="datetime-local"> ("YYYY-MM-DDTHH:mm",
// no offset — read as the server's local time, which is IST). Blank → null
// (use now). Future times are rejected; a minute of slack covers clock skew
// between the browser's default and the server.
export function parseBackdate(value: string | undefined | null): Date | null {
  if (!value || !value.trim()) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) throw new Error("Invalid date/time");
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (isNaN(d.getTime())) throw new Error("Invalid date/time");
  if (d.getTime() > Date.now() + 60_000) throw new Error("Date/time cannot be in the future");
  return d;
}

// Value for a <input type="datetime-local"> in local time ("YYYY-MM-DDTHH:mm").
export function localDateTimeInput(date = new Date()): string {
  return `${localDateISO(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// Render a stored UTC timestamp (ISO or sqlite "YYYY-MM-DD HH:MM:SS") in local time.
export function fmtDateTime(stored: string): string {
  const d = parseStoredDate(stored);
  if (isNaN(d.getTime())) return stored;
  return `${localDateISO(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
