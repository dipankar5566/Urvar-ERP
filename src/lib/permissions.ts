// Role → capability map. Plain module (no "use client", no server-only
// imports) so server actions, server pages and client components all share
// one source of truth. Server actions enforce it via requireCapability()
// (src/lib/session.ts); the UI uses useCan() (src/components/permissions.tsx)
// only to hide buttons — hiding is a convenience, never the enforcement.
//
// Admin-only actions (stock adjustments, voiding receipts, PO approve /
// cancel / close, masters, layout editing) stay on requireAdmin() and are
// not capabilities here.

export const ROLES = ["admin", "supervisor", "qc", "store", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin",
  supervisor: "Supervisor",
  qc: "QC / Lab",
  store: "Store",
  viewer: "Viewer (read-only)",
};

export type Capability =
  | "production" // orders, stages, readings, materials, bed assignment, production requests
  | "beds" // bed maintenance log
  | "quality" // lot inspection, batch testing, release / hold / retest, CAPA
  | "receiving" // goods receipt, receive whole PO
  | "transfer" // warehouse transfers
  | "purchasing" // create / edit draft purchase orders
  | "dispatch" // dispatch released batches
  | "hr" // employees, attendance, leave, payroll (unification roadmap Phase 1) — admin-only:
  // HR data includes salary and encrypted PII (Aadhaar/PAN/bank account), never shown to a
  // role that couldn't see it before this module existed.
  | "sales" // leads, pipeline, follow-ups, tasks (unification roadmap Phase 3) — admin-only,
  // per the plan: CRM's own RBAC (territory-scoped SALES_EXECUTIVE/MANAGER/etc.) is dropped
  // on migration, so every CRM-origin feature in ERP is admin-only, same as hr.
  | "accounts"; // chart of accounts, journal, financial periods, tax rates (unification
  // roadmap Phase 4) — admin-only, same reasoning as sales/hr: CRM's own accounting RBAC
  // (read/write/approve scopes per role) is dropped, every ERP admin gets full access.

const GRANTS: Record<Role, readonly Capability[]> = {
  admin: ["production", "beds", "quality", "receiving", "transfer", "purchasing", "dispatch", "hr", "sales", "accounts"],
  supervisor: ["production", "beds"],
  qc: ["quality"],
  store: ["receiving", "transfer", "purchasing", "dispatch"],
  viewer: [],
};

export function can(role: Role, capability: Capability): boolean {
  return GRANTS[role]?.includes(capability) ?? false;
}
