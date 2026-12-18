<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Urvar ERP

Custom manufacturing ERP for Urvar Natural Pvt. Ltd. (organic fertilizer / vermicompost).
Original scope was Production, Quality Control, Inventory, Procurement, with CRM, Sales,
Finance, and HR permanently out. **That scope decision was reversed and the merge is now
complete (2026-12-17).** Urvar ERP, the former separate CRM app and the former separate HR/
attendance app are one codebase and one database. Full context, the decisions made, and every
phase's detail (including the rehearsal history worth knowing before touching the schema
further) are in `C:\Users\ADMIN\.claude\plans\we-want-to-merge-sparkling-flute.md`.

### What the unification merge actually landed (read this before touching auth, numbering, or the former-CRM tables)

- **Every former-CRM table now lives in this database's own `public` schema**, snake_case,
  prefixed `crm_` (`crm_leads`, `crm_orders`, `crm_sales_invoices`, …) — the Phase 6 rename
  migration (`src/db/migrations/0011_phase6_crm_schema_rename.sql`) moved them out of a
  transitional `crm` Postgres schema and converted every Prisma enum column to plain `text`.
  `src/db/crm-schema.ts` is the Drizzle schema for all of them — despite the filename, it is
  **not** a separate Postgres schema anymore, just a separate source file for historical/
  organizational reasons (every exported identifier, e.g. `crmLeads`, kept its pre-rename name
  on purpose so none of its 50+ consumers needed to change). Inserts into these tables still
  need `crypto.randomUUID()` ids and an explicit `updatedAt` — Prisma used to generate both in
  the app, not the database, and that habit is now baked into the column defaults (none).
- **The numbering engine is `DocumentSeries`** (`crm_document_series`, via
  `src/lib/accounting/numbering.ts`'s row-locked `UPDATE … RETURNING`, gapless per financial
  year) — `nextDocNumber()`'s old `COUNT(*)+1` is gone. Every prefix (`LOT`, `PO`, `CAPA`,
  `TRF`, `PUR`, `LD`, `CUST`, `QT`, `ORD`, `INV`, …) allocates through it now; ERP's own
  prefixes reuse `DocumentSeries.financialYear` as a generic YYMM period bucket rather than a
  real FY, since they never had one — same table, same uniqueness constraint, different
  semantics for that one column.
- **A scheduler (`node-cron`, via `instrumentation.ts`) is allowed, but only for jobs that send
  something** — email/WhatsApp reminders (`src/lib/reminder-cron.ts`), the AI backlog dialer
  (`src/lib/ai-backlog-cron.ts`, behind `AI_OUTBOUND_BACKLOG_ENABLED`). The
  "derived on read, never a cron job" rule below still governs anything shown on screen
  (due/overdue/stale) — a scheduler never becomes the source of a status a page displays.
- **API routes stay reserved for outside callers and file downloads** — Plivo webhooks
  (signature-checked, `src/app/api/voice/plivo/*`), the public quotation-accept token link
  (`src/app/api/quotations/accept/[token]`), and downloads (recordings, documents, PDFs,
  XLSX/CSV exports). Everything else — including the former CRM's import "parse" routes — is a
  Server Action; this is the one addition to "mutations are Server Actions, not API routes"
  below.
- **The AI Voice Agent** (`voice-agent/server.ts`) is a standalone WebSocket process, PM2 app
  `urvar-voice-agent`, port 3010 — not part of the Next.js app, can't run inside it. It holds
  the endpoint `voice.urvarindia.com` (tunnel `CloudflaredCRM`) and the Plivo `<Stream>`/
  browser live-assist panel connect to. `VOICE_AGENT_PORT`/`VOICE_AGENT_PUBLIC_URL` in `.env`
  are the source of truth for its port and public URL — `ecosystem.config.js` does not
  override the port, so don't add one back.
