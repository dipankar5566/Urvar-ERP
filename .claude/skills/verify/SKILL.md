---
name: verify
description: Build, launch, and drive Urvar ERP to verify changes end-to-end in a real browser.
---

# Verifying Urvar ERP

## Launch

```bash
npm run dev          # starts on port 3000, or 3001 if 3000 is busy — CHECK THE LOG for the actual port
```

Port 3000 is often occupied by another app on this machine. Always read the dev-server
output for the real port before driving the app.

DB: SQLite at `data/urvar.db`. Reset transactional data between walkthrough runs
(masters/users survive):

```bash
sqlite3 data/urvar.db "DELETE FROM inventory_transactions; DELETE FROM stock_balances; DELETE FROM batch_inputs; DELETE FROM batches; DELETE FROM stage_readings; DELETE FROM order_stages; DELETE FROM production_orders; DELETE FROM lots; DELETE FROM audit_log;"
```

## Drive

Playwright is a devDependency and uses system Chrome (no browser download):

```js
const browser = await chromium.launch({ channel: "chrome", headless: true });
```

`node e2e-walkthrough.mjs` runs the full manufacturing loop with screenshots into
`e2e-shots/`: login → goods receipts → production order → start (FIFO issue) →
stage readings → complete → batch traceability → dashboard. Logins: admin/admin123,
supervisor/super123. `node phase3-verify.mjs` covers the Inventory Depth flow:
warehouse transfer (raw material FIFO + a specific finished-goods batch, incl.
a `hold`-status batch to confirm transfers aren't QC-gated but adjustments still
are), same-warehouse transfer rejection, Expiry/Aging tabs, zone-scoped goods
receipt, and the dashboard Stock Alerts card. `node phase4-verify.mjs` covers
Procurement: vendor creation, a multi-line draft PO, the numbering split
between `PO-` (production orders) and `PUR-` (purchase orders), the
draft→approved→partially_received→closed status machine driven entirely by
Goods Receipt's PO-linked picker, rate-history auto-suggest on a repeat PO,
Edit/Cancel controls disappearing once a PO leaves `draft`/`approved`, the
Dashboard Quick-PO shortcut, and ad-hoc (no PO) Goods Receipt still working
unchanged.

For a quick authenticated curl (bypasses the login form):

```bash
COOKIE=$(node -e "
require('dotenv').config();
const {createHmac} = require('crypto');
const enc = Buffer.from(JSON.stringify({uid:1,exp:Date.now()+86400000})).toString('base64url');
console.log(enc + '.' + createHmac('sha256', process.env.SESSION_SECRET).update(enc).digest('hex'));")
curl -H "Cookie: urvar_session=$COOKIE" http://localhost:PORT/dashboard
```

(`SESSION_SECRET` has no hardcoded fallback as of the unification roadmap's Phase 0 — `src/lib/session.ts` throws if it's unset, so this snippet must read the real value from `.env` rather than guessing it.)

## Gotchas

- **Playwright selectors**: `text=Foo` matches substrings anywhere (including body copy).
  Use `button:has-text('Foo')` for buttons.
- **New Order dialog**: the default product is alphabetical (Cow Dung FYM) which has no
  formula/workflow template — the required-but-empty `<select>`s block native form
  submission *silently* (no toast, dialog just stays open). Always `selectOption`
  "Vermicompost" first, then **wait for the dependent selects to repopulate** before
  filling the rest — after `selectOption("#po-product", ...)`, do
  `page.waitForFunction(() => document.querySelector("#po-formula")?.value !== "")`.
  Playwright's `selectOption` returns before React commits the re-render of sibling
  selects (formula/template), so filling qty immediately after is a race that submits
  with an empty required field.
- **Never manually delete/recreate the SQLite file while `npm run dev` is running.**
  better-sqlite3 keeps its fd open; on Unix the process keeps reading the old unlinked
  inode, so the server silently serves stale (pre-reset) data until restarted. If you
  need a clean DB (`rm data/urvar.db*` + migrate + seed), **restart the dev server
  afterward** — `TaskStop` the background task, then `npm run dev` again.
- **FormDialog only closes on success.** A dialog still open after submit = the action
  failed (or a required field blocked it, see above); the base-ui overlay then swallows
  all page clicks (Playwright timeouts on unrelated elements usually mean a stuck dialog).
- **Server errors** don't always toast; check the dev-server output file for stack traces.
- **Never import values from a `"use client"` module into a server component** — they
  arrive as client-reference proxies (undefined lookups). Shared constants live in plain
  modules like `src/modules/batches/badges.ts`.
- Timestamps are stored UTC; display goes through `fmtDateTime` (`src/lib/dates.ts`).
  Date-only stamps must use `localDateISO`, never `toISOString().slice(0,10)` (IST rollback bug).
- **Masters → Formulas/Workflows edit dialogs**: double-check the Product dropdown
  before saving — picking the wrong product here breaks order creation for every other
  product silently downstream (their dependent selects go empty, see above). Sanity
  check after any Masters edit: `sqlite3 data/urvar.db "select f.name, p.name from
  formulas f join products p on p.id=f.product_id;"` should read sensibly.
- **Site layout / bed positions: never eyeball a rendered PDF image to place beds —
  extract the actual vector coordinates.** `pip3 install pymupdf`, then
  `page.get_drawings()` gives every line's exact PDF-space endpoints grouped by
  stroke color. Solve an affine transform from PDF-space to feet-space using ≥3
  points whose real-world positions you already know (matched by edge-length, e.g.
  a boundary corner where two dimensioned edges meet) via
  `numpy.linalg.lstsq(hstack([P, ones]), Q)`; verify residuals are near zero before
  trusting it. This caught two real bugs an eyeballed reading missed: a bed block
  overflowing 10ft past a diagonal zone-divider line, and the true bed count/shape
  (27 individual beds — 12 in Zone 1 including 4 diagonal ones, 15 in Zone 2 with a
  mix of two lengths) being nothing like the "10 + 15 uniform grid" the verbal spec
  implied. Beds are stored as a general `(x1,y1)-(x2,y2)` centerline + width, not
  `(posX,posY,orientation)` — several are not axis-aligned. Always re-verify bed
  placement with a real point-in-polygon test (not visual inspection) after any
  reposition: see the Python snippet pattern used in commit history around
  `site-geometry.ts`.
- **After schema changes to `beds`/`zones` (or any DROP TABLE), restart the dev
  server** even if you didn't delete the DB file — Drizzle/better-sqlite3 can hold
  stale prepared-statement metadata for the old column set. `drizzle-kit generate`
  also needs an interactive TTY to resolve rename-vs-drop+add ambiguity; in this
  environment, use `drizzle-kit generate --custom` for an empty migration file and
  hand-write the SQL instead of fighting the prompt.
- **SQLite rejects `ALTER TABLE ... ADD COLUMN ... NOT NULL DEFAULT (datetime('now'))`**
  ("Cannot add a column with non-constant default") — that's only a problem for
  NOT NULL columns with a dynamic default; a nullable additive column is fine.
  For the NOT NULL + dynamic-default case, recreate the table instead: `CREATE
  TABLE x_new (...)`, `INSERT INTO x_new SELECT ...`, `DROP TABLE x`, `ALTER TABLE
  x_new RENAME TO x`, then recreate its indexes.
