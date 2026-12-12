// Phase 4e verification (unification roadmap): loans, fixed assets,
// depreciation, stock valuation. Driven through the real UI against a
// DISPOSABLE scratch clone (urvar_erp_verify_phase4e -- a fresh pg_dump/
// pg_restore of urvar_erp_dev, migration 0004 + scripts/phase3a-migrate-
// users.mjs re-applied, NEVER production), served by `next dev` on a spare
// port with NEXT_DIST_DIR=.next-verify4e. Mirrors phase4b/4c/4d's shape:
// vitest proves the lib logic (288 passing), this proves the UI layer end
// to end against real Postgres state.
import { chromium } from "playwright";
import pg from "pg";
import "dotenv/config";

const BASE = `http://localhost:${process.env.VERIFY_PORT ?? "3016"}`;
const dbUrl = new URL(process.env.DATABASE_URL);
dbUrl.pathname = "/urvar_erp_verify_phase4e";
const db = new pg.Client({ connectionString: dbUrl.toString() });
await db.connect();
if ((await db.query("select current_database() d")).rows[0].d !== "urvar_erp_verify_phase4e") throw new Error("not the scratch DB");

const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const fails = [];
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fails.push(msg);
};
const balances = async (entryId) => {
  const r = await one(`select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" where "entryId" = $1`, [entryId]);
  return Math.abs(Number(r.d) - Number(r.c)) < 0.01;
};
const accountId = async (key) => (await one(`select "accountId" from crm."AccountMapping" where key = $1`, [key])).accountId;
const accountByCode = async (code) => (await one(`select id, "isPostable" from crm."LedgerAccount" where code = $1`, [code])).id;

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error" && !msg.location()?.url?.includes("/api/voice/token")) consoleErrors.push(msg.text());
});
const badResponses = [];
page.on("response", (res) => {
  if (res.status() >= 400 && !res.url().includes("/api/voice/token")) badResponses.push(`${res.status()} ${res.url()}`);
});

async function fillByLabel(labelText, value) {
  const container = page.locator("div.space-y-2", { has: page.locator(`label:text-is("${labelText}")`) });
  await container.locator("input, textarea").first().fill(String(value));
}
async function selectByLabel(labelText, optionValue) {
  const container = page.locator("div.space-y-2", { has: page.locator(`label:text-is("${labelText}")`) });
  await container.locator("select").selectOption(optionValue);
}
// A DialogTrigger button's text is often a substring of (or identical to) its
// own dialog's submit button ("Dispose" trigger / "Dispose" submit, "Record
// Repayment" trigger / "Record" submit) -- Playwright's has-text is substring
// matching, so a bare page.click() picks up the already-open trigger instead.
// Scope every submit click to the dialog content to avoid this collision
// (same gotcha phase4d's SKILL.md entry already documents for "Import").
async function dlgClick(text) {
  await page.locator("[data-slot=dialog-content]").locator(`button:has-text("${text}")`).click();
}

async function loginAs(username) {
  await page.context().clearCookies();
  await page.goto(`${BASE}/login`);
  await page.fill("#username", username);
  await page.fill("#password", "verify123");
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
}

await loginAs("urvar_dipan");
check(true, "logged in as urvar_dipan (admin, crm-linked)");

// ---------- nav links ----------
await page.goto(`${BASE}/dashboard`);
for (const href of ["/accounting/loans", "/accounting/fixed-assets", "/accounting/stock-valuation"]) {
  check((await page.locator(`a[href="${href}"]`).count()) > 0, `nav link present: ${href}`);
}

// ========== Scenario 1: Loan -- create, confirm new ledger account under 2220 (not 2210) ==========
const loanGroup2220 = await one(`select id, "isPostable" from crm."LedgerAccount" where code = '2220'`);
const loan2210 = await one(`select id from crm."LedgerAccount" where code = '2210'`);
check(loanGroup2220.isPostable === false, "sanity: 2220 Loan Accounts is non-postable grouping parent (pre-existing fact)");

