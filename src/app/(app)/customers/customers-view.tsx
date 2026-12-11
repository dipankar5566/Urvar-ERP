"use client";

import { useRef, useState, useTransition } from "react";
import type React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Search, Upload, Plus } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/form-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { fmtMoney } from "@/lib/format";
import { createCustomer, parseCustomerImportFile, commitCustomerImport, type CustomerImportVerdict } from "@/modules/customers/actions";
import { DEALER_TIERS } from "@/modules/customers/types";
import { CUSTOMER_TYPES } from "@/modules/sales/types";
import { CUSTOMER_TYPE_LABELS, DEALER_TIER_LABELS, DEALER_TIER_VARIANT } from "@/modules/customers/badges";
import type { CustomerRow } from "@/modules/customers/queries";

const DEALER_TYPES = ["B2B_DEALER", "B2B_DISTRIBUTOR"];

function money(v: string | null): string {
  return v === null ? "—" : fmtMoney(Number(v));
}

function NewCustomerDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [customerType, setCustomerType] = useState<string>(CUSTOMER_TYPES[0]);
  const formRef = useRef<HTMLFormElement>(null);

  function handleSubmit(formData: FormData) {
    startTransition(async () => {
      const result = await createCustomer(formData);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Customer created");
      setOpen(false);
      formRef.current?.reset();
      setCustomerType(CUSTOMER_TYPES[0]);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus className="mr-1 size-4" /> New Customer
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New Customer</DialogTitle>
          <DialogDescription>Create a customer record directly (not from a converted lead).</DialogDescription>
        </DialogHeader>
        <form ref={formRef} action={handleSubmit} className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <Label>Name</Label>
            <Input name="name" required />
          </div>
          <div>
            <Label>Phone</Label>
            <Input name="phone" required />
          </div>
          <div>
            <Label>Customer Type</Label>
            <NativeSelect name="customerType" value={customerType} onChange={(e) => setCustomerType(e.target.value)}>
              {CUSTOMER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {CUSTOMER_TYPE_LABELS[t]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div>
            <Label>State</Label>
            <Input name="state" required />
          </div>
          <div>
            <Label>District</Label>
            <Input name="district" required />
          </div>
          <div>
            <Label>Company Name</Label>
            <Input name="companyName" />
          </div>
          <div>
            <Label>Contact Person</Label>
            <Input name="contactPerson" />
          </div>
          <div>
            <Label>WhatsApp</Label>
            <Input name="whatsapp" />
          </div>
          <div>
            <Label>Email</Label>
            <Input name="email" type="email" />
          </div>
          <div>
            <Label>Pincode</Label>
            <Input name="pincode" />
          </div>
          <div className="col-span-2">
            <Label>Address</Label>
            <Textarea name="address" className="min-h-9" />
          </div>
          <div>
            <Label>GST Number</Label>
            <Input name="gstNumber" />
          </div>
          <div>
            <Label>PAN Number</Label>
            <Input name="panNumber" />
          </div>
          {DEALER_TYPES.includes(customerType) && (
            <>
              <div>
                <Label>Dealer Tier</Label>
                <NativeSelect name="dealerTier" defaultValue="">
                  <option value="">—</option>
                  {DEALER_TIERS.map((t) => (
                    <option key={t} value={t}>
                      {DEALER_TIER_LABELS[t]}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div>
                <Label>Credit Limit</Label>
                <Input name="creditLimit" type="number" min="0" />
              </div>
              <div className="col-span-2">
                <Label>Territory Assigned</Label>
                <Input name="territoryAssigned" />
              </div>
            </>
          )}
          <DialogFooter className="col-span-2">
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={pending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function verdictBadgeVariant(status: CustomerImportVerdict["status"]): "default" | "secondary" | "destructive" {
  if (status === "READY") return "default";
  if (status === "DUPLICATE") return "secondary";
  return "destructive";
}

function ImportCustomersDialog({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [verdicts, setVerdicts] = useState<CustomerImportVerdict[] | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const readyCount = verdicts?.filter((v) => v.status === "READY").length ?? 0;

  function reset() {
    setVerdicts(null);
    setParseError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    startTransition(async () => {
      const formData = new FormData();
      formData.set("file", file);
      const result = await parseCustomerImportFile(formData);
      if (!result.ok) {
        setParseError(result.error);
        setVerdicts(null);
        return;
      }
      setVerdicts(result.verdicts);
    });
  }

  function handleConfirm() {
    const ready = verdicts?.filter((v): v is CustomerImportVerdict & { status: "READY" } => v.status === "READY");
    if (!ready || ready.length === 0) return;
    startTransition(async () => {
      const result = await commitCustomerImport(ready.map((v) => v.data));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Imported ${result.createdCount} customer${result.createdCount === 1 ? "" : "s"}${result.skippedCount ? ` (${result.skippedCount} skipped)` : ""}`);
      setOpen(false);
      reset();
      onImported();
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <Upload className="mr-1 size-4" /> Import
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import Customers</DialogTitle>
          <DialogDescription>Upload an XLSX or CSV file. Columns are matched automatically by header name.</DialogDescription>
        </DialogHeader>

        {!verdicts && (
          <div className="flex flex-col gap-2">
            <Input ref={fileInputRef} type="file" accept=".xlsx,.csv" onChange={handleFileChange} disabled={pending} />
            {pending && <p className="text-sm text-muted-foreground">Reading file…</p>}
            {parseError && <p className="text-sm text-destructive">{parseError}</p>}
          </div>
        )}

        {verdicts && (
          <>
            <div className="max-h-96 overflow-y-auto rounded border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Phone</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {verdicts.map((v) => (
                    <TableRow key={v.rowIndex}>
                      <TableCell>{v.name || "—"}</TableCell>
                      <TableCell>{v.phone || "—"}</TableCell>
                      <TableCell>
                        <Badge variant={verdictBadgeVariant(v.status)}>{v.status}</Badge>
                        {v.status !== "READY" && <span className="ml-2 text-xs text-muted-foreground">{v.reason}</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <p className="text-sm text-muted-foreground">
              {readyCount} of {verdicts.length} row{verdicts.length === 1 ? "" : "s"} ready to import.
            </p>
          </>
        )}

        <DialogFooter>
          {verdicts ? (
            <>
              <Button variant="outline" onClick={reset} disabled={pending}>
                Choose a different file
              </Button>
              <Button onClick={handleConfirm} disabled={pending || readyCount === 0}>
                Import {readyCount} customer{readyCount === 1 ? "" : "s"}
              </Button>
            </>
          ) : (
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CustomersView({ customers, hasCrmIdentity }: { customers: CustomerRow[]; hasCrmIdentity: boolean }) {
  const router = useRouter();
  const [search, setSearch] = useState("");

  const filtered = customers.filter((c) => {
    const term = search.trim().toLowerCase();
    if (!term) return true;
    return c.name.toLowerCase().includes(term) || c.phone.includes(term) || c.customerNumber.toLowerCase().includes(term);
  });

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Customers</h1>
          <p className="text-sm text-muted-foreground">Ported from CRM — unification roadmap Phase 3c.</p>
        </div>
        {hasCrmIdentity && (
          <div className="flex gap-2">
            <ImportCustomersDialog onImported={() => router.refresh()} />
            <NewCustomerDialog />
          </div>
        )}
      </div>

      <div className="mb-3 flex items-center gap-2">
        <Search className="size-4 text-muted-foreground" />
        <Input placeholder="Search name, phone or customer number" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" />
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Customer #</TableHead>
            <TableHead>Name</TableHead>
            <TableHead>Phone</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Tier</TableHead>
            <TableHead>Assigned To</TableHead>
            <TableHead className="text-right">Outstanding</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.map((c) => (
            <TableRow key={c.id} className="cursor-pointer" onClick={() => (window.location.href = `/customers/${c.id}`)}>
              <TableCell>{c.customerNumber}</TableCell>
              <TableCell>
                <Link href={`/customers/${c.id}`} className="hover:underline">
                  {c.name}
                </Link>
                {c.companyName && <span className="text-muted-foreground"> · {c.companyName}</span>}
              </TableCell>
              <TableCell>{c.phone}</TableCell>
              <TableCell>{c.state}</TableCell>
              <TableCell>{CUSTOMER_TYPE_LABELS[c.customerType]}</TableCell>
              <TableCell>
                {c.dealerTier ? <Badge variant={DEALER_TIER_VARIANT[c.dealerTier]}>{DEALER_TIER_LABELS[c.dealerTier]}</Badge> : "—"}
              </TableCell>
              <TableCell>{c.assignedToName ?? "—"}</TableCell>
              <TableCell className="text-right">{money(c.outstandingAmount)}</TableCell>
            </TableRow>
          ))}
          {filtered.length === 0 && (
            <TableRow>
              <TableCell colSpan={8} className="text-center text-muted-foreground">
                No customers found.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
