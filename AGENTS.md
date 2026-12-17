<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Urvar ERP

Custom manufacturing ERP for Urvar Natural Pvt. Ltd. (organic fertilizer / vermicompost).
Original scope was Production, Quality Control, Inventory, Procurement, with CRM, Sales,
Finance, and HR permanently out. **That scope decision is reversed.** Urvar ERP, the separate
CRM (`D:\urvar-crm`) and the separate HR/attendance app (`D:\urvar-hr`) are being merged into
this one codebase and this one database, in small verified releases. Full context, the
decisions made, and every phase's detail are in
`C:\Users\ADMIN\.claude\plans\we-want-to-merge-sparkling-flute.md` — read it before starting any
unification-roadmap work. Until a given phase lands, the rules below still describe what this
app actually does today.

### Standing rules once the merge is under way

- **CRM's tables move into this database under a `crm` Postgres schema** (roadmap Phase 2)
  before CRM's screens are rebuilt here module by module. Code reading/writing them uses
  Drizzle `pgSchema("crm")`, the quoted PascalCase table names and camelCase columns Prisma
  already created — not this file's snake_case convention below — until the final rename
  (roadmap Phase 6). Prisma generates `cuid()` ids and `@updatedAt` timestamps in the app, not
  the database, so ERP inserts into `crm` tables must supply `crypto.randomUUID()` and set
  `updatedAt` explicitly.
- **CRM's `DocumentSeries` counter** (`src/lib/accounting/numbering.ts` in `D:\urvar-crm`:
  row-locked `UPDATE … RETURNING`, gapless per financial year) **replaces this file's
  `nextDocNumber()`/`DOC_NUMBER_TARGETS` the first time ERP issues a CRM-originated document**
  (roadmap Phase 3a) — `nextDocNumber()` is `COUNT(*)+1` with no lock, so two concurrent saves
  can collide and a deleted row makes the next number collide too. Move `nextDocNumber()` itself
  onto the fixed engine at the same time; keep every existing format unchanged (`PO-YYMM-###`,
  `PUR-`, `LD-YYYY-`, `INV/2026-27/0001`, …).
