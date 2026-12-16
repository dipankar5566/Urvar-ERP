/**
 * Next.js calls register() once when a server instance starts, before it
 * serves any request — the one hook this app has for starting background
 * work that must outlive a single request. Ported from
 * D:\urvar-crm\instrumentation.ts.
 *
 * The cron modules are imported inside register() rather than at the top of
 * this file, per Next's own guidance for side-effecting imports: it keeps
 * the scheduling out of the Edge runtime's module graph entirely, where
 * node-cron and the pg Pool cannot run.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { registerReminderCron } = await import("@/lib/reminder-cron");
  registerReminderCron();

  // Phase 5 release 2 — stays a no-op unless AI_OUTBOUND_BACKLOG_ENABLED is
  // exactly "true" (unset in this repo's .env), which registerAiBacklogCron
  // itself checks every tick, not just here.
  const { registerAiBacklogCron } = await import("@/lib/ai-backlog-cron");
  registerAiBacklogCron();
}