await page.goto(`${BASE}/accounting/loans`);
await page.click('button:has-text("New Loan")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Lender", "Verify Finance Co");
await fillByLabel("Principal", "100000");
await fillByLabel("Annual rate %", "12");
await fillByLabel("Tenure (months)", "6");
await fillByLabel("EMI amount", "17500");
await page.click('button:has-text("Create Loan")');
await page.waitForURL(/\/accounting\/loans\/[^/]+$/, { timeout: 15000 });

const loan1 = await one(`select * from crm."Loan" where "lenderName" = 'Verify Finance Co' order by "createdAt" desc limit 1`);
check(!!loan1, "loan created");
check(loan1.status === "ACTIVE", `loan status ACTIVE (got ${loan1.status})`);
const loanAccount = await one(`select id, code, "parentId" from crm."LedgerAccount" where id = $1`, [loan1.loanAccountId]);
check(loanAccount.parentId === loanGroup2220.id, `loan's own ledger account is a child of 2220 Loan Accounts (not 2210 -- got parentId ${loanAccount.parentId})`);
check(loanAccount.id !== loan2210.id, "loan account is NOT the pre-existing 2210 Loans account");
check(!!loan1.disbursementEntryId, "disbursement entry recorded");
check(await balances(loan1.disbursementEntryId), "disbursement entry balances");
const disbDebit = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [loan1.disbursementEntryId, loan1.disbursedToAccountId]);
check(Number(disbDebit.debit) === 100000, `disbursement account debited ₹100000 (got ${disbDebit?.debit})`);
const disbCredit = await one(`select credit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [loan1.disbursementEntryId, loan1.loanAccountId]);
check(Number(disbCredit.credit) === 100000, `loan's own account credited ₹100000 (got ${disbCredit?.credit})`);

// Try a loan whose EMI doesn't cover first-period interest -- must be refused.
await page.goto(`${BASE}/accounting/loans`);
await page.click('button:has-text("New Loan")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Lender", "Verify Bad EMI Co");
await fillByLabel("Principal", "1000000");
await fillByLabel("Annual rate %", "24");
await fillByLabel("Tenure (months)", "12");
await fillByLabel("EMI amount", "1000"); // first month interest = 1000000*24/1200 = 20000, way more than 1000
await page.click('button:has-text("Create Loan")');
await page.waitForTimeout(600);
check((await page.locator("[data-slot=dialog-content]").count()) > 0, "loan whose EMI doesn't cover first-period interest is refused -- dialog stays open");
await page.keyboard.press("Escape");
const badLoanExists = await one(`select count(*)::int n from crm."Loan" where "lenderName" = 'Verify Bad EMI Co'`);
check(badLoanExists.n === 0, "the refused loan was not created");

// ========== Scenario 2: EMI repayment, fee, top-up ==========
await page.goto(`${BASE}/accounting/loans/${loan1.id}`);
await page.click('button:has-text("Record Repayment")');
await page.waitForSelector("[data-slot=dialog-content]");
await dlgClick("Record");
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

const repayment1 = await one(`select * from crm."LoanRepayment" where "loanId" = $1 and "installmentNumber" = 1`, [loan1.id]);
check(!!repayment1, "instalment 1 recorded");
// monthlyRate = 12/1200 = 0.01; interest = 100000*0.01 = 1000; principal = 17500-1000=16500
check(Number(repayment1.interestPortion) === 1000, `instalment 1 interest == ₹1000 (12%/12 of ₹100000) (got ${repayment1.interestPortion})`);
check(Number(repayment1.principalPortion) === 16500, `instalment 1 principal == ₹16500 (EMI 17500 - interest 1000) (got ${repayment1.principalPortion})`);
check(await balances(repayment1.postedEntryId), "repayment 1's journal entry balances");
const repay1LoanLine = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [repayment1.postedEntryId, loan1.loanAccountId]);
check(Number(repay1LoanLine.debit) === 16500, `loan account debited the principal portion ₹16500 (got ${repay1LoanLine?.debit})`);
const interestExpenseId = await accountId("INTEREST_EXPENSE");
const repay1InterestLine = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [repayment1.postedEntryId, interestExpenseId]);
check(Number(repay1InterestLine.debit) === 1000, `Interest Expense debited ₹1000 (got ${repay1InterestLine?.debit})`);

// Record a fee (PROCESSING_FEE) -- must NOT touch outstanding principal.
const outstandingBeforeFee = Number((await one(`select "principal" from crm."Loan" where id = $1`, [loan1.id])).principal) - 16500;
await page.click('button:has-text("Record Fee / Charge")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Amount", "500");
await dlgClick("Record");
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });
const fee1 = await one(`select * from crm."LoanTransaction" where "loanId" = $1 and type = 'PROCESSING_FEE' order by "createdAt" desc limit 1`, [loan1.id]);
check(!!fee1 && Number(fee1.amount) === 500, "processing fee recorded, ₹500");
check(await balances(fee1.postedEntryId), "fee's journal entry balances");
const feeLoanLine = await one(`select count(*)::int n from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [fee1.postedEntryId, loan1.loanAccountId]);
check(feeLoanLine.n === 0, "the fee's posting does NOT touch the loan's own account (0 lines against it)");
const loanProcessingFeeId = await accountId("LOAN_PROCESSING_FEE");
const feeExpenseLine = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [fee1.postedEntryId, loanProcessingFeeId]);
check(Number(feeExpenseLine.debit) === 500, `LOAN_PROCESSING_FEE debited ₹500 (got ${feeExpenseLine?.debit})`);

// Record a top-up -- MUST increase outstanding principal.
await page.goto(`${BASE}/accounting/loans/${loan1.id}`);
await page.click('button:has-text("Record Top-up")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Amount", "10000");
await dlgClick("Record");
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });
const topup1 = await one(`select * from crm."LoanTransaction" where "loanId" = $1 and type = 'TOP_UP' order by "createdAt" desc limit 1`, [loan1.id]);
check(!!topup1 && Number(topup1.amount) === 10000, "top-up recorded, ₹10000");
const topupLoanCreditLine = await one(`select credit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [topup1.postedEntryId, loan1.loanAccountId]);
check(Number(topupLoanCreditLine.credit) === 10000, `top-up credits the loan's own account ₹10000, same shape as disbursement (got ${topupLoanCreditLine?.credit})`);

