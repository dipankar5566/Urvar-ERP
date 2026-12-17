"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  Factory,
  LayoutDashboard,
  Map,
  Boxes,
  Layers,
  Settings2,
  LogOut,
  Menu,
  Moon,
  Sun,
  ShieldCheck,
  Truck,
  Inbox,
  ListChecks,
  KeyRound,
  Users,
  Briefcase,
  Contact2,
  FileText,
  ShoppingCart,
  Navigation,
  Phone,
  BarChart3,
  Calculator,
  BookText,
  CalendarRange,
  Percent,
  Receipt,
  Wallet,
  FileMinus2,
  FileStack,
  Banknote,
  ReceiptText,
  PiggyBank,
  Landmark,
  Scroll,
  ArrowLeftRight,
  HandCoins,
  Building2,
  ClipboardList,
  FileBarChart,
} from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { logout, changeOwnPassword } from "@/modules/auth/actions";
import { PermissionsProvider } from "@/components/permissions";
import { FormDialog } from "@/components/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { can, ROLE_LABELS, type Capability } from "@/lib/permissions";
import type { SessionUser } from "@/lib/session";

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/tasks", label: "My Tasks", icon: ListChecks, capability: "production" as Capability },
  { href: "/production", label: "Production", icon: Factory },
  { href: "/production-requests", label: "Production Requests", icon: Inbox },
  { href: "/layout-map", label: "Site Layout", icon: Map },
  { href: "/quality", label: "Quality", icon: ShieldCheck },
  { href: "/batches", label: "Batches", icon: Layers },
  { href: "/inventory", label: "Inventory", icon: Boxes },
  { href: "/procurement", label: "Procurement", icon: Truck },
  { href: "/hr", label: "HR", icon: Users, capability: "hr" as Capability },
  { href: "/sales", label: "Sales", icon: Briefcase, capability: "sales" as Capability },
  { href: "/customers", label: "Customers", icon: Contact2, capability: "sales" as Capability },
  { href: "/quotations", label: "Quotations", icon: FileText, capability: "sales" as Capability },
  { href: "/orders", label: "Orders", icon: ShoppingCart, capability: "sales" as Capability },
  { href: "/field-visits", label: "Field Visits", icon: Navigation, capability: "sales" as Capability },
  { href: "/calls", label: "Calls", icon: Phone, capability: "sales" as Capability },
  { href: "/reports", label: "Reports", icon: BarChart3, capability: "sales" as Capability },
  { href: "/accounting", label: "Chart of Accounts", icon: Calculator, capability: "accounts" as Capability },
  { href: "/accounting/journal", label: "Journal", icon: BookText, capability: "accounts" as Capability },
  { href: "/accounting/periods", label: "Periods", icon: CalendarRange, capability: "accounts" as Capability },
  { href: "/accounting/tax-rates", label: "Tax Rates", icon: Percent, capability: "accounts" as Capability },
  { href: "/accounting/invoices", label: "Sales Invoices", icon: Receipt, capability: "accounts" as Capability },
  { href: "/accounting/receipts", label: "Receipts", icon: Wallet, capability: "accounts" as Capability },
  { href: "/accounting/credit-notes", label: "Credit Notes", icon: FileMinus2, capability: "accounts" as Capability },
  { href: "/accounting/purchase-invoices", label: "Purchase Invoices", icon: FileStack, capability: "accounts" as Capability },
  { href: "/accounting/supplier-payments", label: "Supplier Payments", icon: Banknote, capability: "accounts" as Capability },
  { href: "/accounting/expenses", label: "Expenses", icon: ReceiptText, capability: "accounts" as Capability },
  { href: "/accounting/other-income", label: "Other Income", icon: PiggyBank, capability: "accounts" as Capability },
  { href: "/accounting/bank-accounts", label: "Bank Accounts", icon: Landmark, capability: "accounts" as Capability },
  { href: "/accounting/cheques", label: "Cheques", icon: Scroll, capability: "accounts" as Capability },
  { href: "/accounting/cash-bank", label: "Cash / Bank", icon: ArrowLeftRight, capability: "accounts" as Capability },
  { href: "/accounting/bank-reconciliation", label: "Bank Reconciliation", icon: Landmark, capability: "accounts" as Capability },
  { href: "/accounting/loans", label: "Loans", icon: HandCoins, capability: "accounts" as Capability },
  { href: "/accounting/fixed-assets", label: "Fixed Assets", icon: Building2, capability: "accounts" as Capability },
  { href: "/accounting/stock-valuation", label: "Stock Valuation", icon: ClipboardList, capability: "accounts" as Capability },
  { href: "/accounting/reports", label: "Accounting Reports", icon: FileBarChart, capability: "accounts" as Capability },
  { href: "/masters", label: "Masters", icon: Settings2, adminOnly: true },
];