- **Stored timestamps come in two different formats in this app** — JS
  `new Date().toISOString()` (`"...T...Z"`) vs SQLite's `datetime('now')` column
  default (`"YYYY-MM-DD HH:MM:SS"`, no `T`, no `Z`, implicitly UTC). Never
  `Date.parse` either directly — use `parseStoredDate()` / `fmtDateTime()` from
  `src/lib/dates.ts`, which normalize both. A naive `Date.parse(x + "Z")` on the
  SQLite format produces an invalid/unreliable date silently.
- **Verifying "live" / polling features needs two Playwright pages, not one.**
  Open Tab A on the page under test and never touch it again. Drive the state
  change through Tab B (or direct DB writes) exactly like a second real user
  would. Then `await pageA.waitForTimeout(pollIntervalMs + buffer)` with zero
  interaction on Tab A, and assert its DOM changed. If you `reload()` or otherwise
  touch Tab A, you've verified navigation, not polling — pattern used in
  `realtime-verify-2.mjs`.
- **To test a "stale/overdue" flag without a real multi-day wait**, backdate the
  relevant row directly: `sqlite3 data/urvar.db "update <table> set <timestamp col>
  = datetime('now','-2 days') where id=<id>"`, then reload/poll and assert the
  warning appears; record a fresh row and assert it clears.
- **When an action does delete-then-reinsert on a join table to "update" an
  assignment** (e.g. replacing a set of linked rows), check whether any column
  on that table carries meaning tied to *when the row was created* (like an
  `assignedAt`). Delete+reinsert resets it for every row, not just the ones that
  actually changed — diff the old vs. new set and only touch what changed.
- **Sonner toast text lags one action behind when you click-then-immediately-read
  it in a tight Playwright loop** — `page.locator("[data-sonner-toast]").last()`
  can return the *previous* toast because the new one hasn't mounted yet. Don't
  trust toast text as evidence for a multi-step flow; verify the actual outcome
  via `sqlite3` (row values, `audit_log` ordering) instead. This isn't an app bug,
  just a test-harness race — seen repeatedly verifying the Phase 2 QC workflow.
- **A locator like `button:has-text('Adjust')` matches substrings across the
  whole page** — e.g. it matched both the sidebar's "Adjustment" nav trigger and
  a dialog's "Adjust" submit button, and Playwright silently clicked the first
  DOM match (the wrong one), leaving the intended action untested while looking
  like it passed. Scope dialog-submit clicks to
  `[role=dialog] button[type=submit]:has-text('...')`, and scope picker options
  with `.find(o => o.startsWith(exactPrefix))` instead of `.includes()` — a loose
  `.includes()` match against a list of similar option labels (e.g. multiple
  batch numbers) silently selects the first match, not necessarily the one you
  meant, and the mistake produces a passing-looking result instead of an error.
- **After completing/holding/releasing a batch or order in one script run,
  re-derive "which one is fresh" from the DB (`select id, batch_no, qc_status
  from batches`) before writing the next script** — don't assume a specific ID
  or that a button (e.g. "Hold") is still present; state from the previous run
  changes what actions are even available on the page.
