// Ported from D:\urvar-crm\tests\posting.test.ts, adapted to Drizzle.
// Every call needs both postedById (crm."User" id) and actorId (ERP's own
// numeric users.id, for writeAudit()) — see lib/accounting/posting.ts's
// header comment for why ERP has two id spaces where CRM had one.
import { describe, it, expect } from "vitest";
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Tx } from "@/db";
import { crmAccountMappings, crmJournalEntries, crmJournalLines, crmFinancialPeriods } from "@/db/crm-schema";
import { auditLog } from "@/db/schema";
import { postJournalEntry, reverseJournalEntry, PostingError } from "@/lib/accounting/posting";
import { toAmountString, sum } from "@/lib/accounting/money";
import { withRollback, testUserId, accountId, openPeriodDate } from "./helpers/db";

/**
 * Integration tests for the posting service.
 *
 * Every one runs inside a transaction that is always rolled back — see
 * tests/helpers/db.ts for why this repo points tests at a scratch clone.
 * Nothing here survives the test run, including allocated document numbers.
 */

// A unique key per run so a rolled-back test never collides with a later one.
const key = (name: string) => `TEST:${name}:${Date.now()}:${Math.random().toString(36).slice(2)}`;

// ERP's `users` table (unlike crm."User") has no test-fixture helper here,
// so a fixed throwaway actorId is used for writeAudit() — the FK just needs
// *some* real ERP user row to exist (id 1, the admin seeded in every clone
// of the live DB); the audit row is rolled back along with everything else.
const TEST_ACTOR_ID = 1;

describe("postJournalEntry(): the balance invariant", () => {
  it("posts a balanced entry and returns its number", async () => {
    await withRollback(async (tx) => {
      const result = await postJournalEntry(
        {
          entryDate: await openPeriodDate(tx),
          narration: "Cash sale",
          sourceType: "MANUAL",
          idempotencyKey: key("balanced"),
          postedById: await testUserId(tx),
          actorId: TEST_ACTOR_ID,
          lines: [
            { accountKey: "CASH_ON_HAND", debit: "1050.00" },
            { accountKey: "SALES_REVENUE", credit: "1000.00" },
            { accountKey: "GST_OUTPUT_CGST", credit: "25.00" },
            { accountKey: "GST_OUTPUT_SGST", credit: "25.00" },
          ],
        },
        tx
      );

      expect(result.alreadyPosted).toBe(false);
      expect(result.entryNumber).toMatch(/^JV\/\d{4}-\d{2}\/\d{4}$/);

      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, result.entryId));
      expect(lines).toHaveLength(4);
      expect(toAmountString(sum(lines.map((l) => l.debit)))).toBe("1050.00");
      expect(toAmountString(sum(lines.map((l) => l.credit)))).toBe("1050.00");
    });
  });

  it("refuses an entry whose debits and credits differ", async () => {
    await withRollback(async (tx) => {
      await expect(
        postJournalEntry(
          {
            entryDate: await openPeriodDate(tx),
            narration: "Unbalanced",
            sourceType: "MANUAL",
            idempotencyKey: key("unbalanced"),
            postedById: await testUserId(tx),
            actorId: TEST_ACTOR_ID,
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "100.00" },
              { accountKey: "SALES_REVENUE", credit: "99.99" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/does not balance[\s\S]*0\.01/);
    });
  });

  it("refuses an entry that totals zero", async () => {
    await withRollback(async (tx) => {
      await expect(
        postJournalEntry(
          {
            entryDate: await openPeriodDate(tx),
            narration: "Nothing",
            sourceType: "MANUAL",
            idempotencyKey: key("zero"),
            postedById: await testUserId(tx),
            actorId: TEST_ACTOR_ID,
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "0" },
              { accountKey: "SALES_REVENUE", credit: "0" },
            ],
          },
          tx
        )
      ).rejects.toThrow(PostingError);
    });
  });

  it("refuses fewer than two lines", async () => {
    await withRollback(async (tx) => {
      await expect(
        postJournalEntry(
          {
            entryDate: await openPeriodDate(tx),
            narration: "One-sided",
            sourceType: "MANUAL",
            idempotencyKey: key("oneline"),
            postedById: await testUserId(tx),
            actorId: TEST_ACTOR_ID,
            lines: [{ accountKey: "CASH_ON_HAND", debit: "100.00" }],
          },
          tx
        )
      ).rejects.toThrow(/at least two lines/i);
    });
  });
});

