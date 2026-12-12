-- Unification roadmap Phase 4d: expenses, other income, bank accounts,
-- cheques, bank-statement reconciliation, and the cash/bank catch-all.
--
-- Documentation only, same convention as every earlier phase's migration
-- for a table moved over by the Phase 2 cutover: crm."Expense",
-- crm."ExpenseItem", crm."OtherIncome", crm."OtherIncomeItem",
-- crm."BankAccount", crm."Cheque", crm."BankStatementLine" and
-- crm."CashBankTransaction" ALREADY EXIST live (confirmed via direct
-- information_schema introspection, 2026-12-12 — all 8 at 0 rows, a clean
-- slate unlike Phase 4c's Supplier/PurchaseInvoice). Nothing here is
-- applied anywhere; it exists as the upgrade record AGENTS.md asks every
-- migration file to be, and is defensive (IF NOT EXISTS / duplicate_object
-- guards) in case it is ever run against an environment that genuinely
-- lacks these tables.
DO $$ BEGIN
  CREATE TYPE crm."ExpenseStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."OtherIncomeStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."ChequeDirection" AS ENUM ('RECEIVED', 'ISSUED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."ChequeStatus" AS ENUM ('OPEN', 'DEPOSITED', 'CLEARED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."BankStatementLineStatus" AS ENUM ('UNMATCHED', 'MATCHED', 'IGNORED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."CashBankTxnType" AS ENUM ('DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'BANK_CHARGE', 'INTEREST_INCOME', 'CASH_ADJUSTMENT', 'BANK_ADJ_INCREASE', 'BANK_ADJ_DECREASE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."Expense" (
  "id" text PRIMARY KEY,
  "expenseNumber" text NOT NULL UNIQUE,
  "companyId" text NOT NULL,
  "expenseDate" timestamp NOT NULL,
  "categoryAccountId" text NOT NULL,
  "payeeName" text NOT NULL,
  "description" text,
  "amount" numeric(14, 2) NOT NULL,
  "method" crm."PaymentMethod" NOT NULL,
  "paymentAccountId" text NOT NULL,
  "status" crm."ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
  "submittedAt" timestamp,
  "approvedById" text,
  "approvedAt" timestamp,
  "rejectedReason" text,
  "postedEntryId" text UNIQUE,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL,
  "cgstAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "claimInputCredit" boolean NOT NULL DEFAULT false,
  "igstAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "isGstApplicable" boolean NOT NULL DEFAULT false,
  "roundOff" numeric(6, 2) NOT NULL DEFAULT 0,
  "sgstAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "subtotal" numeric(14, 2) NOT NULL DEFAULT 0,
  "transportAmount" numeric(12, 2) NOT NULL DEFAULT 0
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Expense_categoryAccountId_idx" ON crm."Expense" ("categoryAccountId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Expense_expenseDate_idx" ON crm."Expense" ("expenseDate");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Expense_status_idx" ON crm."Expense" ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."ExpenseItem" (
  "id" text PRIMARY KEY,
  "expenseId" text NOT NULL,
  "description" text NOT NULL,
  "quantity" numeric(12, 2) NOT NULL,
  "unitPrice" numeric(12, 2) NOT NULL,
  "taxRatePercent" numeric(5, 2) NOT NULL DEFAULT 0,
  "taxableValue" numeric(14, 2) NOT NULL,
  "taxAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "lineTotal" numeric(14, 2) NOT NULL,
  "lineNumber" integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ExpenseItem_expenseId_idx" ON crm."ExpenseItem" ("expenseId");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."OtherIncome" (
  "id" text PRIMARY KEY,
  "incomeNumber" text NOT NULL UNIQUE,
  "companyId" text NOT NULL,
  "incomeDate" timestamp NOT NULL,
  "categoryAccountId" text NOT NULL,
  "payerName" text NOT NULL,
  "description" text,
  "amount" numeric(14, 2) NOT NULL,
  "isGstApplicable" boolean NOT NULL DEFAULT false,
  "subtotal" numeric(14, 2) NOT NULL DEFAULT 0,
  "cgstAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "sgstAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "igstAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "roundOff" numeric(6, 2) NOT NULL DEFAULT 0,
  "method" crm."PaymentMethod" NOT NULL,
  "depositAccountId" text NOT NULL,
  "status" crm."OtherIncomeStatus" NOT NULL DEFAULT 'DRAFT',
  "submittedAt" timestamp,
  "approvedById" text,
  "approvedAt" timestamp,
  "rejectedReason" text,
  "postedEntryId" text UNIQUE,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "OtherIncome_categoryAccountId_idx" ON crm."OtherIncome" ("categoryAccountId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "OtherIncome_incomeDate_idx" ON crm."OtherIncome" ("incomeDate");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "OtherIncome_status_idx" ON crm."OtherIncome" ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."OtherIncomeItem" (
  "id" text PRIMARY KEY,
  "otherIncomeId" text NOT NULL,
  "description" text NOT NULL,
  "quantity" numeric(12, 2) NOT NULL,
  "unitPrice" numeric(12, 2) NOT NULL,
  "taxRatePercent" numeric(5, 2) NOT NULL DEFAULT 0,
  "taxableValue" numeric(14, 2) NOT NULL,
  "taxAmount" numeric(14, 2) NOT NULL DEFAULT 0,
  "lineTotal" numeric(14, 2) NOT NULL,
  "lineNumber" integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "OtherIncomeItem_otherIncomeId_idx" ON crm."OtherIncomeItem" ("otherIncomeId");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."BankAccount" (
  "id" text PRIMARY KEY,
  "ledgerAccountId" text NOT NULL UNIQUE,
  "displayName" text NOT NULL,
  "bankName" text,
  "branch" text,
  "accountNumber" text,
  "ifsc" text,
  "accountHolderName" text,
  "upiId" text,
  "isOverdraft" boolean NOT NULL DEFAULT false,
  "printOnInvoice" boolean NOT NULL DEFAULT false,
  "openingBalance" numeric(14, 2) NOT NULL DEFAULT 0,
  "openingDate" timestamp,
  "openingEntryId" text UNIQUE,
  "openingRevision" integer NOT NULL DEFAULT 0,
  "linkedExistingLedger" boolean NOT NULL DEFAULT false,
  "isActive" boolean NOT NULL DEFAULT true,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL,
  "statementColumnMap" jsonb
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BankAccount_isActive_idx" ON crm."BankAccount" ("isActive");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."Cheque" (
  "id" text PRIMARY KEY,
  "direction" crm."ChequeDirection" NOT NULL,
  "status" crm."ChequeStatus" NOT NULL DEFAULT 'OPEN',
  "chequeNumber" text,
  "amount" numeric(14, 2) NOT NULL,
  "chequeDate" timestamp NOT NULL,
  "receiptId" text UNIQUE,
  "supplierPaymentId" text UNIQUE,
  "bankLedgerAccountId" text,
  "transferDate" timestamp,
  "transferEntryId" text UNIQUE,
  "transferRevision" integer NOT NULL DEFAULT 0,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Cheque_direction_idx" ON crm."Cheque" ("direction");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Cheque_status_idx" ON crm."Cheque" ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."BankStatementLine" (
  "id" text PRIMARY KEY,
  "bankAccountId" text NOT NULL,
  "importBatch" text NOT NULL,
  "txnDate" timestamp NOT NULL,
  "description" text NOT NULL,
  "reference" text,
  "withdrawal" numeric(14, 2) NOT NULL DEFAULT 0,
  "deposit" numeric(14, 2) NOT NULL DEFAULT 0,
  "status" crm."BankStatementLineStatus" NOT NULL DEFAULT 'UNMATCHED',
  "matchedJournalLineId" text UNIQUE,
  "matchedAt" timestamp,
  "matchedById" text,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BankStatementLine_bankAccountId_status_idx" ON crm."BankStatementLine" ("bankAccountId", "status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BankStatementLine_importBatch_idx" ON crm."BankStatementLine" ("importBatch");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "BankStatementLine_txnDate_idx" ON crm."BankStatementLine" ("txnDate");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."CashBankTransaction" (
  "id" text PRIMARY KEY,
  "type" crm."CashBankTxnType" NOT NULL,
  "txnDate" timestamp NOT NULL,
  "debitAccountId" text NOT NULL,
  "creditAccountId" text NOT NULL,
  "amount" numeric(14, 2) NOT NULL,
  "reference" text,
  "notes" text,
  "postedEntryId" text UNIQUE,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "CashBankTransaction_txnDate_idx" ON crm."CashBankTransaction" ("txnDate");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "CashBankTransaction_type_idx" ON crm."CashBankTransaction" ("type");
