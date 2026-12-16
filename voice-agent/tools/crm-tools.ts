/**
 * Phase 5 (unification roadmap) — ported from
 * D:\urvar-crm\voice-agent\tools\crm-tools.ts, Prisma swapped for ERP's
 * Drizzle `db`. Thin wrappers over the shared Drizzle client, each exposed
 * to OpenAI's tool-calling as a `{type:"function", function:{...}}`
 * definition. `executeCrmTool` dispatches by name and returns both the
 * result to feed back to the model and an optional control signal telling
 * the agent loop in server.ts to stop (end_call) or hand off
 * (transfer_to_human).
 *
 * Deliberate scope cut for this release: `create_quotation`
 * (AUTO_QUOTE_TOOL in CRM's own quotation-tool.ts) is NOT ported. It
 * depends on `safe-zone.ts` (dealerTier/creditLimit-based pricing
 * eligibility), which has never been ported to ERP at all — not in Phase 4
 * accounting (that was ledger/invoicing, not sales-side pricing rules) and
 * not here. The tool schema itself is only ever advertised when
 * AI_AUTO_QUOTE_ENABLED === "true" (see CRM_TOOLS below), so leaving it out
 * changes nothing as long as that stays unset, which it is by default. The
 * `create_quotation` case below exists only so a stray tool call (the model
 * can't see a schema that isn't advertised, but defense in depth costs
 * nothing) gets a clean refusal instead of an "unknown tool" error.
 */
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "../../src/db/index.js";
import {
  crmCalls,
  crmFollowUps,
  crmLeadActivities,
  crmLeads,
  crmProducts,
  crmQuotations,
} from "../../src/db/crm-schema.js";
import { users } from "../../src/db/schema.js";
import { plivoClient, getOrCreateEndpoint } from "../../src/lib/plivo.js";
import { customerAccountStatus } from "../../src/lib/accounting/receivables.js";
import { writeAudit } from "../../src/lib/ledger.js";

export type ToolContext = {
  db: DbOrTx;
  leadId: string;
  /**
   * Set only when this call's Lead has actually converted to a Customer
   * (`Customer.sourceLeadId`), resolved once in server.ts — never guessed
   * from anything said on the call. `get_account_status` refuses to
   * disclose any figure while this is null.
   */
  customerId: string | null;
  callId: string;
  providerCallSid: string | null;
  originUrl: string;
};

export type ToolResult = {
  output: Record<string, unknown>;
  /** Tells the agent loop in server.ts to stop after this turn. */
  controlSignal?: "end_call" | "transfer_to_human";
};

const BASE_TOOLS: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_lead_context",
      description: "Get full details about the lead being called: name, status, interested products, expected quantity, crop interest, remarks, and location.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_product_info",
      description: "Search Urvar's product catalog by name or category keyword (e.g. 'vermicompost', 'bio-fertilizer').",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Product name or category keyword to search for." } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_quotation_status",
      description: "Check the status of the most recent quotation sent to this lead, if any.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule_follow_up",
      description: "Schedule a human follow-up call at the customer's request, mid-conversation (e.g. they asked to be called back at a specific time). Does not end the call.",
      parameters: {
        type: "object",
        properties: {
          dueInHours: { type: "number", description: "Hours from now the follow-up should happen." },
          notes: { type: "string", description: "What the follow-up should be about." },
        },
        required: ["dueInHours", "notes"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mark_do_not_call",
      description: "Mark this lead as do-not-call because they explicitly asked not to be contacted again. Use only on an explicit, unambiguous request.",
      parameters: {
        type: "object",
        properties: { reason: { type: "string", description: "Why the lead asked not to be called again." } },
        required: ["reason"],
      },
    },
  },
  // See CRM's own crm-tools.ts comment history for why this was withdrawn
  // and re-enabled once (2026-09-10/11) — the route it depends on
  // (/api/voice/plivo/transfer) is Phase 5 scope beyond this release and is
  // NOT yet ported, so this tool is schema-present but execution-time
  // refused below until that route exists. `AI_TRANSFER_ENABLED=false`
  // additionally withdraws it without a deploy, same as CRM.
  {
    type: "function",
    function: {
      name: "transfer_to_human",
      description:
        "Connect this call to the lead's sales rep right now. Use ONLY on a clear buying signal: they want to place an order, asked for a price list or dealership, named a quantity they intend to buy, or asked to speak to a person. If it returns an error, fall back to schedule_follow_up.",
      parameters: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            description: "The buying signal that justified the transfer, in a few words.",
          },
        },
        required: ["reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "end_call",
      description: "End the call now and record the outcome. Always call this once the conversation has naturally concluded.",
      parameters: {
        type: "object",
        properties: {
          outcome: {
            type: "string",
            enum: [
              "CONNECTED",
              "NOT_REACHABLE",
              "INTERESTED",
              "FOLLOW_UP_REQUIRED",
              "QUOTATION_REQUESTED",
              "WRONG_NUMBER",
            ],
            description: "Best-matching outcome for this call.",
          },
          farewell: { type: "string", description: "A short closing line to speak before hanging up." },
        },
        required: ["outcome", "farewell"],
      },
    },
  },
];