// ========== Scenario 3: pay off a small loan entirely, confirm CLOSED + balance 0.00, then cancel repayment to reopen ==========
await page.goto(`${BASE}/accounting/loans`);
await page.click('button:has-text("New Loan")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Lender", "Verify Tiny Loan Co");
await fillByLabel("Principal", "10000");
await fillByLabel("Annual rate %", "0");
await fillByLabel("Tenure (months)", "1");
await fillByLabel("EMI amount", "10000");
await page.click('button:has-text("Create Loan")');
await page.waitForURL(/\/accounting\/loans\/[^/]+$/, { timeout: 15000 });
const tinyLoan = await one(`select * from crm."Loan" where "lenderName" = 'Verify Tiny Loan Co' order by "createdAt" desc limit 1`);

await page.click('button:has-text("Record Repayment")');
await page.waitForSelector("[data-slot=dialog-content]");
await dlgClick("Record");
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });
const tinyLoanAfter = await one(`select * from crm."Loan" where id = $1`, [tinyLoan.id]);
check(tinyLoanAfter.status === "CLOSED", `tiny loan CLOSED after its single instalment (got ${tinyLoanAfter.status})`);
const tinyLoanBalance = await one(`select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" jl join crm."JournalEntry" je on je.id=jl."entryId" where jl."accountId" = $1 and je.status = 'POSTED'`, [tinyLoan.loanAccountId]);
check(Math.abs(Number(tinyLoanBalance.c) - Number(tinyLoanBalance.d)) < 0.01, `tiny loan's own ledger account nets to exactly 0.00 (debit ${tinyLoanBalance.d}, credit ${tinyLoanBalance.c})`);

const tinyRepayment = await one(`select * from crm."LoanRepayment" where "loanId" = $1`, [tinyLoan.id]);
await page.goto(`${BASE}/accounting/loans/${tinyLoan.id}`);
await page.locator("tr", { has: page.locator(`text=${tinyRepayment.installmentNumber}`) }).locator('button:has-text("Cancel")').click();
await page.waitForTimeout(300);
await page.locator('input[placeholder="Reason"]').first().fill("Verify script test cancel repayment");
await page.locator('button:has-text("Confirm")').first().click();
await page.waitForTimeout(600);
const tinyLoanAfterCancel = await one(`select status from crm."Loan" where id = $1`, [tinyLoan.id]);
check(tinyLoanAfterCancel.status === "ACTIVE", `cancelling the closing repayment reopens the loan to ACTIVE (got ${tinyLoanAfterCancel.status})`);

// Try cancelling the original loan1 (has repayments) -- must be refused until unwound.
await page.goto(`${BASE}/accounting/loans/${loan1.id}`);
const cancelLoanBtnDisabled = await page.locator('button:has-text("Cancel Loan")').isDisabled().catch(() => null);
check(cancelLoanBtnDisabled === true || cancelLoanBtnDisabled === null, `Cancel Loan is disabled/absent on a loan with active repayments (disabled=${cancelLoanBtnDisabled})`);

// Loan statement / account summary sanity check via direct SQL.
const loanLedgerSum = await one(`select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from crm."JournalLine" jl join crm."JournalEntry" je on je.id=jl."entryId" where jl."accountId" = $1 and je.status='POSTED'`, [loan1.loanAccountId]);
const expectedOutstanding = 100000 - 16500 + 10000; // principal - principal paid + top-up
check(Math.abs((Number(loanLedgerSum.c) - Number(loanLedgerSum.d)) - expectedOutstanding) < 0.01, `loan1's ledger balance matches expected outstanding principal (ledger ${Number(loanLedgerSum.c) - Number(loanLedgerSum.d)}, expected ${expectedOutstanding})`);

// ========== Scenario 4: Fixed assets -- cash-funded, invoice-funded, depreciation, disposal ==========
await page.goto(`${BASE}/accounting/fixed-assets`);
await page.click('button:has-text("New Fixed Asset")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Name", "Verify Delivery Van");
await fillByLabel("Cost", "500000");
await fillByLabel("Depreciation rate %", "15");
await page.click('button:has-text("Create Asset")');
await page.waitForURL(/\/accounting\/fixed-assets\/[^/]+$/, { timeout: 15000 });

const asset1 = await one(`select * from crm."FixedAsset" where name = 'Verify Delivery Van' order by "createdAt" desc limit 1`);
check(!!asset1, "cash-funded fixed asset created");
check(await balances(asset1.postedEntryId), "asset 1's acquisition entry balances");
const asset1CategoryLine = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [asset1.postedEntryId, asset1.assetAccountId]);
check(Number(asset1CategoryLine.debit) === 500000, `asset account debited ₹500000 (got ${asset1CategoryLine?.debit})`);
check(!asset1.paidFromAccountId ? false : true, "paidFromAccountId recorded for the cash-funded path");

