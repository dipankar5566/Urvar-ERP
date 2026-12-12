// Ported from D:\urvar-crm\tests\helpers\db.ts, adapted to Drizzle.
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { crmUsers, crmLedgerAccounts, crmFinancialPeriods, crmTaxRates, crmCustomers, crmProducts, crmOrders, crmOrderItems, crmSuppliers, crmPurchaseInvoices, crmPurchaseInvoiceItems } from "@/db/crm-schema";
import { items, products, stockBalances, vendors, warehouses } from "@/db/schema";
import { money, type MoneyInput } from "@/lib/accounting/money";

/**
 * Run a test body inside a transaction that is ALWAYS rolled back.
 *
 * Tests run against a scratch clone (tests/setup.ts loads .env.test and
 * refuses the live urvar_erp_dev). The rollback still matters: the clone
 * may be reused across test files and across local runs.
 *
 * Integration tests run against the real schema and the already-live chart
 * of accounts, but every write is discarded: the body runs inside an
 * interactive transaction that is unwound by throwing a sentinel. The throw
 * is unconditional — there is no path on which this transaction commits.
 *
 * Document numbers allocated inside the body are released by the rollback,
 * so tests do not burn invoice serials either.
 */
class Rollback extends Error {
  constructor() {
    super("intentional test rollback");
    this.name = "Rollback";
  }
}