- **HR** (`src/modules/hr/`, `/hr`, admin-only) — `employees`, `attendance`, `leaves`,
  `holidays`, `salary_payments`, `hr_settings`, all in this database's own `public` schema,
  normal (non-`crm_`-prefixed) snake_case; HR never lived in the CRM tables. `employees.id`
  (`EMP00N`) comes from this database's own `employee_id_seq` column default. Aadhaar/PAN/bank
  fields are AES-256-GCM-encrypted at rest via `src/lib/crypto.ts`. Since the HR redesign
  (Release 1, migration 0013) salary money lives in `salary_payment_instalments`: a
  `salary_payments` row is the month's frozen snapshot (computed server-side by
  `computeSalaryForMonth`, never from client figures), and its `amount_paid`/`balance`/
  `payment_type` are cached totals of the non-voided instalments, refreshed by
  `refreshPaymentTotals()` in the same `atomic()` as every instalment write. Partial balances are
  paid off with `payBalance`; mistakes are voided (`voidInstalment`), never deleted. The UI is
  split into sub-pages (`/hr`, `/hr/employees[/id]`, `/hr/attendance`, `/hr/leaves`,
  `/hr/payments`, `/hr/reports`, `/hr/settings`); list screens never decrypt PII.
  **Salary advances** (Release 2, migration 0014, table `salary_advances`): an advance is "open"
  while it is not voided and `recovered_payment_id` is null. `recordSalary` takes `advanceIds` and
  recovers them in its `atomic()`; `salary_payments.net_salary` is stored AFTER recovery
  (`max(0, gross + phone − deductions − advanceRecovered)`) while `SalaryComputation.netSalary`
  stays pre-advance, so any drift check compares `net + advance_recovered` with the computed
  figure. Recovered advances can't be voided; deleting a salary record releases its advances
  (audit `before.releasedAdvanceIds`); an employee with advances can't be deleted.
  **Reports** (Release 3, no migration): one page, `/hr/reports?report=register|employee|salary|
  leaves|dues` (+ `month`/`year`/`from`/`to`/`employee`), computed in `src/modules/hr/reports.ts`
  from the same `getAttendanceGridForMonth`/`computeSalaryForMonthAll`/`unpaidWeight` the screens
  use, so a report can't disagree with a screen. Not-employed days are the grid's existing
  `employed` flag, greyed (`NOT_EMPLOYED_CELL`), not a new status kind. Only approved leave counts
  in the leave summary. `/api/hr/export?report=…` downloads each as .xlsx; no `report` keeps the
  legacy two-sheet `?month=` workbook. The register opts into an A4-landscape named print page
  (`.hr-register` in `globals.css`) so portrait payslips/contracts are unaffected.
  The shared `MonthPicker` (`src/app/(app)/hr/hr-shared.tsx`; used by reports, the employee
  attendance tab and Payments) keeps the picked month in local state and only navigates on a
  complete `YYYY-MM` (year ≥ 2000, ≤ `max`), inside `useTransition`, with ‹ › step buttons. A purely
  controlled `<input type="month" value={urlParam}>` snaps back to the current month while the
  server re-renders and fires on partial years, which made old months look unreachable — don't
  revert it to that. No month is blocked server-side; attendance data starts 2026-05.
  **Attendance, leaves and exits** (Release 4, migration 0015): `employees.status` (active|exited) is
  a label; the *rules* key off `employees.exit_date` — attendance lists, `loadMonthContext` (payroll,
  registers), `employeeDays` (`employed` is false after the exit date, so the exit month prorates for
  free) and the dashboard/HR headcount all compare dates, never the status. `markAttendance` rejects
  future dates and dates outside the employment window (`assertMarkable`); `markAttendanceBulk` marks
  every unmarked employee present/full in one audited call, `clearAttendance` deletes a mark (audited,
  the day falls back to leave/holiday/weekly-off). `saveLeave` refuses an overlap with another
  non-rejected leave unless the form sends `allowOverlap=1`; `previewLeave` feeds the dialog its quota
  balance and overlap list; `setLeaveStatus` approves/rejects a pending leave. `saveHoliday` takes an
  optional `id` (edit) and rejects a second holiday on one date.
  **Payroll in the books** (Release 5, migration 0016): every salary instalment and every salary
  advance posts Dr Salaries & Wages (`5410`) / Cr Cash on Hand (`cash`) or the default Bank
  (`bank`/`upi`/`cheque`) through `postPayrollPayout()` (`src/lib/accounting/payroll.ts`), inside
  the same `atomic()` as the HR write — a refused posting (no open period, no linked accounting
  user) rolls the whole payment back. Source types `SALARY_PAYMENT` / `SALARY_ADVANCE`, `sourceId` =
  the instalment/advance id, idempotency key `<type>:<id>:1`; the entry id is stored on
  `salary_payment_instalments.journal_entry_id` / `salary_advances.journal_entry_id`. Books are
  **cash-basis for payroll**: an advance is expensed when handed over, and recovering it from salary
  posts nothing (the salary instalment is already net of it), so a month still sums to its gross.
  Voiding an instalment or advance calls `reversePayrollPayout()` (mirror entry on the original
  date while that period is OPEN, otherwise on today; original becomes REVERSED). The signed-in
  user needs `users.crm_user_id` (accounting identity, unique per user) — `accountingUserId()`
  refuses before any write otherwise. **No backfill:** instalments/advances recorded before R5 have a
  null `journal_entry_id`, were never booked, and void without touching the books. Don't post them
  retroactively without deciding the entry dates/period first.
- **Both former standalone apps' domains now serve this app.** `hr.urvarindia.com` and
  `crm.urvarindia.com` are Cloudflare tunnels pointing at this app's own port 3001 (see
  Deployment reality below); `src/proxy.ts` plus the shared `src/lib/host-landing.ts` helper
  send a bare `/` (and a successful login, and revisiting `/login` while already signed in) to
  `/hr` or `/sales` respectively instead of the normal `/dashboard`, by checking the request's
  `Host` header — all three of those redirect sites must agree, or one path "looks fixed" while
  another still drops the user on `/dashboard`.
- **`tests/` (the ported CRM accounting vitest suite, ~295 tests) is a real, standing
  exception to "no test suite" below** — scoped to accounting only, and the only test suite in
  this repo. See Test expectations.

## Architecture rules

- **Stack**: Next.js 16 (App Router, Turbopack, async-only `cookies()`/`params`, `proxy.ts`
  not `middleware.ts`) + Drizzle ORM + PostgreSQL (`node-postgres` `Pool`, connection string in
  `DATABASE_URL`) + Tailwind + shadcn/ui (Base UI variant — `@base-ui/react`, not Radix).
  The project began on better-sqlite3; `data/urvar.db` is a leftover of that and is no longer
  read by anything — the live database is Postgres. Because the pool may hand a different
  connection to each query, anything that must run inside one transaction takes the `tx`
  handed to it (`DbOrTx`) rather than closing over the module-level `db`.
- **Mutations are Server Actions, not API routes.** No internal REST/JSON endpoints for CRUD —
  every write is a `"use server"` function in a module's `actions.ts`, called directly from a
  client component via `useTransition` or through `FormDialog`.
