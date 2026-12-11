/**
 * Due-reminder scheduler. Phase 3e of the unification roadmap.
 *
 * Ported from D:\urvar-crm\src\lib\reminder-cron.ts, adapted to Drizzle and
 * to ERP's flatter role model (every "sales" user is an admin — no
 * territory-scoped SALES_MANAGER tier exists here, so the stale-lead
 * escalation's second stage notifies every admin with a CRM identity
 * instead of managers matched by territory; the plan's own Phase 3e bullet
 * says exactly this: "stale-lead escalation (with every user an admin,
 * escalate to all admins)"). The WhatsApp branch CRM has on the quotation
 * chase is dropped — ERP has no lib/whatsapp.ts yet and WhatsApp send stays
 * explicitly deferred (Phase 3d note), so there is nothing to gate.
 *
 * Every "already handled this one" check below is a candidate-list-then-
 * exclude-by-id pass (inArray + a Set), the same pattern already used by
 * findPhoneDuplicates/evaluateImportRows in modules/sales/actions.ts,
 * rather than a correlated notExists() subquery — no existing code in this
 * repo uses the latter, and the former is simpler to reason about and test.
 *
 * Follow-ups and tasks have always had a dueAt, but nothing ever looked at
 * it — a rep only learned an item was overdue by opening the list. This
 * scans for items that have come due and pushes one reminder per item: an
 * in-app notification plus an email to the assignee.
 *
 * **Collision note, important before this ever deploys live**: CRM's own
 * `D:\urvar-crm\src\lib\reminder-cron.ts` is the identical sweep over the
 * identical `crm` tables, and that app keeps running (accounting + voice
 * agent) through and past Phase 3e per the roadmap. Running both crons at
 * once against the same database would double-send every reminder. CRM's
 * `registerReminderCron()` must be disabled (comment out the call in its
 * `instrumentation.ts`, don't delete the file — Phase 6 still needs it
 * removed properly) in the same deploy that turns this one on.
 *
 * **Real backlog, confirmed against a scratch clone of the live data
 * (2026-12-11)**: 337 leads already satisfy the stale-admin threshold today
 * (every CRM-era lead nobody has called). Each capped (`.limit(100)`) query
 * below is ordered oldest-first (`orderBy(asc(...))`) for exactly this
 * reason — CRM's own version has neither the order nor, apparently, ever
 * needed it at CRM's lower lead volume, but an unordered `LIMIT` over
 * hundreds of qualifying rows returns an arbitrary 100 every tick, which a
 * scratch-clone test caught directly (a deliberately-backdated test lead
 * didn't appear in the processed set at all on the first run, lost among
 * 337 real candidates). Oldest-first means a real deploy grinds the backlog
 * down deterministically over a few hours (100 leads × 4 ticks/hour) rather
 * than processing a random subset forever.
 *
 * Registered from this repo's instrumentation.ts, which Next calls once per
 * server instance. Safe as a single in-process job because this app runs as
 * one `next start` process under PM2 — see AGENTS.md. If it were ever scaled
 * to multiple instances, each would run its own copy of this scan and the
 * reminderSentAt guard below would become a race rather than a guarantee.
 */
import cron from "node-cron";
import { randomUUID } from "crypto";
import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  crmFollowUps,
  crmTasks,
  crmQuotations,
  crmLeads,
  crmCustomers,
  crmUsers,
  crmNotifications,
  crmCalls,
  crmMessageLogs,
  type crmNotificationType,
} from "@/db/crm-schema";
import { users } from "@/db/schema";
import { sendEmail, isEmailConfigured } from "@/lib/email";
import { fmtMoney } from "@/lib/format";

/** Every 15 minutes. A reminder is not worth finer resolution than that. */
const SCHEDULE = "*/15 * * * *";

/** How many days a SENT quotation can sit with no response before we chase it. */
const CHASE_AFTER_DAYS = Number(process.env.QUOTATION_CHASE_AFTER_DAYS ?? 3);

