-- Unification roadmap Phase 4e: loans, fixed assets, depreciation, and
-- periodic stock valuation.
--
-- Documentation only, same convention as 0006/0007: crm."Loan",
-- crm."LoanRepayment", crm."LoanTransaction", crm."FixedAsset",
-- crm."DepreciationEntry", crm."StockValuation" and
-- crm."StockValuationLine" ALREADY EXIST live (confirmed via direct
-- information_schema introspection, 2026-12-12 — all 7 at 0 rows, a clean
-- slate). Nothing here is applied anywhere; it exists as the upgrade
-- record AGENTS.md asks every migration file to be, and is defensive
-- (IF NOT EXISTS / duplicate_object guards) in case it is ever run against
-- an environment that genuinely lacks these tables.
DO $$ BEGIN
  CREATE TYPE crm."LoanStatus" AS ENUM ('ACTIVE', 'CLOSED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."LoanTransactionType" AS ENUM ('PROCESSING_FEE', 'CHARGES', 'TOP_UP');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."FixedAssetStatus" AS ENUM ('ACTIVE', 'DISPOSED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE crm."StockValuationStatus" AS ENUM ('DRAFT', 'POSTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."Loan" (
  "id" text PRIMARY KEY,
  "lenderName" text NOT NULL,
  "lenderReference" text,
  "loanAccountId" text NOT NULL UNIQUE,
  "disbursedToAccountId" text NOT NULL,
  "principal" numeric(14, 2) NOT NULL,
  "annualRatePercent" numeric(6, 3) NOT NULL,
  "tenureMonths" integer NOT NULL,
  "startDate" timestamp NOT NULL,
  "emiAmount" numeric(14, 2) NOT NULL,
  "status" crm."LoanStatus" NOT NULL DEFAULT 'ACTIVE',
  "disbursementEntryId" text UNIQUE,
  "closedAt" timestamp,
  "cancelledAt" timestamp,
  "notes" text,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Loan_status_idx" ON crm."Loan" ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."LoanRepayment" (
  "id" text PRIMARY KEY,
  "loanId" text NOT NULL,
  "installmentNumber" integer NOT NULL,
  "paidDate" timestamp NOT NULL,
  "totalPaid" numeric(14, 2) NOT NULL,
  "principalPortion" numeric(14, 2) NOT NULL,
  "interestPortion" numeric(14, 2) NOT NULL,
  "paidFromAccountId" text NOT NULL,
  "postedEntryId" text UNIQUE,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LoanRepayment_loanId_idx" ON crm."LoanRepayment" ("loanId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LoanRepayment_loanId_installmentNumber_idx" ON crm."LoanRepayment" ("loanId", "installmentNumber");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."LoanTransaction" (
  "id" text PRIMARY KEY,
  "loanId" text NOT NULL,
  "type" crm."LoanTransactionType" NOT NULL,
  "txnDate" timestamp NOT NULL,
  "amount" numeric(14, 2) NOT NULL,
  "accountId" text NOT NULL,
  "notes" text,
  "postedEntryId" text UNIQUE,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "LoanTransaction_loanId_idx" ON crm."LoanTransaction" ("loanId");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."FixedAsset" (
  "id" text PRIMARY KEY,
  "name" text NOT NULL,
  "assetAccountId" text NOT NULL,
  "purchaseDate" timestamp NOT NULL,
  "cost" numeric(14, 2) NOT NULL,
  "depreciationRatePercent" numeric(6, 3) NOT NULL,
  "salvageValue" numeric(14, 2) NOT NULL DEFAULT 0,
  "paidFromAccountId" text,
  "sourcePurchaseInvoiceId" text UNIQUE,
  "status" crm."FixedAssetStatus" NOT NULL DEFAULT 'ACTIVE',
  "postedEntryId" text UNIQUE,
  "disposalDate" timestamp,
  "disposalProceeds" numeric(14, 2),
  "disposalEntryId" text UNIQUE,
  "disposalNotes" text,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "FixedAsset_assetAccountId_idx" ON crm."FixedAsset" ("assetAccountId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "FixedAsset_status_idx" ON crm."FixedAsset" ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."DepreciationEntry" (
  "id" text PRIMARY KEY,
  "fixedAssetId" text NOT NULL,
  "financialYear" integer NOT NULL,
  "openingWdv" numeric(14, 2) NOT NULL,
  "amount" numeric(14, 2) NOT NULL,
  "closingWdv" numeric(14, 2) NOT NULL,
  "postedEntryId" text UNIQUE,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "DepreciationEntry_fixedAssetId_idx" ON crm."DepreciationEntry" ("fixedAssetId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "DepreciationEntry_fixedAssetId_financialYear_idx" ON crm."DepreciationEntry" ("fixedAssetId", "financialYear");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."StockValuation" (
  "id" text PRIMARY KEY,
  "companyId" text NOT NULL,
  "periodId" text NOT NULL UNIQUE,
  "valuationDate" timestamp NOT NULL,
  "totalValue" numeric(14, 2) NOT NULL,
  "notes" text,
  "status" crm."StockValuationStatus" NOT NULL DEFAULT 'DRAFT',
  "postedEntryId" text UNIQUE,
  "postedAt" timestamp,
  "cancelledAt" timestamp,
  "createdById" text NOT NULL,
  "createdAt" timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamp NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "StockValuation_companyId_idx" ON crm."StockValuation" ("companyId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "StockValuation_status_idx" ON crm."StockValuation" ("status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS crm."StockValuationLine" (
  "id" text PRIMARY KEY,
  "valuationId" text NOT NULL,
  "productId" text NOT NULL,
  "quantityOnHand" numeric(12, 2) NOT NULL,
  "unitCost" numeric(14, 4) NOT NULL,
  "costSource" text NOT NULL,
  "value" numeric(14, 2) NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "StockValuationLine_valuationId_productId_key" ON crm."StockValuationLine" ("valuationId", "productId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "StockValuationLine_valuationId_idx" ON crm."StockValuationLine" ("valuationId");