- **Every stock movement goes through `postTransaction()`** (`src/lib/ledger.ts`). Never write
  to `stock_balances` directly. `inventory_transactions` is the immutable, append-only source
  of truth; `stock_balances` is a derived running total keyed on
  `(itemId, warehouseId, zoneId, lotId, batchId)` — the ledger function maintains both in the
  same call.
- **Every multi-step mutation runs inside `atomic()`** (`db.transaction`, also in
  `ledger.ts`) — partial writes on error are not acceptable. **Two deliberate exceptions:**
  `procurement/actions.ts` and `production/actions.ts` had their `atomic()` wrappers removed
  on request and now write directly on `db`. Consequences that are live in those two modules,
  not hypothetical: `startProductionOrder` now FIFO-checks every material before issuing any,
  but a crash *between* its posts can still leave a partial issue (cancelling the order
  returns it — `cancelProductionOrder` reverses the net outstanding issue and is re-runnable);
  a failed line insert in `savePurchaseOrder`'s edit branch leaves
  the PO with no lines; and concurrent `completeProductionOrder` calls can collide on the
  `UNIQUE batches.batch_no`. Guard clauses in those two files therefore validate *before* the
  first write and `return { ok: false }` instead of throwing mid-sequence — keep that ordering
  when editing them. Every other module still uses `atomic()`; don't remove it from them.
- **Every mutation calls `writeAudit()`** — action name, entity, entityId, before/after JSON.
- **Zod-validate every Server Action's input**, return the shared `ActionResult` type
  (`{ ok: true } | { ok: false; error: string }`, defined in `src/modules/masters/actions.ts`,
  imported everywhere else).
- **RBAC via `requireCapability(cap)` / `requireAdmin()`** (`src/lib/session.ts`) called first
  thing inside every action — never trust client-side role checks alone (the UI hides buttons
  the wrong role shouldn't see via `useCan()` from `src/components/permissions.tsx`, but the
  action re-checks regardless). Roles are `admin | supervisor | qc | store | viewer`; the single
  role → capability map lives in `src/lib/permissions.ts` (supervisor = production + beds,
  qc = quality, store = receiving/transfer/purchasing/dispatch, viewer = nothing). A new action
  picks an existing capability or adds one there — don't scatter `role ===` checks. Bare
  `requireUser()` is only for things every signed-in user may do (e.g. changing their own
  password).
- **FIFO lot selection is centralized** in `pickFifoLots()` (`src/lib/fifo.ts`) — reused by
  production issue, bed maintenance, and warehouse transfers. Don't reimplement FIFO inline.
  Each returned pick carries a `zoneId` (`stock_balances` is keyed on zone as well as lot) —
  **always pass `pick.zoneId` through to `postTransaction`**, never omit it. This was a real
  bug: omitting it makes `postTransaction` target a zone-less balance row instead of the one
  FIFO actually picked from, throwing a false "insufficient stock" error even when the real
  stock is sitting right there in a zone.
- **The QC dispatch gate**: finished goods leave the system two ways, and both require
  `batches.qcStatus = 'released'` — `markBatchDispatched()` (`batches/actions.ts`, the real
  dispatch: `dispatch_out` ledger entries + a `batch_dispatches` row with vehicle / challan no.)
  and negative stock adjustments against `finished_good` batches. A dispatch is limited by the
  batch's actual `stock_balances` (adjustments and transfers included, drawn across every
  warehouse/zone holding it, own warehouse first) — never by `qtyProduced − dispatched`.
  Warehouse transfers are deliberately **not** QC-gated (a transfer is a location change, not a
  dispatch) — if you add a new path that removes finished-goods stock, decide explicitly which
  side of that line it's on and say so in a comment.
- **Mistakes are corrected by reversing entries, never by editing or deleting ledger rows.**
  The patterns that exist, reuse them:
  - *Production material*: `cancelProductionOrder` (draft or in progress) and
    `returnUnusedMaterial` post `return_from_production` for the **net** still issued per
    item/lot/zone — computed by `outstandingIssues()` in `production/actions.ts` (issues minus
    returns), which makes them safe to re-run without the module's missing `atomic()`.
    `issueExtraMaterial` issues more FIFO. Batch traceability (`batch_inputs` at Complete) uses
    the same net, so extra issues and returns flow into material cost.
    `startProductionOrder` FIFO-checks every material before issuing any.
  - *Goods receipts*: `voidGoodsReceipt` (admin) posts `goods_receipt_void`, rolls back the PO
    line's `receivedQty`, reopens a PO that had auto-closed, and marks the lot `voided_at` (the
    lot row is kept) — only while the lot's sole ledger entry is its receipt; after that, it's
    a stock adjustment. A PO line accepts at most 10% over the ordered qty
    (`OVER_RECEIPT_TOLERANCE` in `inventory/actions.ts`, shared by single-line and whole-PO
    receipt).
  - *Readings*: `updateReading` / `deleteReading` — own reading while its stage is open,
    admin any time, always audited with before/after.
  Ledger types are a TS enum over a plain `text` column (`LedgerEntry["type"]` in `ledger.ts`
  + `schema.ts` + `TXN_LABELS` in `inventory-view.tsx`); adding one needs no migration.