// Invoice-funded asset -- need a POSTED purchase invoice. Find or skip gracefully.
const postedInvoice = await one(`select * from crm."PurchaseInvoice" where status in ('POSTED','PARTIALLY_PAID','PAID') order by subtotal desc limit 1`);
if (postedInvoice) {
  await page.goto(`${BASE}/accounting/fixed-assets`);
  await page.click('button:has-text("New Fixed Asset")');
  await page.waitForSelector("[data-slot=dialog-content]");
  await fillByLabel("Name", "Verify Invoice-Funded Asset");
  await fillByLabel("Cost", String(Math.min(1, Number(postedInvoice.subtotal))));
  await fillByLabel("Depreciation rate %", "10");
  await selectByLabel("Funded by", "INVOICE");
  await page.click('button:has-text("Create Asset")');
  await page.waitForURL(/\/accounting\/fixed-assets\/[^/]+$/, { timeout: 15000 }).catch(() => {});
  const asset2 = await one(`select * from crm."FixedAsset" where name = 'Verify Invoice-Funded Asset' order by "createdAt" desc limit 1`);
  if (asset2) {
    check(asset2.sourcePurchaseInvoiceId === postedInvoice.id, "invoice-funded asset linked to the source purchase invoice");
    const purchasesId = await accountId("PURCHASES");
    const asset2CreditLine = await one(`select credit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [asset2.postedEntryId, purchasesId]);
    check(!!asset2CreditLine, "invoice-funded asset credits PURCHASES (reclassification off the P&L), not AP_TRADE");
    const apTradeId = await accountId("AP_TRADE");
    const asset2ApLine = await one(`select count(*)::int n from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [asset2.postedEntryId, apTradeId]);
    check(asset2ApLine.n === 0, "invoice-funded asset does NOT credit AP_TRADE");

    // Same invoice can't back a second asset.
    await page.goto(`${BASE}/accounting/fixed-assets`);
    await page.click('button:has-text("New Fixed Asset")');
    await page.waitForSelector("[data-slot=dialog-content]");
    await fillByLabel("Name", "Verify Duplicate Invoice Asset");
    await fillByLabel("Cost", "1");
    await fillByLabel("Depreciation rate %", "10");
    await selectByLabel("Funded by", "INVOICE").catch(() => {});
    const invoiceSelectCount = await page.locator("[data-slot=dialog-content] select").count();
    if (invoiceSelectCount >= 3) {
      // The invoice picker only lists UNLINKED invoices, so the already-used one shouldn't even appear.
      const invoiceOptions = await page.locator("[data-slot=dialog-content] select").last().locator("option").allTextContents();
      check(!invoiceOptions.some((t) => t.includes(postedInvoice.invoiceNumber)), "the already-linked invoice no longer appears in the source-invoice picker (getCapitalizablePurchaseInvoices filters it out)");
    }
    await page.keyboard.press("Escape");
  } else {
    check(false, "invoice-funded asset was not created (see page for details)");
  }
} else {
  check(true, "no POSTED purchase invoice available in this scratch clone -- invoice-funded path not exercised (informational, not a failure)");
}