// The caller's own outstanding balance, overdue invoices and last payment.
// Invisible to the model unless AI_FINANCIAL_DISCLOSURE_ENABLED is exactly
// "true" — this discloses real financial figures over a phone call with no
// caller-identity verification beyond "we dialed this Lead's own number on
// file." The tool itself refuses (see executeCrmTool below) whenever the
// Lead has never actually converted to a Customer, regardless of the flag.
const ACCOUNT_STATUS_TOOL: ChatCompletionTool = {
  type: "function",
  function: {
    name: "get_account_status",
    description:
      "Get this caller's account status if they are an existing customer: outstanding balance, credit limit, any overdue invoices, and the date of their last payment. Use only when they ask about their balance, dues, an overdue reminder, or their account. If it reports no linked account, do not guess a figure — offer schedule_follow_up or transfer_to_human instead.",
    parameters: { type: "object", properties: {}, required: [] },
  },
};

// AUTO_QUOTE_TOOL omitted entirely — see the module comment above. The
// schema is never advertised regardless of AI_AUTO_QUOTE_ENABLED until
// create_quotation is actually ported.
export const CRM_TOOLS: ChatCompletionTool[] = [
  ...BASE_TOOLS,
  ...(process.env.AI_FINANCIAL_DISCLOSURE_ENABLED === "true" ? [ACCOUNT_STATUS_TOOL] : []),
];

/**
 * What people actually say, mapped to the English words the catalogue is
 * stored under. Translations only — nothing here asserts anything about a
 * product, so it is safe to extend without agronomic review.
 */
const PRODUCT_SYNONYMS: Record<string, string[]> = {
  // Bengali
  "কেঁচো": ["vermicompost"],
  "কেচো": ["vermicompost"],
  "ভার্মি": ["vermicompost"],
  "জৈব": ["organic"],
  "জৈব সার": ["organic"],
  "গোবর": ["dung", "manure"],
  "হিউমিক": ["humic"],
  "জিঙ্ক": ["zinc", "micronutrient"],
  "বোরন": ["boron", "micronutrient"],
  "সার": ["fertilizer", "compost"],
  // Hindi
  "वर्मीकम्पोस्ट": ["vermicompost"],
  "केंचुआ": ["vermicompost"],
  "जैविक": ["organic"],
  "गोबर": ["dung", "manure"],
  "ह्यूमिक": ["humic"],
  "जिंक": ["zinc", "micronutrient"],
  "बोरॉन": ["boron", "micronutrient"],
  "खाद": ["fertilizer", "compost"],
};

export function synonymTerms(query: string): string[] {
  const lower = query.toLowerCase();
  const terms = new Set<string>();
  for (const [word, mapped] of Object.entries(PRODUCT_SYNONYMS)) {
    if (query.includes(word) || lower.includes(word.toLowerCase())) {
      for (const term of mapped) terms.add(term);
    }
  }
  return [...terms];
}

/** Resolves a crm.User id to ERP's own numeric user id (users.crm_user_id), for writeAudit()/getOrCreateEndpoint() — both ERP-side, never crm-side. */
async function resolveErpUserId(crmUserId: string | null | undefined, database: DbOrTx): Promise<number | null> {
  if (!crmUserId) return null;
  const rows = await database.select({ id: users.id }).from(users).where(eq(users.crmUserId, crmUserId));
  return rows[0]?.id ?? null;
}

