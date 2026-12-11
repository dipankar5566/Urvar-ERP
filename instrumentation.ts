/**
 * Next.js calls register() once when a server instance starts, before it
 * serves any request — the one hook this app has for starting background
 * work that must outlive a single request. Ported from
 * D:\urvar-crm\instrumentation.ts, scoped to just the reminder cron — the
 * AI backlog dialer is Phase 5, not this repo yet.
 *
 * The cron module is imported inside register() rather than at the top of
 * this file, per Next's own guidance for side-effecting imports: it keeps
 * the scheduling out of the Edge runtime's module graph entirely, where
 * node-cron and the pg Pool cannot run.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { registerReminderCron } = await import("@/lib/reminder-cron");
  registerReminderCron();
}