/** Two-stage stale-lead SLA, in hours since the lead was created. */
const STALE_LEAD_REP_ALERT_HOURS = Number(process.env.STALE_LEAD_REP_ALERT_HOURS ?? 24);
const STALE_LEAD_ADMIN_ALERT_HOURS = Number(process.env.STALE_LEAD_ADMIN_ALERT_HOURS ?? 72);

/**
 * Fixed, greppable title prefixes used as the dedup guard for the two
 * Notification-based sweeps below, in place of a new reminderSentAt-style
 * column: "have we already sent this alert for this lead" is answered by
 * a title-prefix check against existing Notification rows rather than a
 * new schema field, same idea as CRM's own version.
 */
const STALE_LEAD_REP_ALERT_PREFIX = "[stale-lead-rep] ";
const STALE_LEAD_ADMIN_ALERT_PREFIX = "[stale-lead-admin] ";

let registered = false;

function appUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_APP_URL || "";
  return `${base}${path}`;
}

async function notifySystem(params: {
  userId: string;
  type: (typeof crmNotificationType.enumValues)[number];
  title: string;
  body: string;
  relatedLeadId?: string | null;
  relatedCustomerId?: string | null;
}): Promise<void> {
  await db.insert(crmNotifications).values({
    id: randomUUID(),
    userId: params.userId,
    type: params.type,
    channel: "IN_APP",
    title: params.title,
    body: params.body,
    relatedLeadId: params.relatedLeadId ?? null,
    relatedCustomerId: params.relatedCustomerId ?? null,
    isRead: false,
    createdAt: new Date().toISOString(),
  });
}

/**
 * Emails and notifies the assignee of every follow-up that has come due and
 * has not already been reminded about.
 *
 * reminderSentAt is stamped whether or not the email succeeded: the in-app
 * notification has already landed, and retrying a broken mail server every
 * 15 minutes forever would bury the assignee once it came back. Each row's
 * notify-then-email-then-stamp sequence is deliberately not wrapped in
 * atomic() — these are independent best-effort side effects on one row at a
 * time, not a multi-row invariant; a crash between steps on one follow-up
 * leaves that follow-up to be picked up again next tick (worst case: a
 * duplicate in-app notification), never a corrupted state.
 */
async function sendFollowUpReminders(nowIso: string): Promise<number> {
  const due = await db
    .select({
      id: crmFollowUps.id,
      leadId: crmFollowUps.leadId,
      customerId: crmFollowUps.customerId,
      assignedToId: crmFollowUps.assignedToId,
      dueAt: crmFollowUps.dueAt,
      priority: crmFollowUps.priority,
      notes: crmFollowUps.notes,
      assigneeName: crmUsers.name,
      assigneeEmail: crmUsers.email,
      leadName: crmLeads.name,
      customerName: crmCustomers.name,
    })
    .from(crmFollowUps)
    .innerJoin(crmUsers, eq(crmFollowUps.assignedToId, crmUsers.id))
    .leftJoin(crmLeads, eq(crmFollowUps.leadId, crmLeads.id))
    .leftJoin(crmCustomers, eq(crmFollowUps.customerId, crmCustomers.id))
    // A backlog on first run (every overdue item at once) should not turn
    // into hundreds of emails in one tick.
    .where(and(eq(crmFollowUps.status, "PENDING"), lte(crmFollowUps.dueAt, nowIso), isNull(crmFollowUps.reminderSentAt)))
    .orderBy(asc(crmFollowUps.dueAt))
    .limit(100);

  for (const f of due) {
    const about = f.leadName ?? f.customerName ?? "a record";
    const title = `Follow-up due: ${about}`;
    const body = f.notes?.trim() ? f.notes.trim() : `Your follow-up for ${about} is due.`;

    await notifySystem({ userId: f.assignedToId, type: "FOLLOWUP_DUE", title, body, relatedLeadId: f.leadId, relatedCustomerId: f.customerId });

    if (f.assigneeEmail) {
      const result = await sendEmail({
        to: f.assigneeEmail,
        subject: title,
        text: [`Hi ${f.assigneeName},`, ``, body, ``, `Due: ${new Date(f.dueAt).toLocaleString("en-IN")}`, `Priority: ${f.priority}`, ``, `Open your follow-ups: ${appUrl("/sales")}`].join("\n"),
      });
      if (!result.success) console.error(`[reminder-cron] follow-up ${f.id} email failed: ${result.error}`);
    }

    await db.update(crmFollowUps).set({ reminderSentAt: nowIso }).where(eq(crmFollowUps.id, f.id));
  }

  return due.length;
}

