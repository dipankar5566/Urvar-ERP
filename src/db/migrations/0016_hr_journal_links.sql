-- HR redesign Release 5: salary instalments and advances post to Accounting.
-- Each row remembers the journal entry that booked it (crm_journal_entries.id),
-- so voiding it can reverse exactly that entry. Nullable on purpose: every
-- row that predates this release has no entry and stays unposted.
ALTER TABLE "salary_payment_instalments" ADD COLUMN "journal_entry_id" text;
--> statement-breakpoint
ALTER TABLE "salary_advances" ADD COLUMN "journal_entry_id" text;