export function AppShell({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  const nav = NAV.filter(
    (n) =>
      (!n.adminOnly || user.role === "admin") &&
      (!("capability" in n) || !n.capability || can(user.role, n.capability))
  );

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-4 py-5">
        <Image src="/urvar-mark.png" alt="" width={28} height={29} className="h-7 w-auto shrink-0" />
        <div>
          <div className="text-sm font-semibold leading-none">Urvar ERP</div>
          <div className="mt-0.5 text-xs text-muted-foreground">Tantipara Plant</div>
        </div>
      </div>
      <nav className="flex-1 space-y-1 px-2">
        {nav.map((item) => {
          const active = pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
              )}
            >
              <item.icon className="h-4 w-4" />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-sidebar-border px-4 py-3">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <div className="text-sm font-medium">{user.name}</div>
            <div className="text-xs text-muted-foreground">{ROLE_LABELS[user.role]}</div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            aria-label="Toggle theme"
          >
            <Sun className="h-4 w-4 dark:hidden" />
            <Moon className="hidden h-4 w-4 dark:block" />
          </Button>
        </div>
        <FormDialog
          title="Change password"
          action={changeOwnPassword}
          submitLabel="Change password"
          trigger={
            <Button variant="ghost" size="sm" className="mb-1 w-full">
              <KeyRound className="mr-2 h-3.5 w-3.5" />
              Change password
            </Button>
          }
        >
          <div className="space-y-2">
            <Label htmlFor="cp-current">Current password</Label>
            <Input id="cp-current" name="currentPassword" type="password" autoComplete="current-password" required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cp-new">New password</Label>
            <Input id="cp-new" name="newPassword" type="password" autoComplete="new-password" minLength={6} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cp-confirm">Confirm new password</Label>
            <Input id="cp-confirm" name="confirmPassword" type="password" autoComplete="new-password" minLength={6} required />
          </div>
        </FormDialog>
        <form action={logout}>
          <Button variant="outline" size="sm" className="w-full" type="submit">
            <LogOut className="mr-2 h-3.5 w-3.5" />
            Sign out
          </Button>
        </form>
      </div>
    </div>
  );

  return (
    <PermissionsProvider role={user.role}>
    <div className="flex min-h-screen">
      {/* Desktop sidebar — a visibly distinct, slightly deeper shade than the
          content area (bg-sidebar, not bg-card) is the defining Notion trait. */}
      <aside className="hidden w-60 shrink-0 border-r border-sidebar-border bg-sidebar md:block print:hidden">
        {sidebar}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-64 border-r border-sidebar-border bg-sidebar">
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-3 border-b px-4 md:hidden print:hidden">
          <Button variant="ghost" size="icon" onClick={() => setMobileOpen(true)} aria-label="Menu">
            <Menu className="h-5 w-5" />
          </Button>
          <Image src="/urvar-mark.png" alt="" width={22} height={23} className="h-[22px] w-auto" />
          <span className="text-sm font-semibold">Urvar ERP</span>
        </header>
        <main className="flex-1 p-4 md:p-6">{children}</main>
      </div>
    </div>
    </PermissionsProvider>
  );
}
