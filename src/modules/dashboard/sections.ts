// Which dashboard sections each role sees, in display order. The page renders
// only these and each section re-checks canSee() — data for a section the role
// can't see is never queried.

import type { Role } from "@/lib/permissions";

export type Section =
  | "alerts"
  | "sales"
  | "finance"
  | "production"
  | "quality"
  | "inventory"
  | "procurement"
  | "hr";

const BY_ROLE: Record<Role, readonly Section[]> = {
  admin: ["alerts", "sales", "finance", "production", "quality", "inventory", "procurement", "hr"],
  supervisor: ["alerts", "production", "quality", "inventory"],
  qc: ["alerts", "quality", "production", "inventory"],
  store: ["alerts", "inventory", "procurement", "production"],
  // Read-only: the operations pages a viewer can already open today, nothing more.
  viewer: ["production", "quality", "inventory"],
};

export function visibleSections(role: Role): readonly Section[] {
  return BY_ROLE[role] ?? [];
}

export function canSee(role: Role, section: Section): boolean {
  return visibleSections(role).includes(section);
}