- **Admin backdating of production (Release 6).** An admin may start and complete a production
  order with a past date/time (never future) so the system matches the real cycle. Start
  (`startProductionOrder(orderId, { startedAt, reason })`) dates the order, its first stage, the
  `issue_to_production` rows and the assigned beds' `order_beds.assigned_at` (so days-in-bed and
  maintenance anchors follow); Complete (`completedAt`/`backdateReason` form fields, must be ≥
  start) dates mfg/expiry, the batch number's day, stage/order `completed_at` and the
  `production_output` row. Ledger rows take the date via the optional `LedgerEntry.occurredAt`,
  which writes `inventory_transactions.created_at` — so that column is the *effective* time, and
  the real recording time is the matching `audit_log` row (whose `after` carries `backdatedTo` +
  `reason`). Material is still FIFO-picked from current stock. Parsing/validation is
  `parseBackdate()` in `src/lib/dates.ts`; the backdate path calls `requireAdmin()` on top of the
  `production` capability. Stage advances and readings are not backdatable.
- **Schema changes are additive by default.** New columns are nullable FKs or have defaults;
  existing flows (ad-hoc Goods Receipt with no vendor/PO, a warehouse with zero zones, etc.)
  must keep working unchanged after the change ships. Breaking an existing table shape needs a
  deliberate reason, not just convenience.
- **Wide-parameter data uses a flexible parameter/value table**, not new fixed columns per
  parameter — see `stage_readings` and `batch_test_results` for the pattern. Reach for this
  whenever the parameter list is open-ended (lab tests, readings) rather than a fixed, known set.
- **Derived time-based status is computed on read, never stored.** `getBedLayout()`
  (`src/modules/layout/queries.ts`) is the reference: `stale`, `hasDeviation`, and bed
  maintenance due-dates (watering/turning/bio-enzyme) are all recomputed fresh on every call
  from a log table plus an anchor timestamp — there's no cron job and no "status" column that
  could drift out of sync. Follow this for any new due/overdue/stale concept instead of a
  scheduled-job table.
- **Production cost distinguishes "unknown" from "zero."** `lots.rate` and
  `batches.laborCost`/`overheadCost` are nullable, never defaulted — null means no cost was ever
  recorded (e.g. an ad-hoc Goods Receipt left the rate blank), and cost calculations must
  exclude that line from totals rather than treat it as ₹0, or the total silently understates
  real cost. See `getBatchDetail()` (`src/modules/batches/queries.ts`) for the pattern. Material
  cost is derived/traced (rate × qty consumed, per lot, via `batch_inputs`); labor/overhead are
  manual lump-sum entries at Complete Order time, not calculated from any timesheet or wage
  data — none exists in this app. A lot's `rate` is copied automatically from its PO line when
  linked; ad-hoc receipts get a manual optional field. If a lot is later found PO-linked but
  still missing a rate (predates this feature), backfill it from `purchase_order_lines.rate`
  directly rather than asking for manual re-entry — the correct number already exists there.