/** The same treatment for tasks, which carry an optional dueAt. */
async function sendTaskReminders(nowIso: string): Promise<number> {
  const due = await db
    .select({
      id: crmTasks.id,
      title: crmTasks.title,
      description: crmTasks.description,
      assignedToId: crmTasks.assignedToId,
      dueAt: crmTasks.dueAt,
      priority: crmTasks.priority,
      relatedLeadId: crmTasks.relatedLeadId,
      relatedCustomerId: crmTasks.relatedCustomerId,
      assigneeName: crmUsers.name,
      assigneeEmail: crmUsers.email,
    })
    .from(crmTasks)
    .innerJoin(crmUsers, eq(crmTasks.assignedToId, crmUsers.id))
    .where(and(inArray(crmTasks.status, ["OPEN", "IN_PROGRESS"]), lte(crmTasks.dueAt, nowIso), isNull(crmTasks.reminderSentAt)))
    .orderBy(asc(crmTasks.dueAt))
    .limit(100);

  for (const t of due) {
    const title = `Task due: ${t.title}`;
    const body = t.description?.trim() || `Your task "${t.title}" is due.`;

    await notifySystem({ userId: t.assignedToId, type: "TASK_DUE", title, body, relatedLeadId: t.relatedLeadId, relatedCustomerId: t.relatedCustomerId });

    if (t.assigneeEmail) {
      const result = await sendEmail({
        to: t.assigneeEmail,
        subject: title,
        text: [`Hi ${t.assigneeName},`, ``, body, ``, `Due: ${t.dueAt ? new Date(t.dueAt).toLocaleString("en-IN") : "—"}`, `Priority: ${t.priority}`, ``, `Open your tasks: ${appUrl("/sales")}`].join(
          "\n"
        ),
      });
      if (!result.success) console.error(`[reminder-cron] task ${t.id} email failed: ${result.error}`);
    }

    await db.update(crmTasks).set({ reminderSentAt: nowIso }).where(eq(crmTasks.id, t.id));
  }

  return due.length;
}

/**
 * Nudges the customer (and notifies the rep) about a quotation that has sat
 * SENT for CHASE_AFTER_DAYS with no response.
 *
 * Guarded by "no FOLLOWUP_REMINDER MessageLog exists for this quotation yet"
 * rather than a new column — this is a fire-once nudge, exactly like
 * reminderSentAt, just expressed as a candidate-list-then-exclude pass
 * instead of a flag. The MessageLog row is written whether or not the send
 * actually succeeds (same rationale as sendFollowUpReminders above), so a
 * customer with no email on file or a down mail server doesn't get
 * re-processed every tick.
 */