- **A scheduler (`node-cron`) is allowed, but only for jobs that send something** — email/
  WhatsApp reminders, the AI dialer (ported from CRM's `instrumentation.ts`). The existing
  "derived on read, never a cron job" rule below still governs anything shown on screen
  (due/overdue/stale) — a scheduler never becomes the source of a status a page displays.
- **API routes stay reserved for outside callers and file downloads** — Plivo webhooks
  (signature-checked), the public quotation-accept token link, and downloads (recordings,
  documents, PDFs, XLSX/CSV exports). CRM's import "parse" routes become Server Actions on the
  way in; this is the one addition to "mutations are Server Actions, not API routes" below.
- **CRM's 33-file vitest accounting suite is ported with the code it tests** (roadmap Phase 4) —
  the one exception to "no test suite" in Test Expectations below, scoped to accounting only.
- **Roadmap Phase 1 (HR into ERP) is done and live (2026-12-17).** `src/modules/hr/` and
  `/hr` are the real HR module now — `employees`, `attendance`, `leaves`, `holidays`,
  `salary_payments`, `hr_settings` in this database's own `public` schema, normal snake_case,
  no `crm` schema involved (HR never lived in CRM). The standalone `D:\urvar-hr` app
  (`urvar-attendance` PM2 process) is retired: its PM2 entry is deleted, the `hr.urvarindia.com`
  Cloudflare tunnel (the standalone `Cloudflared` Windows service — the one *without* an app
  suffix, distinct from `CloudflaredERP`/`CloudflaredCRM`/etc.) is stopped and its startup type
  set to `Disabled`, and `urvar_hr`'s role (`urvar_hr_app`) has had write privileges revoked
  (kept read-only as a rollback, not dropped — see `scripts/migrate-hr-data.mjs`'s header for
  the cutover timeline). `employees.id` (`EMP00N`) is assigned by this database's own
  `employee_id_seq` column default — **never** carry an id over from another source (the old
  app's ids are not guaranteed to line up with ids this app already issued; `migrate-hr-data.mjs`
  builds an explicit old-id → new-id map for exactly this reason). Aadhaar/PAN/bank fields are
  AES-256-GCM-encrypted at rest via `src/lib/crypto.ts`, using the same `ENCRYPTION_KEY` CRM
  uses. `src/proxy.ts` redirects `hr.urvarindia.com`'s `/` to `/hr` instead of the normal
  `/dashboard`, by checking the request's `Host` header.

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
  file — split DDL (see 0010) and backfill (0011) so each file prepares cleanly on its own.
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
- **Document numbering**: `PREFIX-YYMM-###` via `nextDocNumber()` and the `DOC_NUMBER_TARGETS`
  registry in `src/lib/numbering.ts`. Current prefixes: `LOT`, `PO` (**production orders** —
  `order_no`, do not reuse for anything else), `CAPA`, `TRF` (transfers), `PUR` (vendor
  purchase orders — deliberately not `PO`, which was already taken). Adding a new document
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
  name) is what the live site serves. There is no separate dev database: any wipe, seed or
  migration run from this repo hits real business data immediately. (`urvar_crm` does **not**
  read it live — a `postgres_fdw` link was drafted in `phase2-crm-fdw.sql`/`phase2-erp-views.sql`
  but never installed, confirmed by checking the live database directly for the `crm_reader` role
  and an `erp` schema — neither exists. Both files also pointed at a database name that doesn't
  exist, `urvar_erp`, and held a hardcoded password; they were deleted rather than fixed, because
  the unification roadmap above moves CRM's data into this database instead of linking two.)
  Snapshot before destructive work: **`pg_dump`/`psql`/`pg_restore` are on this machine**
  (`C:\Program Files\PostgreSQL\18\bin`, also on PATH — confirmed by running them; an earlier
  version of this file wrongly said they weren't). `scripts/backup-all-db.ps1` (repo root)
  dumps `urvar_erp_dev`, `urvar_crm` and `urvar_hr` nightly via a Windows Scheduled Task
  (`UrvarAllDbBackup`, registered by `scripts/register-backup-task.ps1`) to `D:\Backups\<dbname>\`,
  14-day retention — use its latest dump for a one-off snapshot too, or run `pg_dump -Fc` by hand.
  `backups/` (git-ignored) holds older ad-hoc JSON dumps from before this existed.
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
  `urvar-crm`, `urvar-voice-agent`, `urvar-website` and `urvar-ai-web`. `urvar-attendance` (the
  old standalone HR app) is gone — deleted from PM2 entirely as part of the Phase 1 HR cutover
  above, not just stopped.
- **Never `pm2 save` while any app is stopped — it freezes "stopped" into the reboot snapshot.**
  Resurrect restores every app in the exact state it was saved in, so a save taken mid-deploy
  (app stopped) means that app silently stays down after every reboot. This happened on
  2026-10-23: `urvar-erp`, `urvar-crm` and `urvar-voice-agent` were saved as stopped and didn't
  auto-start for weeks. Bring everything back `online` first, check `pm2 ls`, then save — and
  always with `PM2_HOME=C:\ProgramData\pm2\home` (the service's home, also set as a Machine env
  var), never a per-user `~/.pm2`. A normal deploy only needs `pm2 restart`, which needs no
  save; `pm2 save` is only for process-list changes (new/removed app).
- **A 200 is not proof the site works.** Both outages in this repo's history served 200 for the
  HTML while the app was dead client-side. Verify by logging in and loading pages with
  Playwright, failing on any 4xx/5xx sub-resource — `verify-live.mjs` and `diag-buttons.mjs`
  at the repo root do exactly this, the latter read-only (it opens dialogs and presses Escape,
  never submits) so it is safe to point at production.

## Test expectations

- **There is no unit/integration test suite in this repo, and none should be added unprompted.**
  Correctness is established by driving the real running app, not by `npm test`.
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
    login/                      # unauthenticated login route
    (app)/                      # authenticated routes, wrapped in AppShell (src/components/app-shell.tsx)
      layout.tsx                # session check + sidebar shell
      dashboard/                # per-product production summary + 30-day trend chart (never
                                 # cumulative — see architecture rules), active orders, Stock
                                 # Alerts (low stock + expiry), Bed Maintenance alerts, Quick-PO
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
      procurement/              # vendors' purchase orders, approve/cancel/close workflow
      masters/                  # products, items, formulas, workflows, warehouses+zones, vendors, users
      hr/                       # employees, attendance, leaves, holidays, payroll, contracts/
                                 # payslips (print CSS), admin-only (Phase 1, see standing rules)
  components/
    ui/                          # shadcn/ui primitives (Base UI variant)
    app-shell.tsx                # sidebar nav (NAV array — add new top-level routes here; an entry
                                 # may carry a `capability`), PermissionsProvider, Change password
    permissions.tsx              # useCan(capability) / useRole() — hides buttons, never enforces
    form-dialog.tsx              # FormDialog + NativeSelect (simple Server-Action-backed dialogs)
    charts.tsx                   # shared recharts wrappers (one entity per chart — see rules)
  modules/                      # domain logic, no JSX — one folder per business domain
    auth/  masters/  production/  quality/  inventory/  procurement/  batches/  dashboard/  layout/
    tasks/                       # getMyTasks — read-only, derived on read like getBedLayout
    hr/                          # employees/attendance/leaves/holidays/salary_payments/hr_settings
  lib/
    session.ts                   # requireUser / requireCapability / requireAdmin / getSessionUser
    permissions.ts               # ROLES, ROLE_LABELS, role → capability map, can()
    ledger.ts                    # postTransaction, atomic, writeAudit — core inventory engine
    fifo.ts                      # pickFifoLots — shared FIFO lot selection
    numbering.ts                 # nextDocNumber, nextBatchNumber, DOC_NUMBER_TARGETS
    dates.ts                     # parseStoredDate, fmtDateTime, localDateISO
    format.ts                    # fmtQty / fmtMoney / fmtPct — ALL displayed numbers use these
    password.ts  utils.ts
  db/
    schema.ts                    # all Drizzle table definitions, single file
    index.ts                     # db + pg Pool; Db / Tx / DbOrTx types
    migrations/                  # hand-written SQL (drizzle-kit generate --custom + edit).
                                 # 0001_lot_void and 0002_batch_dispatches were applied to the
                                 # live DB by hand on 2026-11-21 (idempotent: IF NOT EXISTS)
    seed.ts  seed-beds.ts
  proxy.ts                        # Next 16's middleware.ts equivalent — session cookie handling,
                                  # and (since the HR cutover) hr.urvarindia.com's Host-based
                                  # redirect to /hr instead of the normal /dashboard
.claude/skills/verify/SKILL.md    # verification recipe + accumulated gotchas — read before testing
scripts/migrate-hr-data.mjs       # one-off: copied D:\urvar-hr's data into this repo's HR tables
                                  # (Phase 1 cutover, 2026-12-17) — ids remapped via employee_id_seq,
                                  # not reused, since source ids can collide with ids this app
                                  # already issued; re-runnable (name-based lookup, not ON CONFLICT)
*.mjs (repo root)                 # verification scripts — releaseN-verify.mjs / cancel-reversal-verify.mjs
                                  # (scratch clone) and the older phaseN-verify.mjs / e2e-walkthrough.mjs
backups/                          # git-ignored JSON snapshots taken before live DB repairs/migrations
data/urvar.db                     # dead SQLite file from the pre-Postgres era — nothing reads it
```