- **Never sum a quantity across products/items without checking they share a unit.** Different
  products can have different `uom` (ton/litre/kg/...) — a blind `sum(qty)` silently adds
  incompatible units into one meaningless number. The Dashboard's production summary is
  per-product for exactly this reason (`getDashboardData()`'s `productionByProduct`) — it
  replaced an earlier cumulative-KPI design that had this bug. The same rule shapes every
  chart: charts (recharts, shared wrappers in `src/components/charts.tsx`) plot ONE entity's
  series at a time behind a product/item selector — never multiple entities with different
  units on a shared axis.
- **All user-facing numbers go through `src/lib/format.ts`** — `fmtQty` (up to 3 decimals,
  en-IN grouping), `fmtMoney` (₹ + lakh/crore grouping), `fmtPct`. Never render a raw
  `Number(x.toFixed(n))` in JSX; the shared formatters are what keep 1,45,000 looking the same
  on every page. (CSV exports and numeric input defaults stay raw — formatters are for display.)
- **All site-map geometry is data, not code.** Zone outlines (`zones.polygon` + label anchor),
  the plot boundary, the access strip, and structures like the Machine Shed all live in the DB
  (`site_features` table, JSON `[x,y][]` polygons in site-plan feet, y grows north) and are
  rendered by `layout-map/layout-view.tsx` from `getBedLayout()`. The constants in
  `src/modules/layout/site-geometry.ts` are the surveyed **seed source only** — editing them
  does not change an existing installation's map; change the DB rows instead. Structures can
  optionally link to a `warehouses` row via `site_features.warehouse_id` (the Machine Shed &
  Godown does). Admins edit all of this on the map itself ("Edit layout" on `/layout-map`,
  desktop-only): `layout-editor.tsx` accumulates a client-side draft and persists it in ONE
  atomic `saveLayoutEdits()` call guarded by a layout-version fingerprint
  (`computeLayoutVersion()`) so concurrent edits conflict loudly instead of clobbering. Beds
  are **retired, never deleted** (`beds.active = 0` — history survives; `getBedLayout` filters
  them out everywhere), and occupied beds refuse retirement. Overlap/outside-zone conditions
  are *warnings*, not save blockers — real sites cheat margins. The one hard blocker is a
  self-intersecting ("bowtie") polygon — it breaks point-in-polygon everywhere, so the editor
  disables Save and the action rejects it. The editor's "Zones & plot" tool reshapes zone
  outlines, the plot boundary, and the access strip vertex-by-vertex (drag to move, press an
  edge midpoint to insert, double-click to remove) and draws whole new zones click-by-click
  (auto-coded Z3, Z4…); zone map labels are draggable. New zones become assignable to beds only
  after saving (a draft bed can't reference an unsaved zone id). Shared geometry math
  (point-in-polygon, bed quad, SAT overlap, self-intersection) lives in
  `src/modules/layout/geometry.ts`, used by both the editor and the server action.
- **`drizzle-kit migrate` does not work in this environment** — it exits 1 with no error
  output even against a fresh DB, and the `__drizzle_migrations` ledger is permanently out of
  sync with reality (migrations were never successfully applied through it). Apply new
  migration SQL files directly instead: split on `--> statement-breakpoint` and execute against
  the `DATABASE_URL` database, then restart the dev server. Keep writing migration files as the
  upgrade record regardless. Also: don't mix ALTERs with DML that reads the new columns in one
  file — split a schema-change migration from its data-backfill migration into separate files
  (e.g. `0012_phase6_audit_log_crm_import.sql`'s ALTERs vs. `scripts/phase6-copy-auditlog.mjs`'s
  data copy) so each file prepares cleanly on its own.
  `psql`/`pg_dump` ARE on this machine (`C:\Program Files\PostgreSQL\18\bin`, on PATH) — use
  `pg_dump -Fc` for whole-database backups (see `scripts/backup-all-db.ps1`). A small Node script
  with the `pg` client (with `dotenv` for `DATABASE_URL`) is still the right tool for applying a
  migration file or a one-off data backfill, just not for whole-DB backups.
- **Status colors are semantic theme tokens**, defined once in `globals.css`: `--success`
  (healthy/composting), `--warning` (needs attention), `--info` (structures/informational),
  plus the categorical `--chart-1..5` ramp for chart series. Use `text-success`,
  `fill-warning`, `bg-info/15` etc. — never hardcode `emerald-*`/`amber-*`/`sky-*` utility
  classes for status meaning. Badge variant maps live in each module's plain `badges.ts`
  (`production/badges.ts`, `procurement/badges.ts`, `batches/badges.ts`, `quality/badges.ts`),
  never exported from a `"use client"` file.

## Naming conventions

- **Database**: `snake_case` table and column names; Drizzle schema fields are `camelCase` and
  map automatically (e.g. `text("po_no")` → `poNo`). Table names are plural snake_case
  (`warehouse_zones`, `purchase_order_lines`).
- **Document numbering**: `PREFIX-YYMM-###` via `nextDocNumber()` in `src/lib/numbering.ts`,
  allocated through `crm_document_series` (see the unification section above) — the `ErpPrefix`
  union type in that same file is the registry now. Current prefixes: `LOT`, `PO` (**production
  orders** — `order_no`, do not reuse for anything else), `CAPA`, `TRF` (transfers), `PUR`
  (vendor purchase orders — deliberately not `PO`, which was already taken). Adding a new document
  type means adding one entry to that registry, not inventing a parallel numbering scheme.
  Batch numbers are the one exception: `UV-{productCode}-{YYMMDD}-##` via `nextBatchNumber()`.
- **Module folders**: `src/modules/<domain>/` holds `actions.ts` (`"use server"` mutations),
  `queries.ts` (read-only Drizzle selects, no `"use server"`), `types.ts` (`InferSelectModel`
  re-exports + shared constants/enums), and optionally `badges.ts` (status → label/variant
  lookup maps shared between server and client components — never import a value from a
  `"use client"` file into a server component, keep these in plain modules).
- **Route folders**: `src/app/(app)/<route>/` holds `page.tsx` (async Server Component — fetch
  data, `requireUser()`/`requireAdmin()`, pass everything down as props) and
  `<route>-view.tsx` (`"use client"`, holds all interactivity: dialogs, forms, tabs). Nested
  detail routes follow `<route>/[id]/page.tsx` (see `production/[id]`, `batches/[id]`).
- **Every `actions.ts` defines its own local `fail(e: unknown): ActionResult` helper** at the
  top — copy the existing one, don't add a shared import for it (deliberately duplicated, kept
  trivial on purpose).
- **Dialogs**: simple single-level forms use `FormDialog` + `NativeSelect`
  (`src/components/form-dialog.tsx`), which wires a plain `<form>` straight to a Server Action.
  Dialogs needing client-side derived state (conditional fields, dynamic line items, rate
  lookups) are hand-built with `Dialog`/`DialogContent` from `src/components/ui/dialog.tsx` and
  call the action via `useTransition` — see `FormulaDialog` (`masters/formula-editor.tsx`) or
  `PODialog` (`procurement/procurement-view.tsx`) as the reference pattern for a new one.

## Deployment reality — read before touching a build or the database

- **`localhost:3001` IS production.** `erp.urvarindia.com` is a Cloudflare tunnel pointing at
  port 3001 on this machine; there is no other host, no CI, and nothing deploys on `git push`.
  The process is normally started by hand as Administrator, so a non-elevated session cannot
  kill or restart it — that step needs the user.
- **`DATABASE_URL` is the production database.** The local Postgres `urvar_erp_dev` (despite the
  name) is what the live site serves, and — since the Phase 6 cutover — the *only* database any
  part of this system reads or writes; there is no separate `crm` schema or CRM database to keep
  in sync anymore. There is no separate dev database either: any wipe, seed or migration run from
  this repo hits real business data immediately.
  Snapshot before destructive work: **`pg_dump`/`psql`/`pg_restore` are on this machine**
  (`C:\Program Files\PostgreSQL\18\bin`, also on PATH). `scripts/backup-all-db.ps1` (repo root)
  dumps `urvar_erp_dev`, `urvar_crm` and `urvar_hr` nightly via a Windows Scheduled Task
  (`UrvarAllDbBackup`, registered by `scripts/register-backup-task.ps1`) to `D:\Backups\<dbname>\`,
  14-day retention — use its latest dump for a one-off snapshot too, or run `pg_dump -Fc` by hand.
  `urvar_crm`/`urvar_crm_dev`/`urvar_crm_restore_test` and `urvar_hr` are now retired, frozen
  databases (the former CRM app's data was copied into `urvar_erp_dev` well before the Phase 6
  cutover, and HR's data was migrated in Phase 1) — kept read-only as a 60-day rollback window
  per database, not live-connected to anything; dropping them is a deliberate later decision, not
  part of routine maintenance. `backups/` (git-ignored) holds older ad-hoc JSON dumps from before
  the scheduled task existed.
- **Never run `next build` into the live `.next`.** A build that fails at prerender has already
  overwritten `static/chunks` with new hashed filenames, so the running server keeps serving
  HTML referencing files that no longer exist — every chunk 404/500s, pages render as blank
  shells, and *HTTP checks still return 200*. Copying `.next` aside is not a safe backup either:
  `cp -r` turns Turbopack's junction points into real directories and the next `next dev` panics
  with `failed to create junction point … The directory is not empty`. Build into a scratch
  `distDir` and swap only on success; if `.next` is already broken, delete it entirely and let
  dev mode rebuild.
- **Running `next dev` behind the tunnel needs `allowedDevOrigins`** (`next.config.ts`). Without
  the tunnel hostname listed, Next blocks its own dev assets cross-origin: pages render but no
  button, dialog or tab responds, because client JS never initialises. Server-rendered HTML
  looks perfect, so this only shows up by driving the real UI.
- **Always work from `D:\Urvar-ERP` — the exact casing matters.** Windows resolves
  `D:\urvar-erp` to the same folder, but Turbopack treats the two spellings as different roots
  and ends up with two copies of `work-async-storage.external`, a module Next requires to be a
  singleton. The build then dies on every route — including built-ins like `/_global-error` —
  with `InvariantError: Expected workStore to be initialized` from
  `next/dist/server/request/{params,search-params,pathname}.js`. Nothing in the app is wrong
  when this happens: same commit, same `node_modules`, correct casing builds and wrong casing
  does not. `ecosystem.config.js` pins `cwd` to the correct spelling for this reason. If you
  ever see that invariant, check `pwd` before suspecting anything else — it cost most of a day
  once, chasing app code, Next versions and a needless `npm ci`.
- **Production runs `next start` under PM2** (`ecosystem.config.js`, app name `urvar-erp`).
  After a code change: `npx next build` then `npx pm2 restart urvar-erp`. Reboots are handled
  by the `pm2.exe` Windows service (Automatic, starts at boot, no logon needed), which runs
  `pm2 resurrect` from `C:\ProgramData\pm2\home\dump.pm2` — the same PM2 instance also runs
  `urvar-voice-agent` (this repo's `voice-agent/server.ts`, port 3010 — since the Phase 6
  cutover; see the unification section above), `urvar-website` and `urvar-ai-web`.
  `urvar-attendance` (the old standalone HR app) and `urvar-crm` (the old standalone CRM web
  app) are both gone — deleted from PM2 entirely as part of their respective cutovers, not just
  stopped. `D:\urvar-crm\ecosystem.config.js` still exists but is deliberately an empty app
  list now, specifically so an accidental `pm2 start` there can never again bind port 3010 and
  collide with the live voice agent.
- **Never `pm2 save` while any app is stopped — it freezes "stopped" into the reboot snapshot.**
  Resurrect restores every app in the exact state it was saved in, so a save taken mid-deploy
  (app stopped) means that app silently stays down after every reboot. This happened on
  2026-10-23: `urvar-erp`, the old `urvar-crm` and the old `urvar-voice-agent` were saved as
  stopped and didn't auto-start for weeks. Bring everything back `online` first (or confirm a
  stopped app is deliberately stopped — e.g. `urvar-ai-web` is sometimes intentionally off),
  check `pm2 ls`, then save — and always with `PM2_HOME=C:\ProgramData\pm2\home` (the service's
  home, also set as a Machine env var), never a per-user `~/.pm2`. A normal deploy only needs
  `pm2 restart`, which needs no save; `pm2 save` is only for process-list changes (new/removed
  app).
- **A 200 is not proof the site works.** Both outages in this repo's history served 200 for the
  HTML while the app was dead client-side. Verify by logging in and loading pages with
  Playwright, failing on any 4xx/5xx sub-resource — `verify-live.mjs` and `diag-buttons.mjs`
  at the repo root do exactly this, the latter read-only (it opens dialogs and presses Escape,
  never submits) so it is safe to point at production.

## Test expectations

- **There is no unit/integration test suite for operations (production/QC/inventory/
  procurement/HR), and none should be added there unprompted.** Correctness for all of that is
  established by driving the real running app, not by `npm test`. The one standing exception
  is `tests/` — the ported CRM accounting vitest suite (~295 tests across 26 files, `npm test`),
  scoped to accounting only; it must stay green, and new accounting code gets new tests in that
  suite following its existing patterns (`tests/helpers/db.ts`'s fixtures, `withRollback()`).
  Don't add tests outside `tests/` for anything else.
- **Verification means**: start the dev server, drive the actual flow through the browser
  (Playwright + system Chrome, `chromium.launch({ channel: "chrome", headless: true })`), and
  cross-check the outcome directly against Postgres via a `pg` client script — ledger rows,
  status transitions, stock balances. Toast text alone is not sufficient evidence (Sonner
  toasts can lag one action behind in a tight automated loop). Two gotchas that have produced
  hangs and false passes: PO row actions live inside the detail dialog behind the
  `aria-label="View"` eye icon rather than in the table row, and closing a PO with nothing
  received fires a real `window.confirm` — register a Playwright `dialog` handler or the click
  blocks for the full timeout. Hand-built dialogs also hydrate their state a tick after mount,
  so a `fill()` issued too early is silently overwritten by the persisted value; wait for the
  existing value to appear, then type over it and assert it stuck.
- **`.claude/skills/verify/SKILL.md`** is this repo's accumulated verification recipe and
  gotcha list — read it before writing a new verification script, and add to it when you learn
  something new (a UI quirk, a race condition, a locator ambiguity that produced a false pass).
- **Root-level verify scripts** are the canonical record of how each phase was verified — read
  the most recent one before writing a new one instead of re-deriving the driving pattern.
  Older ones (`e2e-walkthrough.mjs`, `bed-layout-verify.mjs`, `phase3-verify.mjs`,
  `phase4-verify.mjs`, …) predate the Postgres move. The current ones —
  `cancel-reversal-verify.mjs`, `release2-verify.mjs` … `release5-verify.mjs` — run against a
  **scratch clone** of the live DB (`urvar_erp_verify`) served by `next dev` on a spare port with
  `NEXT_DIST_DIR=.next-verify`, never against production; each needs a fresh clone per run. The
  clone recipe and its gotchas are in `.claude/skills/verify/SKILL.md`. Re-run the older suites
  after touching shared code (receipts, stage controls, permissions) — they double as
  regression tests.
- **`npm run typecheck` and `npm run lint` must both be clean** before calling a change done —
  but neither substitutes for actually running the app; they catch different classes of bugs
  than live verification does.

## Repo map

```
src/
  app/
    login/                      # unauthenticated login route; also handles crm./hr. host-based
                                 # landing redirect for an already-authenticated visitor
    (app)/                      # authenticated routes, wrapped in AppShell (src/components/app-shell.tsx)
      layout.tsx                # session check + sidebar shell
      dashboard/                # role-gated sections (sections.ts), date-range filter
                                 # (period.ts, DateRangeFilter), drill-down links into every
                                 # module below carrying the selected range — see sections/
      production/               # production orders, [id] = per-order stage workflow (edit draft,
                                 # materials issued / issue more / return unused, cancel);
                                 # stage-controls.tsx = ReadingDialog + CompleteStageButton
                                 # (warns when a readings-required stage has none), shared w/ tasks
      tasks/                    # My Tasks — phone-first: bed maintenance due/overdue + active
                                 # stages owing today's reading; supervisor's own orders, admin all
      layout-map/                # site layout (vermicompost beds), real-time tracking,
                                  # bed maintenance (watering/turning/bio-enzyme schedules);
                                  # renders zones/boundary/structures from DB (site_features)
      quality/                  # incoming inspection, batch testing, CAPA
      batches/                  # batch list + cost/yield chart + [id] traceability + cost detail
                                 # + QC section + dispatch (vehicle / challan, history)
      inventory/                # stock overview, ledger (item/type/date filters in the URL,
                                 # Show more), goods receipt, Receive PO (whole PO at once),
                                 # Receipts tab (void), transfer, expiry, aging, stock trends
      procurement/              # vendors' purchase orders, approve/cancel/close workflow,
                                 # status filter (incl. a synthetic "overdue") via the URL
      masters/                  # products, items, formulas, workflows, warehouses+zones, vendors, users
      hr/                       # admin-only sub-pages: overview, employees (+ [id] profile/
                                 # attendance/leaves/payments), attendance, leaves, payments
                                 # (outstanding, payroll sheet, instalment ledger, salary advances),
                                 # reports (five reports behind a picker: page.tsx +
                                 # reports-view.tsx + report-tables.tsx; logic in
                                 # modules/hr/reports.ts), settings; contracts/payslips (print CSS)
      sales/                    # leads + pipeline board (@dnd-kit), admin-only ("sales" capability)
      customers/                # customer master, map pin (Leaflet/OSM)
      quotations/               # quotation capture, PDF, email, public accept-token flow
      orders/                   # orders created by quotation acceptance (ERP never had this
                                 # concept before the merge)
      field-visits/             # GPS check-in/out field visits
      calls/                    # manually logged + Plivo-connected call history
      accounting/                # chart of accounts, journal, periods, tax rates, sales/purchase
                                  # invoices, receipts, credit notes, supplier payments, expenses,
                                  # other income, bank accounts/cheques/reconciliation, loans,
                                  # fixed assets, stock valuation, reports/ (39 report pages, the
                                  # custom-report builder, XLSX/PDF export) — admin-only ("accounts")
      reports/                  # sales reports (leads/orders/quotations), separate from accounting
                                 # reports above
  components/
    ui/                          # shadcn/ui primitives (Base UI variant)
    app-shell.tsx                # sidebar nav (NAV array — add new top-level routes here; an entry
                                 # may carry a `capability`), PermissionsProvider, Change password
    permissions.tsx              # useCan(capability) / useRole() — hides buttons, never enforces
    form-dialog.tsx              # FormDialog + NativeSelect (simple Server-Action-backed dialogs)
    charts.tsx                   # shared recharts wrappers (one entity per chart — see rules)
    calling/                     # active-call-bar.tsx, call-provider.tsx — Plivo browser SDK UI
  modules/                      # domain logic, no JSX — one folder per business domain
    auth/  masters/  production/  quality/  inventory/  procurement/  batches/  dashboard/  layout/
    tasks/                       # getMyTasks — read-only, derived on read like getBedLayout
    hr/                          # employees/attendance/leaves/holidays/salary_payments/hr_settings
    sales/  customers/  quotations/  reports/  accounting/  # former-CRM domains, same actions.ts/
                                  # queries.ts/types.ts/badges.ts convention as every other module
    dashboard/sections.ts, period.ts, plus one query file per section (hr.ts, finance.ts,
                                  # procurement.ts, sales.ts, production.ts, inventory.ts)
  lib/
    session.ts                   # requireUser / requireCapability / requireAdmin / getSessionUser
    permissions.ts               # ROLES, ROLE_LABELS, role → capability map, can() — capabilities
                                  # include sales/accounts/hr alongside the original operations ones
    host-landing.ts               # hostLandingPage() — hr./crm. host -> landing path, shared by
                                  # proxy.ts and the login flow (see unification section above)
    ledger.ts                    # postTransaction, atomic, writeAudit — core inventory engine
    fifo.ts                      # pickFifoLots — shared FIFO lot selection
    numbering.ts                 # nextDocNumber/nextBatchNumber (ERP's own LOT/PO/CAPA/TRF/PUR
                                  # prefixes) plus nextLeadNumber/nextQuotationNumber/
                                  # nextOrderNumber/nextCustomerNumber (former-CRM prefixes) — all
                                  # allocate through crm_document_series
    accounting/                  # money.ts, posting.ts, numbering.ts (DocumentSeries), fiscal.ts,
                                  # financial-reports.ts (all 39 reports), invoicing/receipts/
                                  # receivables/payables/supplier-payments, cash-bank, cheques,
                                  # bank-reconciliation, loans, fixed-assets, depreciation,
                                  # stock-valuation, custom-report.ts, gstr-reports.ts — almost all
                                  # "ported from D:\urvar-crm" per their own header comments
    plivo.ts  phone.ts  call-recordings.ts  reminder-cron.ts  ai-backlog-cron.ts  ai-call-dialer.ts
    email.ts  geolocation.ts  sarvam-vision.ts  lead-document-extract.ts  crypto.ts
    dates.ts                     # parseStoredDate, fmtDateTime, localDateISO
    format.ts                    # fmtQty / fmtMoney / fmtPct — ALL displayed numbers use these
    password.ts  utils.ts
  db/
    schema.ts                    # ERP-native Drizzle table definitions (production/QC/inventory/
                                  # procurement/HR), single file, snake_case
    crm-schema.ts                 # Drizzle schema for the former-CRM tables (now `public.crm_*`,
                                  # not a separate Postgres schema — see unification section above)
    index.ts                     # db + pg Pool; Db / Tx / DbOrTx types
    migrations/                  # hand-written SQL (drizzle-kit generate --custom + edit), applied
                                  # by hand per the drizzle-kit-migrate note below. 0003 ported HR;
                                  # 0004 added CRM user-identity columns; 0006-0009 ported vendor/
                                  # expense/loan/custom-report accounting pieces; 0010 added voice-
                                  # agent call fields; 0011 is the Phase 6 crm.* -> public rename
                                  # (1677 lines, rehearsed twice — read its header before touching
                                  # it again); 0012 added the audit_log columns scripts/
                                  # phase6-copy-auditlog.mjs needs to import crm_audit_log
    seed.ts  seed-beds.ts
  proxy.ts                        # Next 16's middleware.ts equivalent — session cookie handling,
                                  # and hr./crm. Host-based landing redirect (via host-landing.ts)
voice-agent/                      # standalone AI voice agent (PM2 app urvar-voice-agent, port
                                  # 3010) — lib/, pipeline/, scripts/, tools/, server.ts; ported
                                  # from D:\urvar-crm\voice-agent, now the live one (Phase 6)
.claude/skills/verify/SKILL.md    # verification recipe + accumulated gotchas — read before testing
scripts/
  migrate-hr-data.mjs             # one-off: copied D:\urvar-hr's data into this repo's HR tables
                                   # (Phase 1 cutover) — ids remapped via employee_id_seq, not
                                   # reused, since source ids can collide with ids this app already
                                   # issued; re-runnable (name-based lookup, not ON CONFLICT)
  phase6-copy-auditlog.mjs        # copies crm_audit_log rows into audit_log, then drops the
                                   # source table itself once every row is verified copied — the
                                   # last step before migration 0011's closing DROP SCHEMA succeeds
  phase2-cutover.mjs               # dump/restore/rename helper from the Phase 2 database move;
                                   # refuses anything but its own disposable target db unless
                                   # called with --live
  phase3a-migrate-users.mjs, phase3a-link-products.mjs  # one-off identity/product-linking scripts,
                                   # already run; re-runnable (idempotent) if ever needed again
*.mjs (repo root)                 # verification scripts — releaseN-verify.mjs / cancel-reversal-verify.mjs
                                  # (scratch clone) and the older phaseN-verify.mjs / e2e-walkthrough.mjs
tests/                            # the ported CRM accounting vitest suite — see Test expectations
backups/                          # git-ignored JSON snapshots taken before live DB repairs/migrations
data/urvar.db                     # dead SQLite file from the pre-Postgres era — nothing reads it
```