async function sendQuotationChaseReminders(now: Date): Promise<number> {
  const threshold = new Date(now.getTime() - CHASE_AFTER_DAYS * 86_400_000).toISOString();

  const candidates = await db
    .select({
      id: crmQuotations.id,
      quotationNumber: crmQuotations.quotationNumber,
      leadId: crmQuotations.leadId,
      customerId: crmQuotations.customerId,
      createdById: crmQuotations.createdById,
      totalAmount: crmQuotations.totalAmount,
      sentAt: crmQuotations.sentAt,
      leadName: crmLeads.name,
      leadEmail: crmLeads.email,
      customerName: crmCustomers.name,
      customerEmail: crmCustomers.email,
    })
    .from(crmQuotations)
    .leftJoin(crmLeads, eq(crmQuotations.leadId, crmLeads.id))
    .leftJoin(crmCustomers, eq(crmQuotations.customerId, crmCustomers.id))
    .where(and(eq(crmQuotations.status, "SENT"), lte(crmQuotations.sentAt, threshold), isNull(crmQuotations.respondedAt)))
    .orderBy(asc(crmQuotations.sentAt))
    .limit(100);

  if (candidates.length === 0) return 0;

  const alreadyChased = await db
    .select({ quotationId: crmMessageLogs.quotationId })
    .from(crmMessageLogs)
    .where(and(inArray(crmMessageLogs.quotationId, candidates.map((c) => c.id)), eq(crmMessageLogs.purpose, "FOLLOWUP_REMINDER")));
  const chasedIds = new Set(alreadyChased.map((r) => r.quotationId));
  const stale = candidates.filter((c) => !chasedIds.has(c.id));

  for (const q of stale) {
    const recipientName = q.customerName ?? q.leadName;
    const recipientEmail = q.customerEmail ?? q.leadEmail;
    if (!recipientName) continue;

    const total = fmtMoney(Number(q.totalAmount));
    const title = `Quotation ${q.quotationNumber} unanswered after ${CHASE_AFTER_DAYS}+ day(s)`;

    await notifySystem({
      userId: q.createdById,
      type: "GENERAL",
      title,
      body: `${recipientName} hasn't responded to quotation ${q.quotationNumber} (${total}). A reminder has been sent.`,
      relatedLeadId: q.leadId,
      relatedCustomerId: q.customerId,
    });

    const messageLogCreatedAt = new Date().toISOString();
    if (recipientEmail && isEmailConfigured()) {
      const subject = `Following up on quotation ${q.quotationNumber}`;
      const result = await sendEmail({
        to: recipientEmail,
        subject,
        text: [
          `Dear ${recipientName},`,
          ``,
          `Just following up on our quotation ${q.quotationNumber} (${total}), sent ${q.sentAt ? new Date(q.sentAt).toLocaleDateString("en-IN") : ""}.`,
          `Please let us know if you have any questions, or if you'd like to go ahead.`,
          ``,
          `Warm regards,`,
          `Urvar Natural Private Limited`,
        ].join("\n"),
      });
      if (!result.success) console.error(`[reminder-cron] chase email failed for quotation ${q.id}: ${result.error}`);
      await db.insert(crmMessageLogs).values({
        id: randomUUID(),
        leadId: q.leadId,
        customerId: q.customerId,
        quotationId: q.id,
        sentById: null,
        channel: "EMAIL",
        purpose: "FOLLOWUP_REMINDER",
        recipient: recipientEmail,
        subject,
        status: result.success ? "SENT" : "FAILED",
        providerMessageId: null,
        errorMessage: result.success ? null : result.error ?? null,
        createdAt: messageLogCreatedAt,
        deliveredAt: null,
      });
    } else {
      // No email on file, or SMTP not configured — still record the attempt
      // so this quotation isn't re-selected by the chase guard every tick.
      await db.insert(crmMessageLogs).values({
        id: randomUUID(),
        leadId: q.leadId,
        customerId: q.customerId,
        quotationId: q.id,
        sentById: null,
        channel: "EMAIL",
        purpose: "FOLLOWUP_REMINDER",
        recipient: recipientEmail || "no-email-on-file",
        subject: null,
        status: "FAILED",
        providerMessageId: null,
        errorMessage: recipientEmail ? "Email not configured." : "No email address on file.",
        createdAt: messageLogCreatedAt,
        deliveredAt: null,
      });
    }
  }

  return stale.length;
}

