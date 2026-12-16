// Phase 4f part 4 — flattens any report's already-fetched data (the same
// object `getReportData()` returns) into `ReportSheet[]`, the shape
// gstr-reports.ts's GSTR-1/2/3B/tax-rate reports already use. One adapter
// per `data.kind`, never a second query — this is purely a projection over
// numbers the page has already computed, same "never re-derive" rule as
// everywhere else in this codebase. Both the XLSX export and the single
// shared PDF template (ported from CRM's own `report-pdf.tsx`, which does
// the identical "one tabular template for every report" thing) consume
// this.
import { localDateISO, parseStoredDate } from "@/lib/dates";
import { toAmountString, type MoneyInput } from "@/lib/accounting/money";
import { AGEING_BUCKET_KEYS, AGEING_BUCKET_LABELS } from "@/lib/accounting/financial-reports";
import type { getReportData, AnyReportId } from "./queries";
import type { ReportSheet, ExportRow } from "@/lib/accounting/gstr-reports";

type ReportData = NonNullable<Awaited<ReturnType<typeof getReportData>>>;

const n = (m: MoneyInput): number => Number(toAmountString(m));
const dmy = (stored: string) => localDateISO(parseStoredDate(stored));
const single = (name: string, rows: ExportRow[]): ReportSheet[] => [{ name, rows }];