describe("postJournalEntry(): line-level rules", () => {
  const base = async (tx: Tx) => ({
    entryDate: await openPeriodDate(tx),
    narration: "Line rules",
    sourceType: "MANUAL" as const,
    postedById: await testUserId(tx),
    actorId: TEST_ACTOR_ID,
  });

  it("refuses a negative amount instead of treating it as the other side", async () => {
    await withRollback(async (tx) => {
      await expect(
        postJournalEntry(
          {
            ...(await base(tx)),
            idempotencyKey: key("negative"),
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "-100.00" },
              { accountKey: "SALES_REVENUE", credit: "-100.00" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/non-negative/i);
    });
  });

  it("refuses a line carrying both a debit and a credit", async () => {
    await withRollback(async (tx) => {
      await expect(
        postJournalEntry(
          {
            ...(await base(tx)),
            idempotencyKey: key("bothsides"),
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "100.00", credit: "100.00" },
              { accountKey: "SALES_REVENUE", credit: "100.00" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/exactly one of debit or credit/i);
    });
  });

  it("refuses a posting to a grouping account", async () => {
    await withRollback(async (tx) => {
      // 1100 "Current Assets" is a parent — isPostable false.
      await expect(
        postJournalEntry(
          {
            ...(await base(tx)),
            idempotencyKey: key("parent"),
            lines: [
              { accountId: await accountId(tx, "1100"), debit: "100.00" },
              { accountKey: "SALES_REVENUE", credit: "100.00" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/grouping account/i);
    });
  });

  it("refuses an unmapped account key by name", async () => {
    await withRollback(async (tx) => {
      await tx.delete(crmAccountMappings).where(eq(crmAccountMappings.key, "CASH_ON_HAND"));
      await expect(
        postJournalEntry(
          {
            ...(await base(tx)),
            idempotencyKey: key("unmapped"),
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "100.00" },
              { accountKey: "SALES_REVENUE", credit: "100.00" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/CASH_ON_HAND/);
    });
  });
});

describe("postJournalEntry(): idempotency", () => {
  it("returns the existing entry instead of posting twice", async () => {
    await withRollback(async (tx) => {
      const input = {
        entryDate: await openPeriodDate(tx),
        narration: "Double submit",
        sourceType: "SALES_INVOICE" as const,
        sourceId: "invoice-xyz",
        idempotencyKey: key("idem"),
        postedById: await testUserId(tx),
        actorId: TEST_ACTOR_ID,
        lines: [
          { accountKey: "AR_TRADE" as const, debit: "500.00" },
          { accountKey: "SALES_REVENUE" as const, credit: "500.00" },
        ],
      };

      const first = await postJournalEntry(input, tx);
      const second = await postJournalEntry(input, tx);

      expect(first.alreadyPosted).toBe(false);
      expect(second.alreadyPosted).toBe(true);
      expect(second.entryId).toBe(first.entryId);
      expect(second.entryNumber).toBe(first.entryNumber);

      const entries = await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.idempotencyKey, input.idempotencyKey));
      expect(entries).toHaveLength(1);

      const lines = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, first.entryId));
      expect(lines).toHaveLength(2);
    });
  });
});

describe("postJournalEntry(): period control", () => {
  it("refuses to post into a closed period", async () => {
    await withRollback(async (tx) => {
      const date = await openPeriodDate(tx);
      const dateIso = date.toISOString();
      // Must be the period that actually covers `date`, not just any OPEN
      // row — there are 12 OPEN periods and an unordered "first OPEN" pick
      // can land on a different one than `date` falls into, which closes
      // the wrong period and lets the posting through.
      const period = (await tx.select({ id: crmFinancialPeriods.id }).from(crmFinancialPeriods).where(and(lte(crmFinancialPeriods.startDate, dateIso), gte(crmFinancialPeriods.endDate, dateIso))))[0];
      await tx.update(crmFinancialPeriods).set({ status: "CLOSED" }).where(eq(crmFinancialPeriods.id, period!.id));

      await expect(
        postJournalEntry(
          {
            entryDate: date,
            narration: "Into a closed period",
            sourceType: "MANUAL",
            idempotencyKey: key("closed"),
            postedById: await testUserId(tx),
            actorId: TEST_ACTOR_ID,
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "100.00" },
              { accountKey: "SALES_REVENUE", credit: "100.00" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/closed and will not accept postings/i);
    });
  });

  it("refuses a date no period covers", async () => {
    await withRollback(async (tx) => {
      await expect(
        postJournalEntry(
          {
            entryDate: new Date(1990, 0, 1, 12),
            narration: "Before the books existed",
            sourceType: "MANUAL",
            idempotencyKey: key("noperiod"),
            postedById: await testUserId(tx),
            actorId: TEST_ACTOR_ID,
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "100.00" },
              { accountKey: "SALES_REVENUE", credit: "100.00" },
            ],
          },
          tx
        )
      ).rejects.toThrow(/no financial period covers/i);
    });
  });
});

describe("reverseJournalEntry()", () => {
  const original = async (tx: Tx) =>
    postJournalEntry(
      {
        entryDate: await openPeriodDate(tx),
        narration: "Original",
        sourceType: "MANUAL",
        idempotencyKey: key("orig"),
        postedById: await testUserId(tx),
        actorId: TEST_ACTOR_ID,
        lines: [
          { accountKey: "AR_TRADE", debit: "750.00", partyType: "CUSTOMER", partyId: "cust-1" },
          { accountKey: "SALES_REVENUE", credit: "750.00" },
        ],
      },
      tx
    );

  it("writes a mirror image and leaves the original's lines untouched", async () => {
    await withRollback(async (tx) => {
      const first = await original(tx);
      const before = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, first.entryId)).orderBy(crmJournalLines.lineNumber);

      const reversal = await reverseJournalEntry({ entryId: first.entryId, reason: "Wrong customer", postedById: await testUserId(tx), actorId: TEST_ACTOR_ID }, tx);

      const after = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, first.entryId)).orderBy(crmJournalLines.lineNumber);
      expect(after).toEqual(before);

      const mirrored = await tx.select().from(crmJournalLines).where(eq(crmJournalLines.entryId, reversal.entryId)).orderBy(crmJournalLines.lineNumber);
      expect(toAmountString(mirrored[0].credit)).toBe("750.00");
      expect(toAmountString(mirrored[0].debit)).toBe("0.00");
      expect(mirrored[0].partyId).toBe("cust-1");

      const originalRow = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, first.entryId)))[0];
      const reversalRow = (await tx.select().from(crmJournalEntries).where(eq(crmJournalEntries.id, reversal.entryId)))[0];
      expect(originalRow!.status).toBe("REVERSED");
      expect(reversalRow!.reversesEntryId).toBe(first.entryId);
      expect(reversalRow!.narration).toContain(first.entryNumber);
      expect(reversalRow!.narration).toContain("Wrong customer");
    });
  });

  it("nets the two entries to zero", async () => {
    await withRollback(async (tx) => {
      const first = await original(tx);
      const reversal = await reverseJournalEntry({ entryId: first.entryId, reason: "Netting check", postedById: await testUserId(tx), actorId: TEST_ACTOR_ID }, tx);
      const lines = await tx.select().from(crmJournalLines).where(inArray(crmJournalLines.entryId, [first.entryId, reversal.entryId]));
      const net = sum(lines.map((l) => l.debit)).minus(sum(lines.map((l) => l.credit)));
      expect(toAmountString(net)).toBe("0.00");
    });
  });

  it("refuses to reverse the same entry twice", async () => {
    await withRollback(async (tx) => {
      const first = await original(tx);
      const userId = await testUserId(tx);
      await reverseJournalEntry({ entryId: first.entryId, reason: "First", postedById: userId, actorId: TEST_ACTOR_ID }, tx);
      await expect(reverseJournalEntry({ entryId: first.entryId, reason: "Second", postedById: userId, actorId: TEST_ACTOR_ID }, tx)).rejects.toThrow(/already been reversed/i);
    });
  });

  it("requires a reason, because that is the audit trail", async () => {
    await withRollback(async (tx) => {
      const first = await original(tx);
      await expect(reverseJournalEntry({ entryId: first.entryId, reason: "   ", postedById: await testUserId(tx), actorId: TEST_ACTOR_ID }, tx)).rejects.toThrow(/needs a reason/i);
    });
  });
});