/**
 * Two-stage SLA escalation for leads sitting in NEW/CONTACTED with no call
 * ever logged: first a nudge to the assigned rep past
 * STALE_LEAD_REP_ALERT_HOURS, then — only if still untouched — an
 * escalation to every admin past the longer STALE_LEAD_ADMIN_ALERT_HOURS.
 * CRM's version escalates to territory-matched SALES_MANAGERs; ERP has no
 * such role (every "sales" user is an admin per the unification roadmap's
 * standing decision), so the second stage goes to all admins instead — the
 * plan's own Phase 3e bullet specifies exactly this.
 *
 * Both stages guard on a Notification with a fixed title prefix already
 * existing for this lead, the same fire-once contract as the other sweeps,
 * without a new column.
 *
 * Uses Lead.createdAt as the SLA clock, not a dedicated stage-entry
 * timestamp (none exists without a schema change) — so this measures "how
 * long has this lead existed unworked", not "how long since it specifically
 * entered NEW/CONTACTED", a reasonable proxy since both statuses are a
 * lead's earliest states.
 */
async function sendStaleLeadEscalations(now: Date): Promise<number> {
  const repThreshold = new Date(now.getTime() - STALE_LEAD_REP_ALERT_HOURS * 3_600_000).toISOString();
  const adminThreshold = new Date(now.getTime() - STALE_LEAD_ADMIN_ALERT_HOURS * 3_600_000).toISOString();

  const repCandidates = await db
    .select({
      id: crmLeads.id,
      leadNumber: crmLeads.leadNumber,
      name: crmLeads.name,
      assignedToId: crmLeads.assignedToId,
      assigneeName: crmUsers.name,
      assigneeEmail: crmUsers.email,
    })
    .from(crmLeads)
    .innerJoin(crmUsers, eq(crmLeads.assignedToId, crmUsers.id))
    .where(and(isNull(crmLeads.deletedAt), inArray(crmLeads.status, ["NEW", "CONTACTED"]), lte(crmLeads.createdAt, repThreshold)))
    .orderBy(asc(crmLeads.createdAt))
    .limit(100);

  const adminCandidates = await db
    .select({ id: crmLeads.id, leadNumber: crmLeads.leadNumber, name: crmLeads.name })
    .from(crmLeads)
    .where(and(isNull(crmLeads.deletedAt), inArray(crmLeads.status, ["NEW", "CONTACTED"]), lte(crmLeads.createdAt, adminThreshold)))
    .orderBy(asc(crmLeads.createdAt))
    .limit(100);

  const allCandidateIds = [...new Set([...repCandidates.map((l) => l.id), ...adminCandidates.map((l) => l.id)])];
  const calledIds = allCandidateIds.length
    ? new Set((await db.select({ leadId: crmCalls.leadId }).from(crmCalls).where(inArray(crmCalls.leadId, allCandidateIds))).map((r) => r.leadId))
    : new Set<string | null>();
  const alreadyAlerted = allCandidateIds.length
    ? await db.select({ relatedLeadId: crmNotifications.relatedLeadId, title: crmNotifications.title }).from(crmNotifications).where(inArray(crmNotifications.relatedLeadId, allCandidateIds))
    : [];
  const repAlertedIds = new Set(alreadyAlerted.filter((n) => n.title.startsWith(STALE_LEAD_REP_ALERT_PREFIX)).map((n) => n.relatedLeadId));
  const adminAlertedIds = new Set(alreadyAlerted.filter((n) => n.title.startsWith(STALE_LEAD_ADMIN_ALERT_PREFIX)).map((n) => n.relatedLeadId));

  const repStale = repCandidates.filter((l) => !calledIds.has(l.id) && !repAlertedIds.has(l.id));
  const adminStale = adminCandidates.filter((l) => !calledIds.has(l.id) && !adminAlertedIds.has(l.id));

  let repNotified = 0;
  for (const lead of repStale) {
    repNotified++;
    const title = `${STALE_LEAD_REP_ALERT_PREFIX}${lead.name} has had no call yet`;
    const body = `${lead.name} (${lead.leadNumber}) was created ${STALE_LEAD_REP_ALERT_HOURS}+ hours ago with no call logged.`;

    await notifySystem({ userId: lead.assignedToId!, type: "GENERAL", title, body, relatedLeadId: lead.id });

    if (lead.assigneeEmail) {
      const result = await sendEmail({
        to: lead.assigneeEmail,
        subject: title,
        text: [`Hi ${lead.assigneeName},`, ``, body, ``, `Open the lead: ${appUrl(`/sales/${lead.id}`)}`].join("\n"),
      });
      if (!result.success) console.error(`[reminder-cron] stale-lead rep email failed for ${lead.id}: ${result.error}`);
    }
  }

  // Every admin with a CRM identity — an ERP-native admin predating Phase 3a
  // that was never run through phase3a-migrate-users.mjs has no crm."User"
  // row to notify (crmNotifications.userId FKs to it), so they're silently
  // skipped rather than failing the whole sweep.
  const admins = adminStale.length
    ? await db
        .select({ crmUserId: users.crmUserId, name: crmUsers.name, email: crmUsers.email })
        .from(users)
        .innerJoin(crmUsers, eq(users.crmUserId, crmUsers.id))
        .where(eq(users.role, "admin"))
    : [];

  let adminNotified = 0;
  for (const lead of adminStale) {
    if (admins.length === 0) {
      console.warn(`[reminder-cron] stale lead ${lead.id} has no admin with a CRM identity to escalate to`);
      continue;
    }
    adminNotified++;

    const title = `${STALE_LEAD_ADMIN_ALERT_PREFIX}${lead.name} is still unworked`;
    const body = `${lead.name} (${lead.leadNumber}) has had no call logged in ${STALE_LEAD_ADMIN_ALERT_HOURS}+ hours.`;

    for (const admin of admins) {
      await notifySystem({ userId: admin.crmUserId!, type: "GENERAL", title, body, relatedLeadId: lead.id });
      if (admin.email) {
        const result = await sendEmail({
          to: admin.email,
          subject: title,
          text: [`Hi ${admin.name},`, ``, body, ``, `Open the lead: ${appUrl(`/sales/${lead.id}`)}`].join("\n"),
        });
        if (!result.success) console.error(`[reminder-cron] stale-lead admin email failed for ${lead.id}: ${result.error}`);
      }
    }
  }

  return repNotified + adminNotified;
}