/** `reportId` disambiguates kinds two different reports share (e.g. "ageing" for both ar-ageing/ap-ageing). */
export function toExportSheets(reportId: AnyReportId, data: ReportData): ReportSheet[] {
  switch (data.kind) {
    case "trial-balance":
      return single("Trial Balance", data.rows.map((r) => ({ Code: r.code, Account: r.name, Type: r.type, Debit: n(r.debit), Credit: n(r.credit) })));

    case "balance-sheet": {
      const rows: ExportRow[] = [];
      for (const [label, sections] of [["Assets", data.result.assets], ["Liabilities", data.result.liabilities], ["Equity", data.result.equity]] as const) {
        for (const section of sections) {
          for (const line of section.lines) rows.push({ Section: label, Group: section.groupName, Code: line.code, Account: line.name, Amount: n(line.amount) });
          rows.push({ Section: label, Group: section.groupName, Code: "", Account: `Total ${section.groupName}`, Amount: n(section.total) });
        }
      }
      rows.push({ Section: "Equity", Group: "", Code: "", Account: "Current Earnings", Amount: n(data.result.currentEarnings) });
      rows.push({ Section: "", Group: "", Code: "", Account: "Total Assets", Amount: n(data.result.totalAssets) });
      rows.push({ Section: "", Group: "", Code: "", Account: "Total Liabilities + Equity", Amount: n(data.result.totalLiabilities.plus(data.result.totalEquity)) });
      return single("Balance Sheet", rows);
    }

    case "profit-and-loss": {
      const r = data.result;
      const rows: ExportRow[] = [
        ...r.income.map((l) => ({ Section: "Income", Code: l.code, Account: l.name, Amount: n(l.amount) })),
        { Section: "Income", Code: "", Account: "Total Income", Amount: n(r.totalIncome) },
        ...r.expenses.map((l) => ({ Section: "Expenses", Code: l.code, Account: l.name, Amount: n(l.amount) })),
        { Section: "Expenses", Code: "", Account: "Total Expenses", Amount: n(r.totalExpenses) },
        { Section: "", Code: "", Account: "Net Profit", Amount: n(r.netProfit) },
      ];
      return single("Profit and Loss", rows);
    }

    case "general-ledger": {
      if (!data.result) return single("Account Statement", []);
      const rows: ExportRow[] = data.result.lines.map((l) => ({ Date: dmy(l.entryDate), Entry: l.entryNumber, Narration: l.narration, Debit: n(l.debit), Credit: n(l.credit), Balance: n(l.runningBalance) }));
      rows.unshift({ Date: "", Entry: "", Narration: "Opening balance", Debit: "", Credit: "", Balance: n(data.result.openingBalance) });
      return single(`${data.result.account.code} ${data.result.account.name}`, rows);
    }

    case "day-book":
      return single("Day Book", data.result.entries.map((e) => ({ Date: dmy(e.entryDate), Entry: e.entryNumber, Narration: e.narration, "Money In": n(e.moneyIn), "Money Out": n(e.moneyOut) })));

    case "cash-flow":
      return single("Cash Flow", data.result.buckets.map((b) => ({ Source: b.sourceType, Inflow: n(b.inflow), Outflow: n(b.outflow), Net: n(b.net) })));

    case "journal-entry":
      return single("Journal Entry Report", data.rows.map((l) => ({ Date: dmy(l.entryDate), Ref: l.entryNumber, Narration: l.narration, Account: `${l.accountCode} ${l.accountName}`, Debit: n(l.debit), Credit: n(l.credit) })));

    case "ageing": {
      const title = reportId === "ap-ageing" ? "AP Ageing" : "AR Ageing";
      const rows: ExportRow[] = data.rows.map((row) => {
        const out: ExportRow = { Party: row.partyName };
        for (const key of AGEING_BUCKET_KEYS) out[AGEING_BUCKET_LABELS[key]] = n(row.buckets[key]);
        out.Total = n(row.total);
        return out;
      });
      return single(title, rows);
    }

    case "sales-aging":
      return single("Sales Aging", data.rows.map((r) => ({ Invoice: r.invoiceNumber, Date: dmy(r.invoiceDate), Party: r.customerName, "Due Date": r.dueDate ? dmy(r.dueDate) : "", "Days Overdue": r.daysOverdue, Bucket: AGEING_BUCKET_LABELS[r.bucket], Outstanding: n(r.outstanding) })));

    case "all-parties":
      return single("All Parties", data.rows.map((r) => ({ Party: r.partyName, Type: r.partyType === "CUSTOMER" ? "Customer" : "Supplier", Invoiced: n(r.totalInvoiced), Settled: n(r.totalSettled), Outstanding: n(r.outstanding) })));

    case "party-statement": {
      if (!data.result) return single("Party Statement", []);
      const rows: ExportRow[] = data.result.lines.map((l) => ({ Date: dmy(l.entryDate), Entry: l.entryNumber, Narration: l.narration, Debit: n(l.debit), Credit: n(l.credit), Balance: n(l.runningBalance) }));
      rows.unshift({ Date: "", Entry: "", Narration: "Opening balance", Debit: "", Credit: "", Balance: n(data.result.openingBalance) });
      return single(`Statement - ${data.result.partyName}`, rows);
    }

    case "party-profit-loss":
      return single("Party wise Profit and Loss", data.rows.map((r) => ({ Party: r.customerName, Revenue: n(r.revenue), "Estimated Cost": n(r.estimatedCost), "Estimated Margin": n(r.estimatedMargin) })));

    case "party-item-report":
      return data.rows ? single("Party Report By Item", data.rows.map((r) => ({ Item: r.productName, Quantity: n(r.quantity), Value: n(r.value) }))) : single("Party Report By Item", []);

    case "bill-wise-profit":
      return single("Bill Wise Profit", data.rows.map((r) => ({ Date: dmy(r.invoiceDate), Invoice: r.invoiceNumber, Party: r.customerName, Revenue: n(r.revenue), "Estimated Cost": r.estimatedCost === null ? "Unknown" : n(r.estimatedCost), "Estimated Margin": r.estimatedMargin === null ? "Unknown" : n(r.estimatedMargin) })));

    case "item-profit-loss":
      return single("Item Wise Profit and Loss", data.rows.map((r) => ({ Item: r.productName, Revenue: n(r.revenue), "Estimated Cost": n(r.estimatedCost), "Estimated Margin": n(r.estimatedMargin) })));

    case "item-category-profit-loss":
      return single("Item Category Wise Profit and Loss", data.rows.map((r) => ({ Category: r.category, Revenue: n(r.revenue), "Estimated Cost": n(r.estimatedCost), "Estimated Margin": n(r.estimatedMargin) })));

    case "discount": {
      const title = reportId === "discount-report" ? "Discount Report" : "Item Wise Discount";
      return single(title, data.rows.map((r) => ({ [reportId === "discount-report" ? "Party" : "Item"]: r.label, Discount: n(r.discountAmount) })));
    }

    case "category-count":
      return single(reportId === "other-income-category-report" ? "Other Income Category Report" : "Expense Category Report", data.rows.map((r) => ({ Code: r.code, Category: r.name, Total: n(r.total), Count: r.count })));

    case "item-value":
      return single(reportId === "other-income-item-report" ? "Other Income Item Report" : "Expense Item Report", data.rows.map((r) => ({ Description: r.description, Quantity: n(r.quantity), "Total Value": n(r.totalValue) })));

    case "tds-tcs":
      return single("TDS/TCS Report", data.rows.map((r) => ({ Code: r.code, Account: r.name, Type: r.type, Balance: n(r.balance) })));

    case "loan-statement": {
      if (!data.result) return single("Loan Statement", []);
      const rows: ExportRow[] = data.result.rows.map((r) => ({ Date: localDateISO(r.date), Type: r.type, Amount: n(r.amount), "Ending Balance": n(r.endingBalance) }));
      rows.unshift({ Date: "", Type: "Opening Balance", Amount: n(data.result.openingBalance), "Ending Balance": n(data.result.openingBalance) });
      rows.push(
        { Date: "", Type: "Balance Due", Amount: n(data.result.balanceDue), "Ending Balance": n(data.result.balanceDue) },
        { Date: "", Type: "Total Principal Paid", Amount: n(data.result.totalPrincipalPaid), "Ending Balance": "" },
        { Date: "", Type: "Total Interest Paid", Amount: n(data.result.totalInterestPaid), "Ending Balance": "" },
      );
      return single(`Loan Statement - ${data.result.lenderName}`, rows);
    }

    case "loan-account-summary":
      return single("Loan Account Summary", data.rows.map((r) => ({ Lender: r.lenderName, Status: r.status, "Opening Principal": n(r.openingPrincipal), "Principal Paid": n(r.principalPaid), "Interest Paid": n(r.interestPaid), Balance: n(r.balance) })));

    case "gst-summary": {
      const s = data.result;
      return single("GST Summary", [
        { "": "Output tax (on sales)", CGST: n(s.outputCgst), SGST: n(s.outputSgst), IGST: n(s.outputIgst), Cess: n(s.outputCess), Total: n(s.totalOutput) },
        { "": "Input tax credit (on purchases)", CGST: n(s.inputCgst), SGST: n(s.inputSgst), IGST: n(s.inputIgst), Cess: n(s.inputCess), Total: n(s.totalInput) },
        { "": s.netPayable.isNegative() ? "Net credit carried forward" : "Net GST payable", CGST: "", SGST: "", IGST: "", Cess: "", Total: n(s.netPayable.abs()) },
      ]);
    }

    case "gst-outward-register":
      return single("Outward Supply Register", data.rows.map((r) => ({ Date: dmy(r.invoiceDate), Invoice: r.invoiceNumber, Customer: r.customerName, GSTIN: r.customerGstin ?? "B2C", "Place of Supply": r.placeOfSupply, HSN: r.hsnCode, Taxable: n(r.taxableValue), "Rate %": n(r.taxRatePercent), CGST: n(r.cgst), SGST: n(r.sgst), IGST: n(r.igst), Cess: n(r.cess), Total: n(r.total) })));

    case "hsn-summary":
      return single("Sale Summary By HSN", data.rows.map((r) => ({ HSN: r.hsnCode, Taxable: n(r.taxableValue), CGST: n(r.cgst), SGST: n(r.sgst), IGST: n(r.igst), Cess: n(r.cess), Total: n(r.total), Count: r.count })));

    case "sheets":
      return data.sheets;

    case "sale-report":
      return single("Sale Report", data.result.rows.map((r) => ({ Date: dmy(r.date), "Invoice No": r.invoiceNumber, "Party Name": r.partyName, GSTIN: r.gstin ?? "", "Party Phone": r.partyPhone, "Total Amount": n(r.totalAmount), "Payment Type": r.paymentType, "Received Amount": n(r.receivedAmount), "Balance Due": n(r.balanceDue), Description: r.description ?? "" })));

    case "purchase-report":
      return single("Purchase Report", data.result.rows.map((r) => ({ Date: dmy(r.date), "Invoice No": r.invoiceNumber, "Party Name": r.partyName, GSTIN: r.gstin ?? "", "Party Phone": r.partyPhone ?? "", "Total Amount": n(r.totalAmount), "Payment Type": r.paymentType, "Paid Amount": n(r.paidAmount), "Balance Due": n(r.balanceDue), Description: r.description ?? "" })));

    case "all-transactions":
      return single("All Transactions", data.rows.map((r) => ({ Date: dmy(r.date), "Reference No": r.referenceNo ?? "", "Party Name": r.partyName ?? "", "Category Name": r.categoryName ?? "", Type: r.transactionType, Total: n(r.total), "Payment Type": r.paymentType ?? "", Paid: r.paid ? n(r.paid) : "", Received: r.received ? n(r.received) : "", Description: r.description ?? "" })));

    case "itemwise-transaction":
      return single("Itemwise Transaction", data.rows.map((r) => ({ Date: dmy(r.date), "Invoice/Txn No": r.txnNumber, Party: r.partyName ?? "", Item: r.itemName, "HSN/SAC": r.hsnCode ?? "", Category: r.category ?? "", Quantity: n(r.quantity), "Unit Price": n(r.unitPrice), "Transaction Type": r.transactionType, Amount: n(r.amount) })));

    case "sale-purchase-by-party":
      return single("Sale Purchase By Party", data.rows.map((r) => ({ Party: r.partyName, Type: r.partyType === "CUSTOMER" ? "Customer" : "Supplier", "Sale Total": n(r.saleTotal), "Purchase Total": n(r.purchaseTotal) })));

    case "account-group":
      return single("Bank Report", (data.result?.accounts ?? []).map((a) => ({ "Bank Account": `${a.code} ${a.name}`, Balance: n(a.balance) })));

    case "cash-bank-assets": {
      const { cash, bank, fixedAssets, loans } = data.result;
      const rows: ExportRow[] = [];
      if (cash) rows.push({ Group: "Cash In Hand", Account: `${cash.code} ${cash.name}`, Balance: n(cash.balance) });
      for (const [label, group] of [["Bank Accounts", bank], ["Fixed Assets", fixedAssets], ["Loan Accounts", loans]] as const) {
        for (const a of group?.accounts ?? []) rows.push({ Group: label, Account: `${a.code} ${a.name}`, Balance: n(a.balance) });
        if (group) rows.push({ Group: label, Account: `Total ${label}`, Balance: n(group.total) });
      }
      return single("Cash, Bank and Assets", rows);
    }

    case "custom-report":
      return data.result ? single("Custom Report", data.result.rows) : single("Custom Report", []);
  }
}