- **Two dev servers can be running at once** (a leftover from a previous session
  plus a fresh one) — `lsof -i :3000` may report an *unrelated* app on this
  machine (a different project's "Urvar HR" login page also lives at :3000).
  Confirm with `curl -s http://localhost:PORT/login | grep -o 'id="username"'`
  (this app's login form) before trusting a port, and cross-check with `ps aux
  | grep next-server` / `lsof -i -P -sTCP:LISTEN | grep node` for the actual
  urvar-erp process's port.
- **Masters → Warehouses → per-row "Zone" button opens a dialog with `warehouseId`
  baked in as a hidden field**, not a `<select>`; scope the button click to that
  warehouse's table row (e.g. `page.locator("tr", { has: page.locator("text=<name>")
  }).locator("button:has-text('Zone')")`) rather than picking a warehouse in the
  dialog — there isn't one.
- **To test the QC-dispatch-gate-vs-transfer divergence (transfers aren't
  QC-gated, adjustments still are) without waiting for a real hold**, just
  flip one batch's `qc_status` directly: `sqlite3 data/urvar.db "update batches
  set qc_status='hold' where id=<id>"`. Combined with backdating `expiry_date`
  the same way for the Expiry tab/dashboard checks — both are synthetic test
  data left in `data/urvar.db` after a verify run, harmless in dev but worth
  noting if inspecting the DB afterward looks odd.
- **Two prefixes look alike but hit different tables**: `PO-YYMM-###` is a
  production order (`production_orders.order_no`), `PUR-YYMM-###` is a vendor
  purchase order (`purchase_orders.po_no`) — `src/lib/numbering.ts`'s
  `DOC_NUMBER_TARGETS`. Don't grep for "PO-" expecting only one kind of
  document.
- **The Goods Receipt "Purchase Order" `<select>` only renders at all once
  `openPOLines.length > 0`** — with zero approved/partially-received PO lines
  in the DB (e.g. a bare seed, or every PO still `draft`), `#gr-po` doesn't
  exist in the DOM and a Playwright locator for it will just time out; check
  for its presence rather than assuming it's always there.
- **A `partially_received` PO can never legitimately hit the
  "cancel a PO with receipts" server-side rejection through the UI** — any
  receipt flips status straight from `approved` to `partially_received`, and
  the Cancel button is only rendered for `draft`/`approved`, so the check in
  `cancelPurchaseOrder` (reject if any line's `receivedQty > 0`) is unreachable
  in normal use. That's intentional defense-in-depth, not dead code to "fix" —
  confirm the UI gating (button absent) rather than trying to force the
  action call through the interface.
- **New Order dialog: don't assume a product's own name matches the formula
  linked to it.** `formulas.productId` can point somewhere unexpected (e.g.
  the "Vermicompost Standard" formula is linked to product id 2, "Enriched
  Vermicompost", not product id 1, "Vermicompost" itself) — this drifts as
  the user edits Masters. Check `select id,name,product_id from formulas`
  first and select whichever product actually has an active formula, or the
  `#po-formula` select stays stuck on "No formula for this product" and
  every later step silently has nothing to submit.
- **Forcing a derived "overdue" state without waiting in real time**: for
  anything anchored on a bed's `order_beds.assigned_at` (bed maintenance due
  dates, "days in bed") and not yet backed by its own log row, backdate that
  one column — `sqlite3 data/urvar.db "update order_beds set assigned_at =
  datetime('now','-11 days') where id = <id>"` — rather than trying to
  backdate individual log rows. A task that already has a log entry anchors
  on that entry instead, so this only affects tasks still showing "never
  logged".
- **Reversing a test production order's stock effects**: `stock_balances` is
  a plain running sum of `inventory_transactions` for each
  `(item, warehouse, zone, lot, batch)` key (see `postTransaction` in
  `src/lib/ledger.ts`) — deleting transaction rows directly does *not*
  recompute it. After `DELETE FROM inventory_transactions WHERE ref_id=<id>
  ...`, manually add back the exact deleted quantities to the matching
  `stock_balances` rows (or delete the row outright if it was keyed on a
  `batch_id` you're also deleting, e.g. a `production_output` row's finished-
  goods balance). Check `select id,type,item_id,lot_id,batch_id,qty,ref_type,
  ref_id from inventory_transactions where ref_type='production_order' and
  ref_id=<id>` (plus any `bed_maintenance_log`/batch-linked rows) first to
  get the exact deltas before touching anything.
  action call through the interface.
- **Playwright verification scripts must live inside the repo to `import
  "playwright"`** — Node resolves ESM packages from the script file's own
  path, not the cwd, so a script in the session scratchpad can't see the
  repo's `node_modules`. Copy it to the repo root (`./x.tmp.mjs`), run, and
  delete it after; don't add playwright anywhere else.
- **Never `setPointerCapture` on an SVG that also has clickable children.**
  Capturing on pointerdown retargets the eventual `click` to the capturing
  element, so the child `<g role="button">` handlers silently never fire —
  a Playwright click "succeeds" but selects nothing. The layout map's
  pan/zoom deliberately skips capture for this reason (comment in
  `layout-view.tsx`); the symptom in a test is a detail-panel locator
  timing out after an apparently-successful bed click.
- **Clicking a rotated/diagonal SVG polygon by locator can miss** — Playwright
  aims at the bounding-box centre, which for a thin diagonal bed lies outside
  the polygon. Compute the polygon's centroid from its `points` attribute and
  `page.mouse.click()` there (see the map verification pattern), or drive
  selection through the zone-summary chip buttons instead.
- **Stale CSS survives a dev-server restart** — Turbopack's persistent cache
  (`.next/dev/...`) can keep serving an *old* copy of `globals.css` design
  tokens alongside the new one (the stale `.dark` block can win the cascade,
  so light mode looks right while dark mode shows old colors). If a token
  edit doesn't show up in the browser, don't debug the CSS — check the served
  chunk for duplicate definitions (`curl ... | grep -o -- '--chart-2:[^;]*'`),
  then `rm -rf .next` and restart the dev server.
- **`npm run db:migrate` (drizzle-kit migrate) is broken in this environment** —
  it exits 1 with *no error output* even on a fresh empty DB, and the
  `__drizzle_migrations` ledger never matched the actually-applied files. Do
  not burn time debugging its "no such column" prepare errors: apply new
  migration SQL directly to `data/urvar.db` (split file content on
  `--> statement-breakpoint`, execute statements in order — a 5-line
  better-sqlite3/python script or the sqlite3 CLI), then restart the dev
  server (stale prepared-statement metadata). Fresh-install verification:
  move `data/urvar.db*` aside, replay ALL migration files in order, run
  `npm run db:seed`, inspect, then restore the originals (the running dev
  server keeps its fd on the original inode, so a swap-back needs no
  special handling — restart anyway to be safe).
- **The site map is ~1040px tall at desktop width — coordinates below the
  viewport silently swallow pointer events.** `page.mouse.*` at a y past the
  window height fires nothing (no error, gesture just never completes:
  pointerdown logged, pointerup absent). Before driving clicks/drags on the
  map's southern half (Zone 2 / strip area), `window.scrollTo(0, ~500)` and
  recompute — the feet→client helper must re-read `boundingBox()` after
  scrolling. Symptom: an "Add structure" drag that never opens the panel.
- **Sonner toasts (top-right) intercept clicks on the header buttons under
  them** — after an error toast, a Playwright click on Cancel/Save retries
  forever because the hovering retry-pointer keeps the toast alive. Wait for
  the toast to disappear, `page.keyboard.press("Escape")`-style dismiss, or
  assert the toast text and end the scenario there instead of clicking
  through it.

- **dnd-kit's `useDraggable`/`useDroppable` cause a React hydration-mismatch warning** when
  the component tree they're in is server-rendered (the normal case for any Server Component
  page's client children) — found verifying Phase 3b's pipeline board via a real browser
  console-error check. Fix: render the `DndContext`-wrapped tree only once mounted on the
  client, using `useSyncExternalStore(() => () => {}, () => true, () => false)` for the
  mount flag — not `useEffect(() => setState(true), [])`, which this repo's lint config flags
  as "calling setState synchronously within an effect can trigger cascading renders". See
  `PipelineBoard` in `src/app/(app)/sales/sales-view.tsx`. Likely the same fix will be needed
  for Leaflet/`react-leaflet` (Phase 3c) and `@dnd-kit`'s other planned use (same library).

## Verifying without touching production data (Postgres era)

The live DB is `urvar_erp_dev` (despite the name — it's what `.env`/PM2 serve). To drive
mutations safely, clone it: `CREATE DATABASE urvar_erp_verify`, `npx drizzle-kit push --force`
with `DATABASE_URL` pointed at it, then copy every table's rows with the `pg` client under
`SET session_replication_role = replica` and reset each `id` sequence with `setval`. Run
`next dev -p <free port>` with that `DATABASE_URL` **and `NEXT_DIST_DIR=.next-verify`** (never the
live `.next`). Add a throwaway admin user in the clone (scrypt `salt:hash`, see
`src/lib/password.ts`). `cancel-reversal-verify.mjs` is the reference. Drop the clone afterwards.

**Faster alternative: `pg_dump`/`pg_restore` are on this machine** (`C:\Program Files\PostgreSQL\18\bin`,
also on PATH) — AGENTS.md's older claim that they weren't is wrong, confirmed by running them.
For a full-table clone this is simpler than the push+copy recipe above: `pg_dump -Fc -h localhost
-p 5432 -U <user> -f dump.dump urvar_erp_dev`, then `createdb urvar_erp_verify` (as the same
user) and `pg_restore -h localhost -p 5432 -U <user> -d urvar_erp_verify dump.dump` — this
carries over data, sequences and schema in one step, no manual `setval`/replica-role dance
needed. `scripts/backup-all-db.ps1` (repo root) already does the dump side nightly for all three
databases (`urvar_erp_dev`, `urvar_crm`, `urvar_hr`) into `D:\Backups\<dbname>\`; reusing its
latest `.dump` file is the quickest way to get a fresh clone without re-dumping by hand.

- `next dev`/`next build` with a custom `NEXT_DIST_DIR` rewrites `tsconfig.json` (reformats `lib`,
  adds `<distDir>/types/**` includes) — `git checkout -- tsconfig.json` after.
- A build into a scratch distDir bakes that path into `required-server-files.json`, so it can't
  be renamed into `.next`. Use it only to prove the build passes, then deploy with the normal
  `npx next build` + `npx pm2 restart urvar-erp` back to back.
- Port 3002 is taken on this machine.
- **Port 3010 is also taken — by the live `urvar-voice-agent` PM2 app**, not a leftover dev
  process. `netstat -ano` on 3010 shows a `node.exe` running
  `D:\urvar-crm\node_modules\tsx\dist\preflight...`; its parent is PM2. Killing it (even by
  PID, even repeatedly while hunting for what's holding the port) just makes PM2's supervisor
  respawn it immediately with a new PID each time — happened for real during Phase 3b
  verification, 32 restarts before it was recognized and stopped. Confirm with `npx pm2 list`
  / `pm2 logs <app> --nostream` before touching anything on an unfamiliar port, and always
  pick a scratch port by checking `netstat -ano | grep LISTENING` is empty for it first (3005,
  3011–3015 confirmed free), never reuse 3010/3002/3001/3000/3-whatever-HR-uses blind.
- **If you must kill a stray process found via `netstat`, use `taskkill /PID <x> /F /T`
  (the `/T` kills the whole tree)**, not a bare `/F`. A Node script launched with
  `spawn(..., { shell: true })` has a `cmd.exe` → `npx` → real `node.exe` chain; killing just
  the top PID leaves the actual listener alive, so a retry on the same port reports
  `EADDRINUSE` again with what looks like a fresh PID — easy to misread as "something keeps
  reviving itself" when it's really the same orphaned child the untargeted kill never reached.

## Gotchas found in Releases 2–3

- **Drizzle drops the table name in join-less selects.** `` sql`... WHERE sr.x = ${orderStages.id}` ``
  inside a correlated subquery renders as a bare `"id"` when the outer select has no join, so it
  binds to the *subquery's* table and silently returns 0 / null. Write the column literally
  (`order_stages.id`) in correlated subqueries. Found in `tasks/queries.ts`.
- **Raw `sql` timestamptz values come back as JS `Date`**, not strings, and `parseStoredDate` throws
  on them. Select `extract(epoch FROM ...) * 1000` with `mapWith(Number)` instead.
- **A render error during a server action's refresh is not an HTTP failure.** The 4xx/5xx listener
  stays quiet and the page just keeps its old content. After an action, `page.reload()` and assert
  the new state from a fresh render too.
- **Next's dev error overlay is also `role="dialog"`.** Locate app dialogs with
  `[data-slot=dialog-content]`, not `[role=dialog]`, or "wait for dialog detached" hangs.
- **Base UI warns when an uncontrolled field's `defaultValue` changes while mounted**, e.g. an edit
  dialog still open during the post-save revalidate. Freeze defaults with a lazy `useState` in a
  child component (see `EditOrderFields`, `QtyInput`), and fail verify runs on any console message
  containing "Base UI".
- **Clone in separate steps, never one chained command.** Create the empty `urvar_erp_verify`
  first, confirm it exists, *then* run `drizzle-kit push --force` with `DATABASE_URL` pointed at
  it, then copy rows. `drizzle.config.ts` falls back to whatever `DATABASE_URL` is set, so a
  chained command whose earlier step failed silently can aim `push --force` somewhere you didn't
  mean — guard with `if ($u -notmatch '/urvar_erp_verify') { throw }` before pushing.
- **`datetime-local` inputs** (Release 6 backdate fields) take `fill("YYYY-MM-DDTHH:mm")` fine
  in Playwright; assert `inputValue` afterwards. A native `min`/`max` silently blocks a
  `FormDialog` submit (no toast), so to test the server-side guard strip the attribute first with
  `page.evaluate(...removeAttribute("min"))`. `release6-verify.mjs` is the reference.
- `release2-verify.mjs` / `release3-verify.mjs` need a fresh clone per run (they insert fixed
  document numbers). Stop the dev server before re-cloning, because `DROP DATABASE` fails while it
  holds connections.

## Gotchas found verifying Phase 3e (reminder-cron)

- **This machine's Postgres session timezone is `Asia/Calcutta` (+5:30), and every `crm.*`
  timestamp column is `timestamp without time zone`.** Casting a tz-aware ISO string (one
  with a trailing `Z` or offset) to that column type *drops the offset and keeps the literal
  digits* — `'2026-12-11T16:17:00.000Z'::timestamp` becomes `2026-12-11 16:17:00`, not a
  local-time conversion. This repo's own convention (confirmed in `modules/sales/actions.ts`,
  which always writes `new Date(x).toISOString()` into these columns) is therefore to treat
  the column as holding **literal UTC digits with no timezone marker** — the same thing
  Prisma/CRM already does. A test fixture written with raw SQL `now() - interval 'N hours'`
  instead silently stores *local* wall-clock digits (session tz applied when the `timestamptz`
  from `now()` casts down to `timestamp`), which are ~5.5 hours ahead of the UTC digits the
  app's own `new Date().toISOString()` comparisons expect — the fixture doesn't error, it just
  silently fails to ever match (or matches when it shouldn't). Always generate fixture
  timestamps in Node (`node -e "console.log(new Date(Date.now()-N).toISOString())"`) and pass
  that literal string into the `UPDATE`/`INSERT`, never raw-SQL `now()` arithmetic, for any
  `crm.*` table.
- **An unordered `.limit(100)` sweep query over a real backlog returns an arbitrary 100, not
  "the most relevant 100."** Verifying the stale-lead escalation found 337 real leads in the
  live data already past the 72-hour admin threshold (CRM-era leads nobody ever called) — a
  single deliberately-backdated test lead a few hours past threshold didn't appear among the
  first run's 93 escalated leads at all, lost among the real backlog with no `ORDER BY` to
  make selection deterministic. Fixed by adding `orderBy(asc(...))` (oldest-first) to every
  capped sweep query in `reminder-cron.ts`. The lesson for *testing* such a query: don't assume
  "a few hours past the threshold" makes a fixture row distinguishable — with a real backlog
  spanning months, make it unambiguously extreme (e.g. `createdAt = '2020-01-01'`) so it's
  guaranteed to sort first regardless of what else is in the clone.
- Reminder-cron rows (`crm.FollowUp`/`crm.Task`/`crm.Quotation`/`crm.Lead`) can be exercised
  directly without going through `next dev` at all: `DATABASE_URL=<scratch> npx tsx
  <scratchpad-script importing runReminderSweep via a file:// URL>`. A relative import from a
  scratchpad `.mts` file fails (`ERR_UNSUPPORTED_ESM_URL_SCHEME`) — use an explicit
  `file:///D:/Urvar-ERP/src/lib/...` specifier instead of a bare Windows path.

## Gotchas found verifying Phase 4a (accounting ledger core)

- **A standing `urvar_erp_test` database now exists** (a `pg_dump`/`pg_restore` clone of the
  live `urvar_erp_dev`, with migration 0004 and `scripts/phase3a-migrate-users.mjs` already
  applied), with `.env.test` (gitignored) pointing `DATABASE_URL` at it. `npm test` /
  `npm run test:watch` (vitest, scoped to accounting per AGENTS.md's Test Expectations
  exception) always run against this clone — `tests/setup.ts` loads `.env.test` first (dotenv
  never overrides an already-set var, so `.env.test`'s `DATABASE_URL` wins over `.env`'s) and
  refuses outright if `DATABASE_URL`'s database name is `urvar_erp_dev`. Unlike the disposable
  `urvar_erp_verify_*` clones used for one-off feature verification, this one is meant to
  persist and be reused across sessions and across `npm test` runs — don't drop it; re-clone
  it from a fresh `pg_dump` of live data only when it's gone noticeably stale (the vitest
  integration tests run inside a transaction that's always rolled back, so normal test runs
  never dirty it; a Playwright UI verify run against it should stay read-only for the same
  reason — see `phase4a-accounting-verify.mjs`, which deliberately never submits the "New
  Journal Entry" form so this database stays a clean, reusable fixture).
- **A Postgres `timestamp without time zone` column comes back from Drizzle (mode: "string")
  as Postgres's own space-separated text** — `"2026-03-31 18:30:00"`, no `T`, no `Z`. Passing
  that string straight into `new Date(...)` is parsed by V8 as **local** time (non-ISO,
  implementation-defined), not UTC. On this machine (IST, UTC+5:30) that silently shifted a
  computed test date backwards by 5.5 hours, landing it *before* the real period boundary and
  failing every posting test in a 13-test cascade with "no financial period covers" that exact
  date — even though the date came directly from that period's own `startDate`. Found and
  fixed in `tests/helpers/db.ts`'s `openPeriodDate()`: parse the string as UTC explicitly
  (`` `${str.replace(" ", "T")}Z` ``) so the round-trip through `.toISOString()` reproduces the
  exact same literal digits Postgres's own string-literal comparison in
  `lib/accounting/posting.ts`'s `findCoveringPeriod()` uses, then nudge a full day forward to
  sit in the period's interior, clear of any boundary. This is the same family of bug as the
  Phase 3e `reminder-cron` timezone gotcha above, but the opposite direction (there, raw SQL
  `now()` picked up session-local digits instead of UTC digits; here, a column's own UTC-digit
  text got mis-parsed as local) — the lesson both times is the same: never let a bare
  `new Date(someStringFromPostgres)` cross the UTC/local boundary unexamined.
- **Finding the financial period that covers a specific date needs a date-range query, not
  "grab any row with the right status."** A test that closes "an OPEN period" by picking the
  first unordered match, then expects posting into an unrelated date to fail, can close the
  *wrong* period out of 12 real OPEN ones and let the posting through — looks like a posting-
  service bug but is a test bug. Query `WHERE startDate <= date AND endDate >= date` for the
  specific period under test, same as the posting service itself does.
- **An account's seeded name is not its current real name.** `chart-of-accounts.ts`'s
  `CHART_OF_ACCOUNTS` is seed-time reference data; the live chart has already been edited by
  an accountant in at least one place (code `1110` is seeded as "Cash on Hand" but the real
  live row is named "Petty Cash") — `renameLedgerAccount()`'s own docstring says names may be
  edited, and this is a real example, not a test artifact. Don't assert on an account's name
  matching the seed file; assert on its `code`, which is the stable identity.

## Gotchas found verifying Phase 4b (sales invoicing, receipts, credit notes)

- **Production's `users` table does not actually have `crm_user_id` yet.** Migration
  `0004_phase3a_user_identity.sql` and `scripts/phase3a-migrate-users.mjs` were built and
  verified in Phase 3a's rehearsal, but — confirmed by cloning live `urvar_erp_dev` directly
  with `pg_dump`/`pg_restore` — the live database never actually had either applied. Any scratch
  clone taken this way needs both re-applied by hand before anything that calls
  `requireAccountingIdentity()` (every Phase 4b Server Action) can work, because that function
  throws if `user.crmUserId` is null. Apply `0004` by splitting on `--> statement-breakpoint` and
  executing directly (per AGENTS.md's standing migration-application rule), then run
  `scripts/phase3a-migrate-users.mjs` with `DATABASE_URL` overridden to the scratch DB's
  connection string (never edit `.env` — dotenv won't override an already-set env var, so
  `DATABASE_URL=<scratch> node scripts/phase3a-migrate-users.mjs` is enough). This is the same
  family of lesson as the `crm."Product".productId` bug found porting the Phase 4b test suite:
  a script being written and rehearsed is not evidence it was ever run against production —
  check by querying the live schema directly, don't infer from a commit message or a roadmap
  phase being marked "done."
  Separately, `crm_user_id` is `UNIQUE` on `users` — don't try to invent a brand-new throwaway
  admin row for a verify script; it needs a crm.User id nothing else already claims. Simpler and
  safer: reuse one of the five already-migrated admin accounts and just overwrite its
  `password_hash` in the scratch clone to a known test password.
- **A mutation-heavy verify run needs a disposable clone, not the persistent `urvar_erp_test`
  fixture.** `phase4a-accounting-verify.mjs` was deliberately read-only specifically so it could
  reuse that standing fixture DB; the moment a verify script actually submits a form (this one
  creates invoices, records receipts, posts and cancels credit notes), it needs its own
  throwaway clone (`urvar_erp_verify_phase4b` here) that gets dropped afterward — don't let a
  mutating script anywhere near the shared fixture.
- **`batches` is genuinely empty in production right now** (confirmed: 0 rows) — there's no real
  batch history to attach a `batch_dispatches` fixture row to for testing the invoice page's
  loose text-match link. Building one from scratch means the *whole* FK chain: `batches.orderId`
  is a FK to `production_orders` (a completely different "order" from the CRM sales order this
  invoice came from — same word, two unrelated tables), which itself needs `product_id`,
  `formula_id`, `template_id`, `warehouse_id`, `supervisor_id`, all NOT NULL. The masters tables
  those point to (`products`, `formulas`, `workflow_templates`, `warehouses`) ARE seeded even
  with zero production history, so build the chain from whatever already exists there rather
  than trying to insert new masters rows too.
- **`DialogTrigger render={<Button .../>}` should NOT also get `nativeButton={false}`.** Every
  existing hand-built dialog in this repo that sets `nativeButton={false}` wraps a genuinely
  non-native render target — `<span>{trigger}</span>` (`PODialog`, `FormulaDialog`,
  `WorkflowDialog`, `FormDialog`) or an `<a>`/`<Link>` (export buttons, `journal/new`'s link-
  button) — because `Button` itself (`src/components/ui/button.tsx`) already renders a real
  `<button>` via Base UI's `ButtonPrimitive` when given no `render` prop of its own. Two Phase 4b
  dialogs (`CreateCreditNoteDialog`/`RecordReceiptDialog` in
  `accounting/invoices/[id]/invoice-detail-actions.tsx`) passed `<Button/>` straight into
  `DialogTrigger`'s `render` *and* claimed `nativeButton={false}` — Base UI logs "A component
  that acts as a button expected a non-&lt;button&gt; because the `nativeButton` prop is false.
  Rendering a &lt;button&gt;" on every page load, a real bug this verify run's console-error
  check caught (AGENTS.md: fail any run on a console message mentioning "Base UI"). Fix: drop
  `nativeButton={false}` entirely when the render target is already a native `Button` — it's
  only needed when swapping in something that isn't.
- **`next dev -p <port>` with `NEXT_DIST_DIR` rewrites `tsconfig.json` on first boot, every
  time** (not just once per project) — `git checkout -- tsconfig.json` after every scratch
  verify run, same as the existing Postgres-era note above says, just worth repeating since it's
  easy to forget mid-cleanup and commit the rewritten version by accident.

## Gotchas found verifying Phase 4c (purchase-side accounting, supplier/vendor merge)

- **A real bug, not a test artifact: the Phase 4c build ported `postPurchaseInvoice()`'s
  refusal to post without a vendor state, but never ported CRM's matching fix for it.** CRM's
  original (`purchases/[invoiceId]/set-supplier-state-form.tsx` + `setSupplierStateAction`) is
  explicitly "the one gap that blocks posting... this fills the single field
  `postPurchaseInvoice()` actually needs... rather than building a full supplier CRUD screen for
  one field" — and there is genuinely no other way to set a vendor's `state` anywhere in this
  app (confirmed: no `state`/`code` field on the Masters vendor edit dialog, no other UI touches
  `vendors.state` at all). Without it, `resolveSupplier()`'s brand-new vendor (created with no
  `state`, correctly never guessed) could **never** be posted through the UI — every purchase
  invoice captured for a new supplier would be permanently stuck DRAFT. Fixed by porting the
  equivalent: `setVendorStateAction` in `modules/accounting/actions.ts`, a plain-text `Input`
  (this repo's own convention for state capture — see `customers-view.tsx`'s `state` field,
  free text, not a dropdown like CRM's `STATES` select) in a new `SetVendorStateForm` in
  `purchase-invoice-detail-actions.tsx`, shown on the DRAFT invoice detail page exactly when
  `isDraft && !vendorState`, which also hides the Post button until it's filled in. Required
  adding `vendorState` to `getPurchaseInvoiceDetail`'s query (a `leftJoin` onto `vendors` that
  wasn't there before). This is the kind of gap a pure code-review catches by reading the lib
  layer (the refusal path looks intentional and correct in isolation) but only a real
  browser-driven run surfaces, because the failure is "there's no button to recover from this,"
  not a thrown exception anywhere.
- **Clone recipe when `pg_dump`/`createdb`/`dropdb` need a password and the Bash tool's auto-mode
  classifier flags writing a DB password to a file or printing it (even to extract it for
  `PGPASSWORD`)**: spawn the Postgres binaries from a small Node script that reads
  `DATABASE_URL` via `dotenv` and passes `PGPASSWORD` only through the **child process's own
  env** (`spawnSync(bin, args, { env: { PGPASSWORD, PATH } })`) — the password never appears in
  a shell command string, a file, or stdout. Same approach for applying a migration file or
  running a `DATABASE_URL`-sensitive script (`phase3a-migrate-users.mjs`, `phase4c-link-
  suppliers.mjs`) against a scratch clone: wrap the whole thing in one `node -e` that overrides
  `process.env.DATABASE_URL` in-memory before `execSync`-ing the target script with that env —
  never write a modified `DATABASE_URL` to `.env` or any file, and never echo it (redact the
  password with `.replace(/:[^:@]*@/, ':***@')` if you need to sanity-check the host/port/dbname).
- **A freshly-created vendor's `vendors.state`/`code` are genuinely `NULL`, not `''`** (this
  repo's own "unknown vs zero, never guessed" rule) — unlike `gstin`/`email` on the pre-existing
  4 vendors, which use `''` for "not on file." Don't assert `=== ''` when checking an unset
  vendor field added by Phase 4c; assert `== null`.
- **The Purchase Invoice capture form's line-item row and header fields have no stable
  `id`/`data-testid`** — the form uses repeated `<Label>`/`<Input>` siblings inside
  `div.space-y-2` wrappers with no `name` or `htmlFor`/`id` pairing. A `fillByLabel(text, value)`
  helper (`page.locator("div.space-y-2", { has: page.locator('label:text-is("...")') })
  .locator("input, textarea").first()`) is the reliable way to target a specific field by its
  visible label text, same shape as scoping a dialog button to `[data-slot=dialog-content]`
  elsewhere in this file.
- **The capture form (`purchase-invoice-form.tsx`) doesn't expose `purchaseOrderId`/`lotId`
  fields at all**, even though `createPurchaseInvoiceAction`'s Zod schema and the underlying
  `createPurchaseInvoice()` lib function both already accept them — the roadmap's "let a
  purchase invoice reference the PO / goods receipt that produced it" is only half-wired into
  the UI. Tested the display side (the detail page's "From PO .../From goods receipt ..."
  backlinks, and the Procurement PO dialog's read-only cross-link) by setting
  `crm."PurchaseInvoice".purchaseOrderId` directly via SQL after capture, which is a legitimate
  way to populate test data for an UI gap but doesn't prove a user could ever set this
  themselves through the capture form. Flagged as a real, scoped gap for a future small
  follow-up (not blocking — every other Phase 4c flow works without it), not silently skipped.

## Gotchas found verifying Phase 4d (expenses, other income, bank accounts, cheques)

- **A real, pre-existing bug predating Phase 4d, caught only because this run was the first to
  actually pick a SECOND account out of a bank-account picker**: `getDepositAccountOptions()`
  (`modules/accounting/queries.ts`, live since Phase 4b) and `getUnlinkedBankLedgers()` (added
  this phase) both built their "is this a child of 1120 Bank Accounts" parent lookup from a
  query that had ALREADY filtered to `isPostable = true AND isActive = true` — but 1120 "Bank
  Accounts" is itself a non-postable grouping account, so it was never in that filtered set, so
  every child's `byId.get(parentId)?.code === "1120"` check silently failed and both functions
  always returned nothing but Cash on Hand (or, for `getUnlinkedBankLedgers`, literally always
  `[]`). Every prior phase's receipt/payment verify script only ever used the *first* (default)
  option from this picker, so the bug was invisible until this phase's cash/bank TRANSFER test
  tried to pick a second, different bank account and the `<select>` had no second option to
  pick. Fixed by building the parent-lookup map from an UNFILTERED query and applying the
  postable/active filter only to the candidate list afterward — the same shape bug, same fix, in
  both functions. Lesson: a query that filters rows before using them to resolve a *parent*
  relationship will silently exclude any parent that doesn't itself pass that filter — common
  whenever a grouping/non-postable node is the very thing being matched against.
- **A loose `button:has-text("Cancel")` on the Sales Invoice detail page matches the unrelated
  "Cancel Invoice" button, not a receipt's own Cancel.** A receipt's `CancelReceiptButton` only
  renders on the dedicated `/accounting/receipts` list page (scoped to its own table row), not
  on the invoice detail page at all — this repo's receipts and invoices are cancelled from two
  different screens. Scope to the receipt's own row on `/accounting/receipts` instead of
  `.first()`-ing a substring match on an unrelated page.
- **The cheque-hold retrofit's real contract (confirmed against `cheques.test.ts`, not
  guessable from `schema.prisma` alone): a CHEQUE receipt/payment only opens a `crm.Cheque` row
  when the caller's `depositAccountId`/`paymentAccountId` is literally the
  `UNDEPOSITED_CHEQUES`/`UNWITHDRAWN_CHEQUES` holding account** — picking that account with any
  other method is refused, and picking a REAL bank account with method CHEQUE opens no Cheque
  row at all (posts straight through, same as cash). The receipt/invoice capture dialogs' own
  deposit/payment-account pickers (`getDepositAccountOptions`/`getPaymentAccountOptions`) never
  included the holding accounts — a second real gap this phase closed with two new query
  functions (`getReceiptDepositAccountOptions`/`getSupplierPaymentAccountOptions`) that add
  exactly the one holding account onto the existing list, scoped to the receipt/payment dialogs
  only (expenses/other-income/cash-bank keep the plain list — they have no cheque-hold logic).
- **`BANK_ADJ_INCREASE`/`BANK_ADJ_DECREASE`'s account picker in the Cash/Bank dialog still
  defaults to whatever `accounts[0]` is (alphabetically Cash on Hand, 1110)**, even though
  `createCashBankTransaction`'s `assertBankLedger` requires a real bank ledger under 1120 and
  correctly refuses Petty Cash server-side. Not a correctness bug (the refusal works), but a UI
  polish gap: a user who doesn't change the pre-selected account for these two types gets a
  confusing silent-looking failure (dialog just stays open) rather than a picker that only ever
  offers valid accounts. Select the right account explicitly when testing this type rather than
  trusting the default.
- **Two `button:has-text(...)` selector collisions this phase, both the same root cause as the
  Phase 4b/4c "loose substring match" gotcha**: (1) `Import Statement`'s `DialogTrigger` button
  and the dialog's own `Import` submit button both match `button:has-text("Import")` — Playwright
  picks the trigger (already open, `aria-expanded="true"`) and the click is swallowed by the
  still-open overlay. Scope the submit click to `[data-slot=dialog-content] button:has-text(...)`.
  (2) Logging in as a second user mid-script needs `page.context().clearCookies()` before
  revisiting `/login` — otherwise the already-authenticated session just redirects away from
  `/login` before `#username` ever renders, and `page.fill("#username", ...)` times out.
- **Production's `urvar_erp_dev` has never had BankAccount/Cheque/BankStatementLine/
  CashBankTransaction rows at all (confirmed 0 rows across all 8 new tables, 2026-12-12), and
  exactly two real bank ledgers exist under 1120** (`1121` Bank - Current Account, `1122` Bank -
  Flipkart Settlement) — a clean slate unlike Phase 4c's Supplier/PurchaseInvoice. This makes
  the "link to an EXISTING ledger, no opening entry" test straightforward (both 1121/1122 start
  unlinked in a fresh clone) but means re-running this phase's verify script twice against the
  SAME scratch clone without re-cloning will exhaust both and the test needs a fresh clone again
  — same "mutation-heavy verify needs its own disposable clone, re-taken per run if you retry"
  lesson as Phase 4b/4c, just worth restating because this phase's fixture pool (2 ledgers) is
  smaller than usual.

## Gotchas found verifying Phase 4e (loans, fixed assets, depreciation, stock valuation)

- **A real, pre-existing bug caught immediately by the first "create a fixed asset" attempt**:
  `getFixedAssetCategoryAccounts()` (`modules/accounting/queries.ts`) filtered for accounts whose
  PARENT's code is `1210`/`1220`/`1230` — but direct introspection shows those three codes are
  themselves the real, already-postable, leaf category accounts (Plant & Machinery, Furniture &
  Fixtures, Vehicles), with no children of their own. The picker therefore always returned an
  empty list, and the category `<select>` silently fell back to `""`, producing a client-side
  "Choose an asset category" refusal on every attempt. Fixed by also including the three codes
  directly (`categoryCodes.has(a.code)`), kept alongside the children check for forward
  compatibility if a site later adds real subcategories under them. Same root-cause shape as
  Phase 4d's "a filter excludes the very parent/target node it's checking against" bug — worth
  treating as a recurring pattern in this codebase whenever a fixed, well-known ledger code is
  both a grouping candidate AND a leaf the business actually posts to.
- **A second real bug, in the brand-new `onHandQuantities()`** (`lib/accounting/stock-valuation.ts`):
  a `crm.Product` correctly linked to an ERP finished-good item, but whose item has literally zero
  `stock_balances` rows (no inventory transaction has ever touched it — true of every one of
  production's 4 linked SKUs, confirmed directly), was being treated as "not linked" rather than
  "linked, quantity zero" — `onHandQtyByItem`'s `GROUP BY` produces no row at all for an item with
  no stock_balances rows, and the original code only wrote a map entry when that lookup returned
  something. The UI then told the user the product "isn't linked to an ERP item yet" even though
  it demonstrably was, forcing a manual quantity for no good reason. Fixed by defaulting to `0`
  whenever the finished-good item itself resolves, reserving "absent from the map" for a
  `crm.Product` with no linked item at all. **To exercise the real auto-quantity path at all**,
  the verify script had to insert one `stock_balances` row directly (`item_id=13, qty=250`) into
  the scratch clone first — every one of production's 4 linked SKUs starts at genuinely zero
  stock, so a fresh scratch clone's happy-path test needs a seeded row or it only ever proves the
  zero case.
- **This scratch clone's `crm.Product` table has exactly 4 rows, all 4 already linked to an ERP
  item** (same 4 SKUs Phase 3a's link script matched) — there is no unlinked product to test the
  "manual quantity required" refusal against through the real UI on a plain clone. That path is
  still covered by the ported `stock-valuation.test.ts` (manual qty/cost fallback cases); treat it
  as informational-skip in a browser run unless you first insert a throwaway unlinked
  `crm.Product` row by hand.
- **Posting a stock valuation whose total value is exactly ₹0.00 is correctly refused** by
  `postJournalEntry`'s own "exactly one of debit or credit must be non-zero" invariant — not a bug,
  but a real trap for a verify script: a line with quantity 0 (the common case before the seeded
  stock_balances row above) times any unit cost is still 0, and the resulting entry has nothing to
  post. Give the auto-quantity test scenario a nonzero on-hand quantity, not just a nonzero cost.
- **A `DialogTrigger`'s own label is very often a substring of (or identical to) its dialog's
  submit button** this phase — `"Dispose"` trigger / `"Dispose"` submit, `"Record Repayment"` /
  `"Record Fee / Charge"` / `"Record Top-up"` triggers all contain or collide with the shared
  `"Record"` submit text, and `"Post Depreciation"` contains `"Post"`. Playwright's `has-text` is
  substring matching and resolves to the first DOM match, which is the already-open trigger, not
  the dialog's submit button — the same root cause as Phase 4d's `"Import"` collision, just with
  far more instances this phase. Scope every submit click to `[data-slot=dialog-content]
  button:has-text(...)`; leave the opening click as a bare `page.click()` since the dialog isn't
  open yet at that point and there is nothing to scope to. A plain, non-dialog action button (e.g.
  `PostValuationButton`'s "Post" on the stock-valuation detail page) must stay a bare `page.click()`
  — wrapping it in the dialog-scoped helper finds no dialog and hangs.
- **Windows-specific: capturing a background `next dev`'s stdout for debugging needs the
  redirection done by the real child process, not Node's own `spawn(..., { stdio: [...] })` file
  descriptors**, when the command is `npx` wrapped in `shell: true` — the log file silently stayed
  empty even though the server was demonstrably up and serving. Using the Bash tool's own
  `run_in_background` (which captures the real child's stdout/stderr through its own pipe, not a
  Windows `cmd.exe`/`npx.cmd` indirection) worked immediately and surfaced the real Postgres error
  (a missing `vendors.state` column) in seconds. Prefer that over a hand-rolled `spawn` + log-file
  redirect on this machine.
- **A scratch clone needs migrations 0004 AND every documentation-only migration since
  (0006/0007/0008) applied by hand before the app will even render `/dashboard`** — 0006 adds
  real new columns (`vendors.state`/`code`) that Phase 4c's `getVendors()` query (used by the
  Dashboard page, not just accounting) already assumes exist; skipping it doesn't fail quietly,
  it 500s the whole dashboard with "column `state` does not exist" the moment any user logs in,
  which looks like a broken login rather than a missing migration. Apply 0004 through the latest
  numbered migration file every time, not just the ones whose own phase you're verifying.

## Gotchas from dashboard Release 2

- `dotenv` v17 prints an "injected env" tip to stdout. When building `DATABASE_URL` for the scratch
  server with `node -e "require('dotenv').config()..."` inside `$(...)`, pass `{ quiet: true }` or the tip is
  prepended to the URL and every query dies with `getaddrinfo ENOTFOUND base` (login returns 500).
- Never wait on `networkidle` against `next dev` — HMR/polling keeps it from settling. Wait for a
  selector (`main h2`) instead, and for `[role=status][aria-label="Loading section"]` to disappear.
- `pg_stat_user_tables` counters are flushed lazily (up to ~10s idle). A "no queries touched table X"
  check needs a ~12s settle, plus a positive control (a page that does read X) to prove the measure works.
- The Plivo softphone SDK logs `[ERROR] ... Failed to fetch` on every admin page in a scratch
  environment; filter `PlivoSDK` out of console-error assertions.
- Seeding verify rows: make the script idempotent (delete its own `R2-TEST-*` rows first) — a failed
  run otherwise leaves them behind and the next run hits unique `batch_no`.

## Gotchas found verifying HR redesign Release 1 (instalment payments)

- **`DialogTrigger render={<span>{trigger}</span>} nativeButton={false}` (the FormDialog/PODialog
  pattern) puts a `role="button"` span around the real `<button>`**, so
  `row.getByRole("button", { name: "Pay balance" })` is a strict-mode violation (2 matches). Target
  the native element: `row.locator("button", { hasText: "Pay balance" })`, or by aria-label
  `button[aria-label^="Void payment of 519 "]`. `hr-release1-verify.mjs` is the reference.
- **PlivoSDK logs `[ERROR] LOGIN | Error in getting token…` to the console on every page in
  headless Chrome** (app-shell calling bar). Exclude `PlivoSDK` when failing a run on console
  errors; still fail on "Base UI".
- **`npm run lint` lints `.next-verify/` while it exists** (~1800 errors from generated chunks).
  Delete `.next-verify` after the verify run before judging lint.
- **Run every clone-targeted script with the clone `DATABASE_URL` injected in the child env —
  never a bare `node scripts/x.mjs`.** A stray bare run hits live `urvar_erp_dev`. The HR backfill
  survived it only because live lacked the new table (the INSERT failed inside its transaction).
- HR clone recipe (dump → restore → apply 0013 → backfill → `verifybot` admin, password only in
  child env) lived in a scratchpad `hr-clone.mjs`; copy its shape for the next HR release.

## Gotchas found verifying HR redesign Release 2 (salary advances)

- **A migration header comment must not contain the literal breakpoint token** (the arrow-prefixed
  "statement-breakpoint" marker): the apply-by-hand split on it cuts the comment in half and the
  first "statement" becomes garbage (`CREATE TABLE IF NOT EXISTS ""` syntax error).
- **Payments page has two tables containing the employee name** (Salary advances card and Payroll
  sheet). Scope row locators to the card: `[data-slot=card]` filtered by its heading text, then `tr`.
- **Base UI "uncontrolled default value changed" console warning** when a dialog's `defaultValue`
  Input/Textarea is reused for another record: give it a `key` tied to the value. Fail runs on
  "Base UI" messages (see above) so this surfaces.
- **Oversized-advance refusal is checked twice**: the UI disables submit, so to test the server
  guard remove the `disabled` attribute in the page and click. `hr-release2-verify.mjs` is the reference.
- After a run: drop the clone, kill port 3011, `rm -rf .next-verify`, and
  `git checkout -- tsconfig.json` (next dev rewrites it).

## Gotchas found verifying HR redesign Release 3 (reports)

- **Column headers concatenate their sub-labels in `textContent`** ("SLquota 12"), so derive a
  leave code with a `^(SL|ML|…)` match, not `split(" ")`. `hr-release3-verify.mjs` is the reference.
- **Check "not employed" cells against a month wholly before the newest join date** — the newest
  employee often joined on the 1st, which leaves no partial month to test.
- **Print layout is testable without printing**: `page.emulateMedia({ media: "print" })` then read
  `getComputedStyle(el).display` / `.getPropertyValue("page")`.
- **Export routes**: use `ctx.request.get` (shares the login cookie) and parse with ExcelJS;
  an anonymous context gets 403, not a redirect. Exclude `/api/hr/export` from the 4xx/5xx watcher
  because the script deliberately requests bad reports.

## Gotchas found verifying HR redesign Release 4 (attendance / leaves / exits)

- **Every dialog trigger is a `<span role="button">` wrapping the real `<button>`**, so
  `getByRole("button", { name })` hits two elements (strict-mode violation). Use
  `locator("button", { hasText })` or `locator('button[aria-label="…"]')`.
- **FormDialog + `defaultValue` + a refresh after save** makes Base UI log "changing the default value
  state of an uncontrolled FieldControl" (dev-only, but the verify scripts fail on it). Wrap the form
  fields in `<Fragment key={…saved values…}>` so they remount (see `EmployeeDialog`, `HolidayDialog`).
- **Editing a leave that you saved with "Save anyway" shows the overlap warning again** — tick the box
  again or the server refuses the edit.
- **Make the day deterministic first**: the clone is a copy of live, so delete today's attendance rows
  and any leave in the test window before counting "unmarked". `hr-release4-verify.mjs` is the reference.
- **A recorded month shows its frozen snapshot on the payroll sheet** (gross stays full) with a
  "now calculates ₹…" hint for the live figure — assert the "Prorated · N/M days" line, not the gross.

## Gotchas found verifying HR redesign Release 5 (payroll posts to Accounting)

- **The verify admin needs an accounting identity.** `users.crm_user_id` is UNIQUE, so `verifybot`
  can't copy another user's id — on the clone, null the donor's link first, then give it to verifybot
  (`hr-clone.mjs` does this). Without it every payroll write is refused ("not linked to an Accounting user").
- **pg returns `timestamp without time zone` as a JS Date in local time** — compare entry dates with
  `entry_date::text`, never `String(row.entry_date)`.
- **Target the exact month cell**, not `hasText: "2026-06"`: an older row's due date can contain the
  same substring and Pay balance then lands on the wrong salary record. Use
  `getByRole("cell", { name: month, exact: true })`.
- **Pick the month dynamically**: recent months are usually fully recorded on the clone, so
  `hr-release5-verify.mjs` walks back until it finds an employee-month with attendance and no salary.
- Refusal checks (date outside any period, no accounting user) assert the toast text AND that no
  instalment/advance/journal row was left behind; pre-R5 rows (null `journal_entry_id`) must still void.
