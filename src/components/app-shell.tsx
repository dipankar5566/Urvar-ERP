"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  ChevronRight,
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
  UserRound,
  CalendarCheck,
  CalendarOff,
  IndianRupee,
  SlidersHorizontal,
} from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { logout, changeOwnPassword } from "@/modules/auth/actions";
import { PermissionsProvider } from "@/components/permissions";
import { FormDialog } from "@/components/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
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
  { href: "/hr", label: "HR Overview", icon: Users, capability: "hr" as Capability },
  { href: "/hr/employees", label: "Employees", icon: UserRound, capability: "hr" as Capability },
  { href: "/hr/attendance", label: "Attendance", icon: CalendarCheck, capability: "hr" as Capability },
  { href: "/hr/leaves", label: "Leaves & Holidays", icon: CalendarOff, capability: "hr" as Capability },
  { href: "/hr/payments", label: "Salary & Payments", icon: IndianRupee, capability: "hr" as Capability },
  { href: "/hr/reports", label: "HR Reports", icon: FileBarChart, capability: "hr" as Capability },
  { href: "/hr/settings", label: "HR Settings", icon: SlidersHorizontal, capability: "hr" as Capability },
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

type NavItem = (typeof NAV)[number];

// Sidebar section a link belongs to. Dashboard has none: it is pinned above the
// groups. Derived from the href so NAV above stays one line per link.
function groupOf(href: string): string | null {
  if (href === "/dashboard") return null;
  if (href.startsWith("/accounting")) return "Accounting";
  if (href === "/hr" || href.startsWith("/hr/")) return "HR";
  if (["/sales", "/customers", "/quotations", "/orders", "/field-visits", "/calls", "/reports"].includes(href))
    return "Sales";
  if (href === "/masters") return "Admin";
  return "Operations";
}

// Longest matching href wins, on a path-segment boundary — otherwise
// "/accounting" (Chart of Accounts) stays highlighted on every /accounting/* page.
function activeHref(pathname: string, items: NavItem[]): string | null {
  let best: string | null = null;
  for (const { href } of items) {
    if ((pathname === href || pathname.startsWith(href + "/")) && (!best || href.length > best.length)) {
      best = href;
    }
  }
  return best;
}

export function AppShell({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  // Groups the user has toggled by hand; the group holding the current page is
  // always open (see isOpen) so the active link is never hidden.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});

  // Close the drawer on any navigation, including browser Back.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setMobileOpen(false);
  }

  const nav = NAV.filter(
    (n) =>
      (!("adminOnly" in n) || !n.adminOnly || user.role === "admin") &&
      (!("capability" in n) || !n.capability || can(user.role, n.capability))
  );
  const active = activeHref(pathname, nav);
  const activeGroup = active ? groupOf(active) : null;
  const pinned = nav.filter((n) => groupOf(n.href) === null);
  const groupNames = Array.from(new Set(nav.map((n) => groupOf(n.href)).filter((g): g is string => g !== null)));
  // A role that sees a single group (supervisor, store, ...) gets the flat list.
  const flat = groupNames.length <= 1;
  const isOpen = (g: string) => g === activeGroup || (toggled[g] ?? false);

  const renderLink = (item: NavItem) => (
    <Link
      key={item.href}
      href={item.href}
      aria-current={item.href === active ? "page" : undefined}
      className={cn(
        "flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors",
        item.href === active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground"
      )}
    >
      <item.icon className="h-4 w-4" />
      {item.label}
    </Link>
  );

  const sidebar = (
    <div className="flex h-full min-h-0 flex-col text-sidebar-foreground">
      <div className="flex shrink-0 items-center gap-2 px-4 py-5">
        <Image src="/urvar-mark.png" alt="" width={28} height={29} className="h-8 w-auto shrink-0 rounded-md bg-white p-1" />
        <div>
          <div className="font-heading text-sm font-semibold leading-none text-white">Urvar ERP</div>
          <div className="mt-0.5 text-xs text-sidebar-foreground/70">Tantipara Plant</div>
        </div>
      </div>
      {/* The nav is its own scroll container: with 37 links the footer (Change
          password / Sign out) would otherwise be pushed off-screen and
          unreachable, and the page behind would scroll instead. */}
      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-2">
        {flat ? (
          nav.map(renderLink)
        ) : (
          <>
            {pinned.map(renderLink)}
            {groupNames.map((g) => {
              const open = isOpen(g);
              return (
                <div key={g} className="pt-1">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setToggled((t) => ({ ...t, [g]: !open }))}
                    className="flex w-full items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium uppercase tracking-[0.5px] text-sidebar-foreground/70 hover:text-sidebar-accent-foreground"
                  >
                    <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")} />
                    {g}
                  </button>
                  {open && <div className="space-y-1">{nav.filter((n) => groupOf(n.href) === g).map(renderLink)}</div>}
                </div>
              );
            })}
          </>
        )}
      </nav>
      <div className="shrink-0 border-t border-sidebar-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <div className="text-sm font-medium text-white">{user.name}</div>
            <div className="text-xs text-sidebar-foreground/70">{ROLE_LABELS[user.role]}</div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-white"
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
            <Button variant="ghost" size="sm" className="mb-1 w-full text-sidebar-foreground hover:bg-sidebar-accent hover:text-white">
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
          <Button variant="outline" size="sm" className="w-full border-sidebar-foreground/40 text-sidebar-foreground hover:bg-sidebar-accent hover:text-white" type="submit">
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
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 border-r border-sidebar-border bg-sidebar md:block print:hidden">
        {sidebar}
      </aside>

      {/* Mobile drawer — Base UI dialog: scroll lock, Escape, focus trap, portal. */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" showCloseButton={false} className="h-dvh gap-0 bg-sidebar p-0 data-[side=left]:w-64 md:hidden">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          {sidebar}
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-3 border-b border-sidebar-border bg-sidebar px-4 text-white box-content pt-[env(safe-area-inset-top)] md:hidden print:hidden">
          <Button variant="ghost" size="icon" className="text-white hover:bg-sidebar-accent hover:text-white" onClick={() => setMobileOpen(true)} aria-label="Menu">
            <Menu className="h-5 w-5" />
          </Button>
          <Image src="/urvar-mark.png" alt="" width={22} height={23} className="h-7 w-auto rounded-md bg-white p-1" />
          <span className="font-heading text-sm font-semibold">Urvar ERP</span>
        </header>
        <main className="flex-1 p-4 md:p-6">{children}</main>
      </div>
    </div>
    </PermissionsProvider>
  );
}