export async function withRollback<T>(body: (tx: Tx) => Promise<T>): Promise<T> {
  let captured!: T;
  try {
    await db.transaction(async (tx) => {
      captured = await body(tx);
      // Unconditional: the only way out of this transaction is a rollback.
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return captured;
}

/** The oldest active crm."User", used as the posting actor in tests. */
export async function testUserId(tx: Tx): Promise<string> {
  const user = (await tx.select({ id: crmUsers.id }).from(crmUsers).limit(1))[0];
  if (!user) throw new Error("No crm.User exists to post as.");
  return user.id;
}

/** A crm.User id distinct from `excludeId` — for approve/approval-chain tests that need two different actors. */
export async function otherUserId(tx: Tx, excludeId: string): Promise<string> {
  const rows = await tx.select({ id: crmUsers.id }).from(crmUsers).limit(2);
  const other = rows.find((u) => u.id !== excludeId);
  if (!other) throw new Error("Need at least two crm.User rows for this test.");
  return other.id;
}

/** Resolve a seeded ledger account id by its chart-of-accounts code. */
export async function accountId(tx: Tx, code: string): Promise<string> {
  const account = (await tx.select({ id: crmLedgerAccounts.id }).from(crmLedgerAccounts).where(eq(crmLedgerAccounts.code, code)))[0];
  if (!account) throw new Error(`Ledger account ${code} is not seeded.`);
  return account.id;
}

/**
 * A date guaranteed to sit inside an OPEN period, for posting tests.
 *
 * `period.startDate` comes back as Postgres's own text rendering of a
 * `timestamp without time zone` column — "2026-03-31 18:30:00", with a
 * space, no "T", no "Z". `new Date(...)` on that exact shape is parsed by
 * V8 as LOCAL time (non-ISO, implementation-defined), not UTC — on this
 * machine (IST) that silently shifted the computed date backwards by 5.5
 * hours, landing it *before* the period's own start and failing every
 * posting test with "no financial period covers" this literal date. Fixed
 * by parsing the string as UTC explicitly (append "Z") so the round-trip
 * through `.toISOString()` reproduces the exact same literal digits
 * Postgres's own string comparison in findCoveringPeriod() uses, then
 * nudging a full day forward to sit in the period's interior, clear of any
 * boundary.
 */
export async function openPeriodDate(tx: Tx): Promise<Date> {
  const period = (await tx.select({ startDate: crmFinancialPeriods.startDate }).from(crmFinancialPeriods).where(eq(crmFinancialPeriods.status, "OPEN")).orderBy(crmFinancialPeriods.startDate).limit(1))[0];
  if (!period) throw new Error("No OPEN financial period.");
  const start = new Date(`${period.startDate.replace(" ", "T")}Z`);
  return new Date(start.getTime() + 24 * 3_600_000);
}

/** A verified TaxRate row so priceLine/resolveTaxRate has something to find. */
export async function ensureVerifiedTaxRate(tx: Tx, hsnCode: string, ratePercent: string | number = 5): Promise<void> {
  const existing = (await tx.select({ id: crmTaxRates.id }).from(crmTaxRates).where(eq(crmTaxRates.hsnCode, hsnCode)))[0];
  if (existing) return;
  const now = new Date().toISOString();
  await tx.insert(crmTaxRates).values({
    id: randomUUID(),
    hsnCode,
    description: null,
    treatment: "TAXABLE",
    ratePercent: String(ratePercent),
    cessPercent: "0",
    effectiveFrom: new Date(2000, 0, 1).toISOString(),
    effectiveTo: null,
    isVerified: true,
    verifiedNote: "Test fixture.",
    createdAt: now,
    updatedAt: now,
  });
}

/** A throwaway crm.Customer row — Phase 4b tests (invoicing/receipts/credit-notes/receivables). */
export async function testCustomer(tx: Tx, overrides: { state?: string; district?: string } = {}): Promise<{ id: string; state: string; district: string }> {
  const id = randomUUID();
  const state = overrides.state ?? "West Bengal";
  const district = overrides.district ?? "Kolkata";
  const now = new Date().toISOString();
  await tx.insert(crmCustomers).values({
    id,
    customerNumber: `TEST-CUST-${randomUUID()}`,
    name: "Test Customer",
    customerType: "B2B_RETAILER",
    phone: "9999999999",
    state,
    district,
    outstandingAmount: "0.00",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return { id, state, district };
}

/** A throwaway crm.Product row. HSN defaults to null — tests opt in to a value for pricing. */
export async function testProduct(tx: Tx, overrides: { hsnCode?: string | null; productId?: number | null } = {}): Promise<{ id: string }> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await tx.insert(crmProducts).values({
    id,
    sku: `TEST-SKU-${randomUUID()}`,
    name: "Test Product",
    category: "VERMICOMPOST",
    hsnCode: overrides.hsnCode ?? null,
    unit: "kg",
    mrp: "100.00",
    gstPercent: "5.00",
    isActive: true,
    productId: overrides.productId ?? null,
    createdAt: now,
    updatedAt: now,
  });
  return { id };
}

/**
 * A throwaway ERP `products` row + a `finished_good` `items` row linked to
 * it + a `stock_balances` row carrying `qty` — the fixture Phase 4e's
 * stock-valuation auto-quantity tests need (see
 * src/lib/accounting/stock-valuation.ts's onHandQuantities()). Reuses any
 * existing warehouse rather than creating one, since every scratch clone
 * already has real warehouses from the live data.
 */
export async function testLinkedErpStock(tx: Tx, qty: number): Promise<{ erpProductId: number; itemId: number }> {
  const suffix = randomUUID().slice(0, 8);
  const [product] = await tx.insert(products).values({ name: `Test ERP Product ${suffix}`, code: `TST${suffix}` }).returning({ id: products.id });
  const [item] = await tx.insert(items).values({ name: `Test Finished Good ${suffix}`, category: "finished_good", uom: "kg", productId: product.id }).returning({ id: items.id });
  const warehouseRow = (await tx.select({ id: warehouses.id }).from(warehouses).limit(1))[0];
  const warehouseId = warehouseRow ? warehouseRow.id : (await tx.insert(warehouses).values({ name: `Test Warehouse ${suffix}` }).returning({ id: warehouses.id }))[0].id;
  await tx.insert(stockBalances).values({ itemId: item.id, warehouseId, qty, uom: "kg" });
  return { erpProductId: product.id, itemId: item.id };
}

/**
 * A throwaway crm.Order with a single crm.OrderItem line — the fixture
 * `createInvoiceFromOrder` tests start from. Order state/district are copied
 * from the customer, same as the real order-creation flow.
 */
export async function testOrderWithLine(
  tx: Tx,
  args: { userId: string; customerId: string; productId: string; quantity?: MoneyInput; unitPrice?: MoneyInput; description?: string }
): Promise<{ id: string; items: { id: string }[] }> {
  const customerRows = await tx.select({ state: crmCustomers.state, district: crmCustomers.district }).from(crmCustomers).where(eq(crmCustomers.id, args.customerId));
  const customer = customerRows[0];
  if (!customer) throw new Error("testOrderWithLine: customer not found.");

  const quantity = money(args.quantity ?? 10);
  const unitPrice = money(args.unitPrice ?? 100);
  const lineTotal = quantity.times(unitPrice);
  const orderId = randomUUID();
  const itemId = randomUUID();
  const now = new Date().toISOString();

  await tx.insert(crmOrders).values({
    id: orderId,
    orderNumber: `TEST-ORD-${randomUUID()}`,
    customerId: args.customerId,
    totalAmount: lineTotal.toFixed(2),
    status: "CONFIRMED",
    paymentStatus: "PENDING",
    state: customer.state,
    district: customer.district,
    orderedAt: now,
    createdById: args.userId,
    createdAt: now,
    updatedAt: now,
  });

  await tx.insert(crmOrderItems).values({
    id: itemId,
    orderId,
    productId: args.productId,
    description: args.description ?? "Test line",
    quantity: quantity.toFixed(2),
    unitPrice: unitPrice.toFixed(2),
    lineTotal: lineTotal.toFixed(2),
    quantityInvoiced: "0.00",
    lineNumber: 1,
  });

  return { id: orderId, items: [{ id: itemId }] };
}

/**
 * A throwaway crm.Supplier for Phase 4c tests (purchase-posting/payables/
 * supplier-payments). `state` defaults to "West Bengal" (the company's own
 * state, for intra-state tests) when omitted; pass `state: null` explicitly
 * to leave the supplier WITHOUT a linked ERP vendor at all — purchase-
 * invoicing.ts's postPurchaseInvoice() reads a vendor's state, not
 * crm.Supplier.state directly (the Phase 4c merge), so no vendor link is
 * exactly what reproduces "no state on file."
 */
export async function testSupplier(tx: Tx, opts: { userId: string; state?: string | null; gstNumber?: string | null } = { userId: "" }): Promise<{ id: string; gstNumber: string | null; vendorId: number | null }> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const gstNumber = opts.gstNumber ?? null;
  const name = `Test Supplier ${id}`;

  let vendorId: number | null = null;
  const state = opts.state === undefined ? "West Bengal" : opts.state;
  if (state !== null) {
    const vendorRows = await tx.insert(vendors).values({ name, gstin: gstNumber, active: true, state }).returning({ id: vendors.id });
    vendorId = vendorRows[0].id;
  }

  await tx.insert(crmSuppliers).values({
    id,
    supplierCode: `TEST-SUP-${id}`,
    name,
    contactPerson: null,
    phone: null,
    email: null,
    gstNumber,
    address: null,
    state,
    district: null,
    isActive: true,
    notes: null,
    createdById: opts.userId,
    createdAt: now,
    updatedAt: now,
    vendorId,
  });

  return { id, gstNumber, vendorId };
}

/**
 * A purchase invoice, DRAFT by default and ready to post. Pass `items`
 * (each with `quantity`/`unitPrice`, optionally `hsnCode`) to exercise
 * postPurchaseInvoice's line-priced path; omit for the default single
 * generic line with no hsnCode (the header-blended fallback path).
 */
export async function testPurchaseInvoice(
  tx: Tx,
  opts: {
    userId: string;
    supplierId: string;
    invoiceDate?: Date;
    subtotal?: MoneyInput;
    taxAmount?: MoneyInput;
    totalAmount?: MoneyInput;
    invoiceNumber?: string;
    status?: "DRAFT" | "POSTED" | "PARTIALLY_PAID" | "PAID" | "CANCELLED";
    items?: { productId?: string; quantity: MoneyInput; unitPrice: MoneyInput; hsnCode?: string }[];
  }
): Promise<{ id: string }> {
  const id = randomUUID();
  const now = new Date().toISOString();

  const lineItems = (opts.items ?? [{ quantity: 10, unitPrice: 100 }]).map((item) => ({
    id: randomUUID(),
    invoiceId: id,
    productId: item.productId ?? null,
    description: "Test purchase line",
    quantity: money(item.quantity).toFixed(2),
    unitPrice: money(item.unitPrice).toFixed(2),
    lineTotal: money(item.quantity).times(money(item.unitPrice)).toFixed(2),
    hsnCode: item.hsnCode ?? null,
    taxRatePercent: null,
    taxableValue: null,
    cgstAmount: null,
    sgstAmount: null,
    igstAmount: null,
    cessAmount: null,
  }));

  const subtotal = opts.subtotal ?? money(lineItems.reduce((acc, l) => acc + Number(l.lineTotal), 0));
  const taxAmount = opts.taxAmount ?? 50;
  const totalAmount = opts.totalAmount ?? money(subtotal).plus(money(taxAmount));

  await tx.insert(crmPurchaseInvoices).values({
    id,
    invoiceNumber: opts.invoiceNumber ?? `TEST-PINV-${id}`,
    supplierId: opts.supplierId,
    companyId: null,
    invoiceDate: (opts.invoiceDate ?? new Date()).toISOString(),
    subtotal: money(subtotal).toFixed(2),
    taxAmount: money(taxAmount).toFixed(2),
    totalAmount: money(totalAmount).toFixed(2),
    isInterState: null,
    cgstAmount: "0.00",
    sgstAmount: "0.00",
    igstAmount: "0.00",
    cessAmount: "0.00",
    supplierGstin: null,
    placeOfSupply: null,
    isReverseCharge: false,
    itcEligibility: "INPUTS",
    status: opts.status ?? "DRAFT",
    isOpeningItem: false,
    postedEntryId: null,
    postedAt: null,
    cancelledAt: null,
    notes: null,
    createdById: opts.userId,
    createdAt: now,
    updatedAt: now,
    purchaseOrderId: null,
    lotId: null,
  });

  await tx.insert(crmPurchaseInvoiceItems).values(lineItems);

  return { id };
}