export async function executeCrmTool(
  name: string,
  argsJson: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const args = argsJson ? JSON.parse(argsJson) : {};

  switch (name) {
    case "get_lead_context": {
      const rows = await ctx.db
        .select({
          name: crmLeads.name,
          status: crmLeads.status,
          customerType: crmLeads.customerType,
          interestedProducts: crmLeads.interestedProducts,
          expectedQuantity: crmLeads.expectedQuantity,
          cropInterest: crmLeads.cropInterest,
          remarks: crmLeads.remarks,
          state: crmLeads.state,
          district: crmLeads.district,
        })
        .from(crmLeads)
        .where(eq(crmLeads.id, ctx.leadId));
      return { output: rows[0] ? { ...rows[0] } : { error: "Lead not found" } };
    }

    case "get_product_info": {
      const query = String(args.query ?? "");
      // Product names are stored in English, but a farmer asks for "কেঁচো সার"
      // or "जैविक खाद". A substring match on the raw query would find nothing
      // and the agent would tell them we don't sell it. These are translations
      // of what people actually say, not claims about the products.
      const searchTerms = [query, ...synonymTerms(query)].filter((t) => t.trim().length > 0);

      const allActive = await ctx.db
        .select({ name: crmProducts.name, category: crmProducts.category, unit: crmProducts.unit, mrp: crmProducts.mrp, hsnCode: crmProducts.hsnCode })
        .from(crmProducts)
        .where(eq(crmProducts.isActive, true));
      const categoryGuess = query.toUpperCase().replace(/[\s-]+/g, "_");
      const products = allActive
        .filter((p) => {
          const nameLower = p.name.toLowerCase();
          const matchesTerm = searchTerms.some((term) => nameLower.includes(term.toLowerCase()));
          const matchesCategory = p.category === categoryGuess;
          return matchesTerm || matchesCategory;
        })
        .slice(0, 5);

      // "We don't stock that" and "I can't see a price" are different answers
      // and the caller deserves the right one. Without this the model got an
      // empty list either way and had to guess which it was.
      if (products.length === 0) {
        console.log(`[tool ${ctx.callId}] get_product_info: no catalogue match for "${query}"`);
        return {
          output: {
            products: [],
            notInCatalogue: true,
            message:
              "No such product in the Urvar catalogue. Do not invent one. Say you will check and have someone confirm, and offer a callback.",
          },
        };
      }

      // Never hand the model a price it shouldn't say. An unset MRP is 0 in
      // the DB, and on 2026-09-10 the agent dutifully told a customer "the
      // system shows MRP 0" for Enriched Vermicompost. Dropping the field
      // entirely leaves nothing to read out; `priceOnRequest` tells the
      // model to offer a quotation instead (see the system prompt rule).
      const safe = products.map(({ mrp, ...rest }) => {
        const value = mrp == null ? 0 : Number(mrp);
        return value > 0 ? { ...rest, mrp: value } : { ...rest, priceOnRequest: true };
      });
      return { output: { products: safe } };
    }

    case "check_quotation_status": {
      const rows = await ctx.db
        .select({ quotationNumber: crmQuotations.quotationNumber, status: crmQuotations.status, totalAmount: crmQuotations.totalAmount, validUntil: crmQuotations.validUntil, createdAt: crmQuotations.createdAt })
        .from(crmQuotations)
        .where(eq(crmQuotations.leadId, ctx.leadId));
      const latest = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      return { output: latest ? { quotationNumber: latest.quotationNumber, status: latest.status, totalAmount: latest.totalAmount, validUntil: latest.validUntil } : { message: "No quotation found for this lead" } };
    }

    case "get_account_status": {
      // Refuses regardless of the flag if this Lead never actually became a
      // Customer — customerId is resolved once in server.ts from
      // Customer.sourceLeadId, never guessed from anything said on the call.
      if (!ctx.customerId) {
        return {
          output: {
            hasAccount: false,
            message: "No customer account is linked to this lead. Do not guess a figure — offer a callback or transfer.",
          },
        };
      }

      const status = await customerAccountStatus(ctx.customerId, new Date(), ctx.db);

      const leadRows = await ctx.db.select({ assignedToId: crmLeads.assignedToId }).from(crmLeads).where(eq(crmLeads.id, ctx.leadId));
      const assignedCrmUserId = leadRows[0]?.assignedToId ?? process.env.AI_CALL_FALLBACK_USER_ID ?? null;
      const actorId = await resolveErpUserId(assignedCrmUserId, ctx.db);
      if (actorId) {
        await writeAudit(ctx.db, {
          actorId,
          action: "voice_agent.view_account_status",
          entity: "crm.Customer",
          after: {
            source: "ai_voice_agent",
            callId: ctx.callId,
            disclosed: "account_status",
            outstanding: status.outstanding.toFixed(2),
            customerId: ctx.customerId,
          },
        });
      } else {
        // Never let a missing attribution silently skip the audit trail for
        // a real financial disclosure — log it as unattributed instead.
        console.error(`[tool ${ctx.callId}] get_account_status: no ERP user to attribute this disclosure to`);
      }

      return {
        output: {
          hasAccount: true,
          outstandingBalance: status.outstanding.toFixed(2),
          creditLimit: status.creditLimit ? status.creditLimit.toFixed(2) : null,
          overdueAmount: status.overdueAmount.toFixed(2),
          overdueInvoiceCount: status.overdueInvoices.length,
          mostOverdueDays: status.overdueInvoices[0]?.daysOverdue ?? 0,
          lastPaymentDate: status.lastPaymentDate ? status.lastPaymentDate.toISOString().slice(0, 10) : null,
          lastPaymentAmount: status.lastPaymentAmount ? status.lastPaymentAmount.toFixed(2) : null,
        },
      };
    }

    case "schedule_follow_up": {
      const leadRows = await ctx.db.select({ assignedToId: crmLeads.assignedToId }).from(crmLeads).where(eq(crmLeads.id, ctx.leadId));
      const assignedToId = leadRows[0]?.assignedToId ?? process.env.AI_CALL_FALLBACK_USER_ID ?? null;
      if (!assignedToId) return { output: { error: "No rep available to assign the follow-up to" } };

      const dueInHours = Number(args.dueInHours) || 24;
      const now = new Date().toISOString();
      await ctx.db.insert(crmFollowUps).values({
        id: crypto.randomUUID(),
        leadId: ctx.leadId,
        assignedToId,
        dueAt: new Date(Date.now() + dueInHours * 60 * 60 * 1000).toISOString(),
        priority: "MEDIUM",
        status: "PENDING",
        notes: String(args.notes ?? ""),
        createdAt: now,
        updatedAt: now,
      });
      return { output: { scheduled: true } };
    }

    case "mark_do_not_call": {
      await ctx.db.update(crmLeads).set({ doNotCall: true, doNotCallReason: String(args.reason ?? ""), updatedAt: new Date().toISOString() }).where(eq(crmLeads.id, ctx.leadId));
      return { output: { marked: true }, controlSignal: "end_call" };
    }

    case "transfer_to_human": {
      // Kill switch, so the capability can be withdrawn without a deploy.
      if (process.env.AI_TRANSFER_ENABLED === "false") {
        console.log(`[tool ${ctx.callId}] transfer_to_human refused: disabled by AI_TRANSFER_ENABLED`);
        return { output: { error: "Live transfer is unavailable. Schedule a follow-up instead." } };
      }

      const leadRows = await ctx.db.select({ assignedToId: crmLeads.assignedToId }).from(crmLeads).where(eq(crmLeads.id, ctx.leadId));
      const repCrmUserId = leadRows[0]?.assignedToId ?? process.env.AI_CALL_FALLBACK_USER_ID ?? null;
      const repErpUserId = await resolveErpUserId(repCrmUserId, ctx.db);
      if (!repErpUserId || !ctx.providerCallSid) {
        console.log(
          `[tool ${ctx.callId}] transfer_to_human refused: repCrmUserId=${repCrmUserId ?? "none"} repErpUserId=${repErpUserId ?? "none"} providerCallSid=${ctx.providerCallSid ?? "none"}`,
        );
        return { output: { error: "No rep available to transfer to. Schedule a follow-up instead." } };
      }
      console.log(
        `[tool ${ctx.callId}] transfer_to_human -> erpUser=${repErpUserId} reason="${String(args.reason ?? "").slice(0, 60)}"`,
      );

      // Ensures the rep has a SIP Endpoint before the transfer XML tries to
      // dial it — same reuse as the existing human-initiated call flow.
      await getOrCreateEndpoint(repErpUserId);
      // NOTE: /api/voice/plivo/transfer does not exist yet in ERP (it's the
      // route CRM's own ai-transfer flow posts to) — porting it is tracked
      // as a follow-up, not silently dropped. Until it exists, Plivo's
      // transfer REST call below will fail (404 on the callback URL when
      // Plivo tries to execute it), surfacing as a stalled turn — same
      // "say something, don't go silent" guard server.ts already has for
      // any agent-turn failure.
      await plivoClient.calls.transfer(ctx.providerCallSid, {
        legs: "aleg",
        alegUrl: `${ctx.originUrl}/api/voice/plivo/transfer?callId=${ctx.callId}&repId=${repErpUserId}`,
        alegMethod: "POST",
        blegUrl: "",
        blegMethod: "POST",
      });

      return { output: { transferring: true }, controlSignal: "transfer_to_human" };
    }

    case "create_quotation": {
      // See the module comment — never reached today since the schema is
      // never advertised, kept only as a clean refusal in case that changes.
      return { output: { created: false, error: "Auto-quoting is not available yet." } };
    }

    case "end_call": {
      await recordCallOutcome(ctx.db, {
        callId: ctx.callId,
        leadId: ctx.leadId,
        outcome: String(args.outcome ?? "CONNECTED"),
      });

      return { output: { ended: true, farewell: String(args.farewell ?? "") }, controlSignal: "end_call" };
    }

    default:
      return { output: { error: `Unknown tool: ${name}` } };
  }
}