describe("audit trail", () => {
  it("writes the audit row in the same transaction as the posting", async () => {
    await withRollback(async (tx) => {
      const result = await postJournalEntry(
        {
          entryDate: await openPeriodDate(tx),
          narration: "Audited",
          sourceType: "MANUAL",
          idempotencyKey: key("audit"),
          postedById: await testUserId(tx),
          actorId: TEST_ACTOR_ID,
          lines: [
            { accountKey: "CASH_ON_HAND", debit: "42.00" },
            { accountKey: "SALES_REVENUE", credit: "42.00" },
          ],
        },
        tx
      );

      // A fresh clone of live production can already have an older real
      // "accounting.post" audit row (found via the Phase 6 rehearsal: a
      // clone taken 2026-12-17 had one, while the long-standing
      // urvar_erp_test fixture had none) — order by id desc so the row this
      // transaction just inserted (always the highest serial id) wins,
      // rather than relying on an unordered SELECT's incidental row order.
      const audit = (await tx.select().from(auditLog).where(eq(auditLog.action, "accounting.post")).orderBy(desc(auditLog.id)))[0];
      expect(audit).not.toBeUndefined();
      const after = JSON.parse(audit!.after as string) as Record<string, unknown>;
      expect(after.entryId).toBe(result.entryId);
      expect(after.amount).toBe("42.00");
    });
  });
});

