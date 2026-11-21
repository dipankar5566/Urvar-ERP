"use client";

// Client-side view of the signed-in user's role, for hiding buttons the user
// can't use. Provided once by AppShell. Never the enforcement — every server
// action re-checks with requireCapability()/requireAdmin().

import { createContext, useContext } from "react";
import { can, type Capability, type Role } from "@/lib/permissions";

const RoleContext = createContext<Role>("viewer");

export function PermissionsProvider({ role, children }: { role: Role; children: React.ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

export function useCan(capability: Capability): boolean {
  return can(useContext(RoleContext), capability);
}

export function useRole(): Role {
  return useContext(RoleContext);
}