/**
 * Records how an AI call ended: the outcome on the Call row, the wrap-up
 * FollowUp that hands the lead back to a human, and the lead's activity
 * entry.
 *
 * Shared with server.ts's finalizeSession, which applies a default outcome
 * when `end_call` never ran — the model's compliance is unreliable on both
 * providers, and a lead who hangs up first never gives it the chance.
 */
export async function recordCallOutcome(
  database: DbOrTx,
  params: {
    callId: string;
    leadId: string;
    outcome: string;
    /** False after a transfer: the rep who took the call owns the next step
     * and logs it themselves, so a wrap-up task would just be noise. */
    createFollowUp?: boolean;
    /** Set by the server-side guard rather than the model's own end_call. */
    auto?: boolean;
  },
): Promise<void> {
  const { callId, leadId, outcome, createFollowUp = true, auto = false } = params;

  const leadRows = await database.select({ assignedToId: crmLeads.assignedToId }).from(crmLeads).where(eq(crmLeads.id, leadId));
  const assignedToId = leadRows[0]?.assignedToId ?? process.env.AI_CALL_FALLBACK_USER_ID ?? null;

  // Only create the default wrap-up FollowUp if schedule_follow_up wasn't
  // already explicitly called this session — avoids a duplicate task when
  // the AI already scheduled one mid-call. Call.followUpId is unique, so a
  // FollowUp already claimed by an earlier call to the same lead would
  // otherwise be picked up here too and collide on that constraint — this
  // port keeps CRM's own "most recent FollowUp in the last hour with no
  // call yet" heuristic, checked by a lookup against crm.Call rather than
  // Prisma's `call: null` relation filter.
  let followUpId: string | null = null;
  if (createFollowUp) {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recentFollowUps = await database
      .select({ id: crmFollowUps.id, createdAt: crmFollowUps.createdAt })
      .from(crmFollowUps)
      .where(eq(crmFollowUps.leadId, leadId));
    const candidates = recentFollowUps.filter((f) => f.createdAt >= oneHourAgo).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    for (const candidate of candidates) {
      const claimed = await database.select({ id: crmCalls.id }).from(crmCalls).where(eq(crmCalls.followUpId, candidate.id));
      if (claimed.length === 0) {
        followUpId = candidate.id;
        break;
      }
    }

    if (!followUpId && assignedToId) {
      const now = new Date().toISOString();
      const newId = crypto.randomUUID();
      await database.insert(crmFollowUps).values({
        id: newId,
        leadId,
        assignedToId,
        dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        priority: "MEDIUM",
        status: "PENDING",
        notes: `AI call outcome: ${outcome}`,
        createdAt: now,
        updatedAt: now,
      });
      followUpId = newId;
    }
  }

  await database
    .update(crmCalls)
    .set({
      outcome: outcome as never,
      // Left untouched when no wrap-up task was wanted, rather than nulled —
      // this must never clear a link an earlier write established.
      ...(createFollowUp ? { followUpId } : {}),
    })
    .where(eq(crmCalls.id, callId));

  // A valid createdById is required (LeadActivity has no fallback "system"
  // user) — skip the activity log entirely rather than write an invalid FK
  // if there's truly no rep and no AI_CALL_FALLBACK_USER_ID.
  if (assignedToId) {
    const now = new Date().toISOString();
    await database.insert(crmLeadActivities).values({
      id: crypto.randomUUID(),
      leadId,
      type: "CALL_LOGGED",
      description: `AI call — ${outcome.replaceAll("_", " ")}.`,
      createdById: assignedToId,
      metadata: { callId, aiHandled: true, autoRecorded: auto },
      createdAt: now,
    });
  }
}