describe("document numbering", () => {
  it("issues consecutive, gapless numbers within a financial year", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);
      const numbers: string[] = [];

      for (let i = 0; i < 5; i++) {
        const r = await postJournalEntry(
          {
            entryDate: date,
            narration: `Sequential ${i}`,
            sourceType: "MANUAL",
            idempotencyKey: key(`seq-${i}`),
            postedById: userId,
            actorId: TEST_ACTOR_ID,
            lines: [
              { accountKey: "CASH_ON_HAND", debit: "1.00" },
              { accountKey: "SALES_REVENUE", credit: "1.00" },
            ],
          },
          tx
        );
        numbers.push(r.entryNumber);
      }

      const serials = numbers.map((n) => Number(n.split("/").pop()));
      for (let i = 1; i < serials.length; i++) {
        expect(serials[i]).toBe(serials[i - 1] + 1);
      }
      expect(new Set(numbers).size).toBe(5);
    });
  });
});

describe("trial balance", () => {
  it("sums to zero across every posted line", async () => {
    await withRollback(async (tx) => {
      const userId = await testUserId(tx);
      const date = await openPeriodDate(tx);

      await postJournalEntry(
        {
          entryDate: date,
          narration: "Invoice",
          sourceType: "SALES_INVOICE",
          idempotencyKey: key("tb-1"),
          postedById: userId,
          actorId: TEST_ACTOR_ID,
          lines: [
            { accountKey: "AR_TRADE", debit: "1180.00" },
            { accountKey: "SALES_REVENUE", credit: "1000.00" },
            { accountKey: "GST_OUTPUT_CGST", credit: "90.00" },
            { accountKey: "GST_OUTPUT_SGST", credit: "90.00" },
          ],
        },
        tx
      );
      await postJournalEntry(
        {
          entryDate: date,
          narration: "Receipt",
          sourceType: "RECEIPT",
          idempotencyKey: key("tb-2"),
          postedById: userId,
          actorId: TEST_ACTOR_ID,
          lines: [
            { accountKey: "BANK_DEFAULT", debit: "1180.00" },
            { accountKey: "AR_TRADE", credit: "1180.00" },
          ],
        },
        tx
      );

      const lines = await tx.select().from(crmJournalLines);
      const totalDebit = sum(lines.map((l) => l.debit));
      const totalCredit = sum(lines.map((l) => l.credit));
      expect(toAmountString(totalDebit.minus(totalCredit))).toBe("0.00");
    });
  });
});