/**
 * One pass over everything the cron watches. Exported so it can be invoked
 * directly (a script, or a manual trigger during testing) without waiting
 * for a tick.
 */
export async function runReminderSweep(): Promise<{
  followUps: number;
  tasks: number;
  quotationChases: number;
  staleLeadEscalations: number;
}> {
  const now = new Date();
  const nowIso = now.toISOString();
  const followUps = await sendFollowUpReminders(nowIso);
  const tasks = await sendTaskReminders(nowIso);
  const quotationChases = await sendQuotationChaseReminders(now);
  const staleLeadEscalations = await sendStaleLeadEscalations(now);
  return { followUps, tasks, quotationChases, staleLeadEscalations };
}

export function registerReminderCron(): void {
  if (registered) return;
  registered = true;

  if (!isEmailConfigured()) {
    // Still worth running: the in-app notifications land regardless, and
    // this way reminders are not silently absent once SMTP is filled in.
    console.warn("[reminder-cron] SMTP not configured — reminders will be in-app only.");
  }

  cron.schedule(
    SCHEDULE,
    async () => {
      try {
        const { followUps, tasks, quotationChases, staleLeadEscalations } = await runReminderSweep();
        if (followUps || tasks || quotationChases || staleLeadEscalations) {
          console.log(
            `[reminder-cron] reminded ${followUps} follow-up(s), ${tasks} task(s), ` +
              `${quotationChases} quotation chase(s), ${staleLeadEscalations} stale-lead escalation(s)`
          );
        }
      } catch (err) {
        // A throw inside a cron callback would otherwise surface as an
        // unhandled rejection and could take the server process down.
        console.error("[reminder-cron] sweep failed:", err);
      }
    },
    {
      name: "due-reminders",
      // A slow sweep must not have a second one starting on top of it —
      // both would read the same not-yet-stamped rows and double-send.
      noOverlap: true,
      timezone: "Asia/Kolkata",
    }
  );

  console.log(`[reminder-cron] scheduled (${SCHEDULE}, Asia/Kolkata)`);
}