// Post depreciation for asset 1, twice (second must be refused).
await page.goto(`${BASE}/accounting/fixed-assets/${asset1.id}`);
await page.click('button:has-text("Post Depreciation")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Financial year", "2026");
await dlgClick("Post");
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

const dep1 = await one(`select * from crm."DepreciationEntry" where "fixedAssetId" = $1 and "financialYear" = 2026`, [asset1.id]);
check(!!dep1, "depreciation posted for FY2026");
// openingWdv = 500000, rate 15% -> charge = 75000
check(Number(dep1.amount) === 75000, `depreciation charge == ₹75000 (15% of ₹500000) (got ${dep1.amount})`);
check(Number(dep1.closingWdv) === 425000, `closing WDV == ₹425000 (got ${dep1.closingWdv})`);
check(await balances(dep1.postedEntryId), "depreciation entry balances");
const depExpenseLine = await one(`select la.code, jl.debit from crm."JournalLine" jl join crm."LedgerAccount" la on la.id = jl."accountId" where jl."entryId" = $1 and jl.debit > 0`, [dep1.postedEntryId]);
check(depExpenseLine.code === "5600", `depreciation debited account 5600 (got ${depExpenseLine.code})`);
const depAccumLine = await one(`select la.code, jl.credit from crm."JournalLine" jl join crm."LedgerAccount" la on la.id = jl."accountId" where jl."entryId" = $1 and jl.credit > 0`, [dep1.postedEntryId]);
check(depAccumLine.code === "1290", `and credited account 1290 Accumulated Depreciation (got ${depAccumLine.code})`);

// Try posting FY2026 again -- must be refused.
await page.goto(`${BASE}/accounting/fixed-assets/${asset1.id}`);
await page.click('button:has-text("Post Depreciation")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Financial year", "2026");
await dlgClick("Post");
await page.waitForTimeout(600);
check((await page.locator("[data-slot=dialog-content]").count()) > 0, "posting FY2026 depreciation twice for the same asset is refused -- dialog stays open");
await page.keyboard.press("Escape");
const dep2026Count = await one(`select count(*)::int n from crm."DepreciationEntry" where "fixedAssetId" = $1 and "financialYear" = 2026`, [asset1.id]);
check(dep2026Count.n === 1, "exactly one FY2026 depreciation entry exists (no duplicate)");

// Dispose asset 1 at a gain (proceeds > carrying amount 425000).
await page.goto(`${BASE}/accounting/fixed-assets/${asset1.id}`);
await page.click('button:has-text("Dispose")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Proceeds (0 if scrapped)", "450000");
await page.waitForTimeout(150);
await selectByLabel("Proceeds landed in", (await one(`select id from crm."LedgerAccount" where code = '1110'`)).id).catch(() => {});
await dlgClick("Dispose");
await page.waitForTimeout(600);
const asset1AfterDispose = await one(`select * from crm."FixedAsset" where id = $1`, [asset1.id]);
check(asset1AfterDispose.status === "DISPOSED", `asset 1 disposed (got ${asset1AfterDispose.status})`);
check(await balances(asset1AfterDispose.disposalEntryId), "disposal entry balances");
const disposalGainLossId = await accountId("ASSET_DISPOSAL_GAIN_LOSS");
const disposalGainLine = await one(`select credit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [asset1AfterDispose.disposalEntryId, disposalGainLossId]);
check(!!disposalGainLine && Number(disposalGainLine.credit) === 25000, `gain of ₹25000 (proceeds 450000 - carrying 425000) credited to ASSET_DISPOSAL_GAIN_LOSS (got ${disposalGainLine?.credit})`);

// Dispose a fresh asset at exactly carrying amount -- gain/loss line must be OMITTED entirely.
await page.goto(`${BASE}/accounting/fixed-assets`);
await page.click('button:has-text("New Fixed Asset")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Name", "Verify Exact Carrying Asset");
await fillByLabel("Cost", "20000");
await fillByLabel("Depreciation rate %", "0");
await page.click('button:has-text("Create Asset")');
await page.waitForURL(/\/accounting\/fixed-assets\/[^/]+$/, { timeout: 15000 });
const exactAsset = await one(`select * from crm."FixedAsset" where name = 'Verify Exact Carrying Asset' order by "createdAt" desc limit 1`);
// No depreciation posted -> carrying amount == cost == 20000. Dispose at proceeds == 20000 exactly.
await page.click('button:has-text("Dispose")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Proceeds (0 if scrapped)", "20000");
await page.waitForTimeout(150);
await selectByLabel("Proceeds landed in", (await one(`select id from crm."LedgerAccount" where code = '1110'`)).id).catch(() => {});
await dlgClick("Dispose");
await page.waitForTimeout(600);
const exactAssetAfter = await one(`select * from crm."FixedAsset" where id = $1`, [exactAsset.id]);
check(exactAssetAfter.status === "DISPOSED", `exact-carrying-amount disposal succeeded (got ${exactAssetAfter.status})`);
check(await balances(exactAssetAfter.disposalEntryId), "exact-carrying disposal entry balances");
const exactGainLossLines = await one(`select count(*)::int n from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [exactAssetAfter.disposalEntryId, disposalGainLossId]);
check(exactGainLossLines.n === 0, "disposal at EXACTLY carrying amount posts ZERO gain/loss lines (not a zero-value line) -- the real bug CRM's own history caught");
const exactAssetLineCount = await one(`select count(*)::int n from crm."JournalLine" where "entryId" = $1`, [exactAssetAfter.disposalEntryId]);
check(exactAssetLineCount.n === 2, `exact-carrying disposal has exactly 2 lines (proceeds debit, asset credit) -- no accumulated-depreciation line either since none was posted (got ${exactAssetLineCount.n})`);

// Dispose at a loss, zero accumulated depreciation, zero proceeds (scrapped).
await page.goto(`${BASE}/accounting/fixed-assets`);
await page.click('button:has-text("New Fixed Asset")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Name", "Verify Scrapped Asset");
await fillByLabel("Cost", "5000");
await fillByLabel("Depreciation rate %", "0");
await page.click('button:has-text("Create Asset")');
await page.waitForURL(/\/accounting\/fixed-assets\/[^/]+$/, { timeout: 15000 });
const scrapAsset = await one(`select * from crm."FixedAsset" where name = 'Verify Scrapped Asset' order by "createdAt" desc limit 1`);
await page.click('button:has-text("Dispose")');
await page.waitForSelector("[data-slot=dialog-content]");
await dlgClick("Dispose"); // proceeds defaults to "0"
await page.waitForTimeout(600);
const scrapAssetAfter = await one(`select * from crm."FixedAsset" where id = $1`, [scrapAsset.id]);
check(scrapAssetAfter.status === "DISPOSED", `scrapped asset (zero proceeds, zero accum. depreciation) disposed successfully (got ${scrapAssetAfter.status})`);
check(await balances(scrapAssetAfter.disposalEntryId), "scrapped-asset disposal entry balances");
const scrapLossLine = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [scrapAssetAfter.disposalEntryId, disposalGainLossId]);
check(Number(scrapLossLine.debit) === 5000, `full cost (₹5000) posted as a loss to ASSET_DISPOSAL_GAIN_LOSS (got ${scrapLossLine?.debit})`);

// Cancel a depreciation entry and confirm WDV rolls back; cancel an asset with depreciation posted (must be refused) and one disposed (must be permanently refused).
await page.goto(`${BASE}/accounting/fixed-assets`);
await page.click('button:has-text("New Fixed Asset")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Name", "Verify Rollback Asset");
await fillByLabel("Cost", "100000");
await fillByLabel("Depreciation rate %", "10");
await page.click('button:has-text("Create Asset")');
await page.waitForURL(/\/accounting\/fixed-assets\/[^/]+$/, { timeout: 15000 });
const rollbackAsset = await one(`select * from crm."FixedAsset" where name = 'Verify Rollback Asset' order by "createdAt" desc limit 1`);
await page.click('button:has-text("Post Depreciation")');
await page.waitForSelector("[data-slot=dialog-content]");
await fillByLabel("Financial year", "2026");
await dlgClick("Post");
await page.waitForSelector("[data-slot=dialog-content]", { state: "detached", timeout: 15000 });

await page.goto(`${BASE}/accounting/fixed-assets/${rollbackAsset.id}`);
const cancelAssetBtnDisabled = await page.locator('button:has-text("Cancel Asset")').isDisabled().catch(() => null);
check(cancelAssetBtnDisabled === true || cancelAssetBtnDisabled === null, `an asset with depreciation posted cannot be cancelled -- Cancel Asset disabled/absent (disabled=${cancelAssetBtnDisabled})`);

const rollbackDep = await one(`select * from crm."DepreciationEntry" where "fixedAssetId" = $1`, [rollbackAsset.id]);
await page.locator("tr", { has: page.locator(`text=${rollbackDep.financialYear}`) }).locator('button:has-text("Cancel")').click();
await page.waitForTimeout(300);
await page.locator('input[placeholder="Reason"]').first().fill("Verify script rollback test");
await page.locator('button:has-text("Confirm")').first().click();
await page.waitForTimeout(600);
const rollbackDepAfter = await one(`select "cancelledAt" from crm."DepreciationEntry" where id = $1`, [rollbackDep.id]);
check(rollbackDepAfter.cancelledAt !== null, "depreciation entry cancelled");
const rollbackAccumAfter = await one(`select coalesce(sum(amount),0) a from crm."DepreciationEntry" where "fixedAssetId" = $1 and "cancelledAt" is null`, [rollbackAsset.id]);
check(Number(rollbackAccumAfter.a) === 0, `WDV rolled back -- no non-cancelled depreciation remains (accumulated=${rollbackAccumAfter.a})`);

// Try cancelling a DISPOSED asset (asset1) -- must be permanently refused.
await page.goto(`${BASE}/accounting/fixed-assets/${asset1.id}`);
check((await page.locator('button:has-text("Cancel Asset")').count()) === 0, "a DISPOSED asset has no Cancel Asset button at all (permanently refused)");

// ========== Scenario 5: Stock valuation -- linked product (auto quantity), unlinked product (manual), post, roll-forward, cancel ==========
const linkedProductRow = await one(`select cp.id, cp.sku, cp.name, cp."productId" as erp_product_id from crm."Product" cp where cp."productId" is not null limit 1`);
let financialPeriod1 = await one(`select cfp.* from crm."FinancialPeriod" cfp where cfp.id not in (select "periodId" from crm."StockValuation") order by cfp."startDate" asc limit 1`);
check(!!financialPeriod1, "found a financial period with no stock valuation yet");

if (linkedProductRow && financialPeriod1) {
  // Direct-SQL expected on-hand qty for cross-check.
  const erpItem = await one(`select id from items where "product_id" = $1 and category = 'finished_good'`, [linkedProductRow.erp_product_id]);
  let expectedQty = null;
  if (erpItem) {
    const sumRow = await one(`select coalesce(sum(qty),0) q from stock_balances where item_id = $1`, [erpItem.id]);
    expectedQty = Number(sumRow.q);
  }

  await page.goto(`${BASE}/accounting/stock-valuation`);
  await page.click('button:has-text("New Valuation")');
  await page.waitForSelector("[data-slot=dialog-content]");
  const dlg = page.locator("[data-slot=dialog-content]");
  await dlg.locator("select").first().selectOption(financialPeriod1.id);
  await dlg.locator("select").nth(1).selectOption(linkedProductRow.id);
  // Leave qty blank (auto-fill from stock_balances). This scratch clone's
  // linked products have no PurchaseInvoiceItem history (checked directly),
  // so weighted-average cost isn't available -- supply a manual unit cost,
  // which is the realistic real-world case for this fixture, not a gap in
  // the feature itself (the weighted-average cross-check below runs only
  // when real purchase history exists, informational otherwise).
  await dlg.locator('input[placeholder*="Unit cost"]').first().fill("10");
  await page.click('button:has-text("Save as Draft")');
  await page.waitForURL(/\/accounting\/stock-valuation\/[^/]+$/, { timeout: 15000 }).catch(() => {});

  const valuation1 = await one(`select * from crm."StockValuation" where "periodId" = $1 order by "createdAt" desc limit 1`, [financialPeriod1.id]);
  if (valuation1) {
    const line1 = await one(`select * from crm."StockValuationLine" where "valuationId" = $1 and "productId" = $2`, [valuation1.id, linkedProductRow.id]);
    check(!!line1, "stock valuation line created for the linked product");
    if (expectedQty !== null) {
      check(Math.abs(Number(line1.quantityOnHand) - expectedQty) < 0.01, `auto-derived quantity matches direct SQL sum of stock_balances.qty (line=${line1.quantityOnHand}, expected=${expectedQty})`);
    } else {
      check(true, "no finished-good ERP item found for this linked product -- auto-quantity path not independently cross-checkable here (informational)");
    }

    // Weighted-average cost cross-check against posted PurchaseInvoiceItem history.
    const waRow = await one(
      `select case when coalesce(sum(pii.quantity),0) = 0 then null else sum(pii."lineTotal") / sum(pii.quantity) end as wa
       from crm."PurchaseInvoiceItem" pii join crm."PurchaseInvoice" pi on pi.id = pii."invoiceId"
       where pii."productId" = $1 and pi.status in ('POSTED','PARTIALLY_PAID','PAID') and pi."invoiceDate" <= $2`,
      [linkedProductRow.id, valuation1.valuationDate],
    );
    if (waRow.wa !== null) {
      check(Math.abs(Number(line1.unitCost) - Number(waRow.wa)) < 0.01, `weighted-average unit cost matches direct SQL computation (line=${line1.unitCost}, expected=${waRow.wa})`);
      check(line1.costSource === "WEIGHTED_AVERAGE", `costSource recorded as WEIGHTED_AVERAGE (got ${line1.costSource})`);
    } else {
      check(true, "linked product has no purchase history as of valuation date -- weighted-average cross-check not applicable here (informational)");
    }

    // Second valuation for the same period must be refused.
    await page.goto(`${BASE}/accounting/stock-valuation`);
    await page.click('button:has-text("New Valuation")');
    await page.waitForSelector("[data-slot=dialog-content]");
    const dlg2 = page.locator("[data-slot=dialog-content]");
    const periodOptions = await dlg2.locator("select").first().locator("option").allTextContents();
    check(!periodOptions.some((t) => t.includes(financialPeriod1.label)), "the just-used period no longer appears in getLinkableFinancialPeriods() (already has a valuation)");
    await page.keyboard.press("Escape");

    // Unlinked product -- requires manual quantity, refuses with neither qty nor cost.
    const unlinkedProductRow = await one(`select cp.id, cp.sku, cp.name from crm."Product" cp where cp."productId" is null and cp.id != $1 limit 1`, [linkedProductRow.id]);
    const financialPeriod2 = await one(`select cfp.* from crm."FinancialPeriod" cfp where cfp.id not in (select "periodId" from crm."StockValuation") order by cfp."startDate" asc limit 1`);
    if (unlinkedProductRow && financialPeriod2) {
      await page.goto(`${BASE}/accounting/stock-valuation`);
      await page.click('button:has-text("New Valuation")');
      await page.waitForSelector("[data-slot=dialog-content]");
      const dlg3 = page.locator("[data-slot=dialog-content]");
      await dlg3.locator("select").first().selectOption(financialPeriod2.id);
      await dlg3.locator("select").nth(1).selectOption(unlinkedProductRow.id);
      // Leave qty AND cost blank -- must be refused server-side.
      await page.click('button:has-text("Save as Draft")');
      await page.waitForTimeout(600);
      check((await page.locator("[data-slot=dialog-content]").count()) > 0, "an unlinked product with neither manual qty nor cost is refused -- dialog stays open");

      // Now supply a manual qty (and cost if no purchase history exists).
      const dlg3b = page.locator("[data-slot=dialog-content]");
      const qtyInputs = dlg3b.locator('input[placeholder*="Qty"]');
      await qtyInputs.first().fill("50");
      const costInputs = dlg3b.locator('input[placeholder*="Unit cost"]');
      await costInputs.first().fill("25");
      await page.click('button:has-text("Save as Draft")');
      await page.waitForURL(/\/accounting\/stock-valuation\/[^/]+$/, { timeout: 15000 }).catch(() => {});
      const valuation2 = await one(`select * from crm."StockValuation" where "periodId" = $1 order by "createdAt" desc limit 1`, [financialPeriod2.id]);
      if (valuation2) {
        const line2 = await one(`select * from crm."StockValuationLine" where "valuationId" = $1 and "productId" = $2`, [valuation2.id, unlinkedProductRow.id]);
        check(!!line2 && Number(line2.quantityOnHand) === 50 && line2.costSource === "MANUAL", `unlinked product accepted manual qty=50, costSource=MANUAL (got qty=${line2?.quantityOnHand}, source=${line2?.costSource})`);
      } else {
        check(false, "unlinked-product valuation with manual qty+cost was not created");
      }
    } else {
      check(true, "no unlinked product or no second free financial period available -- unlinked-product scenario skipped (informational)");
    }

    // Post valuation1, confirm Dr INVENTORY_FINISHED_GOODS / Cr COGS.
    await page.goto(`${BASE}/accounting/stock-valuation/${valuation1.id}`);
    await page.click('button:has-text("Post")'); // PostValuationButton -- not inside a dialog
    await page.waitForTimeout(700);
    const valuation1AfterPost = await one(`select * from crm."StockValuation" where id = $1`, [valuation1.id]);
    check(valuation1AfterPost.status === "POSTED", `valuation 1 posted (got ${valuation1AfterPost.status})`);
    check(await balances(valuation1AfterPost.postedEntryId), "valuation 1's posting entry balances");
    const invFgId = await accountId("INVENTORY_FINISHED_GOODS");
    const cogsId = await accountId("COGS");
    const invLine = await one(`select debit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [valuation1AfterPost.postedEntryId, invFgId]);
    check(Number(invLine.debit) === Number(valuation1AfterPost.totalValue), `INVENTORY_FINISHED_GOODS debited the total value ₹${invLine?.debit}`);
    const cogsLine = await one(`select credit from crm."JournalLine" where "entryId" = $1 and "accountId" = $2`, [valuation1AfterPost.postedEntryId, cogsId]);
    check(Number(cogsLine.credit) === Number(valuation1AfterPost.totalValue), `COGS credited the total value ₹${cogsLine?.credit}`);

    // Cancel it and confirm the reversal.
    await page.goto(`${BASE}/accounting/stock-valuation/${valuation1.id}`);
    await page.click('button:has-text("Cancel")');
    await page.waitForTimeout(300);
    await page.locator('input[placeholder="Reason"]').first().fill("Verify script test cancel valuation");
    await page.locator('button:has-text("Confirm")').first().click();
    await page.waitForTimeout(600);
    const valuation1AfterCancel = await one(`select status from crm."StockValuation" where id = $1`, [valuation1.id]);
    check(valuation1AfterCancel.status === "CANCELLED", `valuation 1 cancelled (got ${valuation1AfterCancel.status})`);
    const reversedEntry = await one(`select status from crm."JournalEntry" where id = $1`, [valuation1AfterPost.postedEntryId]);
    check(reversedEntry.status === "REVERSED", "valuation 1's original posting entry marked REVERSED");
  } else {
    check(false, "stock valuation (linked product) was not created -- see earlier steps");
  }
} else {
  check(false, "no linked crm.Product (with a non-null productId) or no free financial period available for the stock-valuation scenario");
}

// Draft-delete path: create a throwaway draft valuation and delete it outright.
const freePeriod3 = await one(`select cfp.* from crm."FinancialPeriod" cfp where cfp.id not in (select "periodId" from crm."StockValuation") order by cfp."startDate" asc limit 1`);
const anyProduct = await one(`select id from crm."Product" where "productId" is null limit 1`) ?? (await one(`select id from crm."Product" limit 1`));
if (freePeriod3 && anyProduct) {
  await page.goto(`${BASE}/accounting/stock-valuation`);
  await page.click('button:has-text("New Valuation")');
  await page.waitForSelector("[data-slot=dialog-content]");
  const dlg4 = page.locator("[data-slot=dialog-content]");
  await dlg4.locator("select").first().selectOption(freePeriod3.id);
  await dlg4.locator("select").nth(1).selectOption(anyProduct.id);
  await dlg4.locator('input[placeholder*="Qty"]').first().fill("1");
  await dlg4.locator('input[placeholder*="Unit cost"]').first().fill("1");
  await page.click('button:has-text("Save as Draft")');
  await page.waitForURL(/\/accounting\/stock-valuation\/[^/]+$/, { timeout: 15000 }).catch(() => {});
  const draftVal = await one(`select * from crm."StockValuation" where "periodId" = $1 order by "createdAt" desc limit 1`, [freePeriod3.id]);
  if (draftVal) {
    await page.goto(`${BASE}/accounting/stock-valuation/${draftVal.id}`);
    await page.click('button:has-text("Delete Draft")');
    await page.waitForTimeout(200);
    await page.click('button:has-text("Confirm")');
    await page.waitForTimeout(500);
    const draftAfterDelete = await one(`select count(*)::int n from crm."StockValuation" where id = $1`, [draftVal.id]);
    check(draftAfterDelete.n === 0, "DRAFT valuation deleted outright");
  } else {
    check(false, "throwaway draft valuation for the delete-draft test was not created");
  }
}

check(consoleErrors.length === 0, `no console errors across the whole run (${consoleErrors.slice(0, 5).join(" | ").slice(0, 500)})`);
check(badResponses.length === 0, `no 4xx/5xx sub-resources (${badResponses.slice(0, 5).join(", ")})`);

await browser.close();
await db.end();

console.log(fails.length ? `\n${fails.length} FAILURE(S):\n- ${fails.join("\n- ")}` : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
