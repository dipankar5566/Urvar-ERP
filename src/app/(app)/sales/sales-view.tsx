"use client";

import { useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import type React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Bell, Search, Upload } from "lucide-react";
import { DndContext, useDraggable, useDroppable, type DragEndEvent } from "@dnd-kit/core";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import {
  moveLeadStage,
  markNotificationRead,
  markAllNotificationsRead,
  parseLeadImportFile,
  parseLeadDocument,
  commitLeadImport,
  type LeadImportVerdict,
} from "@/modules/sales/actions";
import { PIPELINE_STAGES, type Notification } from "@/modules/sales/types";
import { STAGE_LABELS, LEAD_STATUS_LABELS, LEAD_STATUS_VARIANT } from "@/modules/sales/badges";
import type { PipelineCard, LeadRow } from "@/modules/sales/queries";
import type { SalesProductRow, ErpProductOption } from "@/modules/sales/product-queries";
import { ProductsTab } from "./products-tab";

function money(v: string | null): string {
  return v === null ? "—" : fmtMoney(Number(v));
}

function Card({ card }: { card: PipelineCard }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: card.leadId });
  return (
    <Link
      ref={setNodeRef}
      href={`/sales/${card.leadId}`}
      {...listeners}
      {...attributes}
      style={transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, zIndex: 10 } : undefined}
      className={`block rounded-md border bg-card p-2 text-sm shadow-sm hover:border-primary/50 ${isDragging ? "opacity-50" : ""}`}
    >
      <div className="font-medium">{card.name}</div>
      {card.companyName && <div className="text-xs text-muted-foreground">{card.companyName}</div>}
      <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
        <span>{card.phone}</span>
        <span>{money(card.estimatedValue)}</span>
      </div>
      {card.assignedToName && <div className="mt-1 text-xs text-muted-foreground">{card.assignedToName}</div>}
    </Link>
  );
}

function subscribeNever() {
  return () => {};
}

// dnd-kit's useDraggable/useDroppable generate internal ids that differ
// between the server-rendered pass and the client's first render, which
// trips a React hydration-mismatch warning (confirmed via phase3b-verify.mjs)
// even though drag-and-drop itself still works. Render the board only once
// mounted on the client, same fix dnd-kit's own SSR docs recommend —
// useSyncExternalStore (not useEffect+setState) so there's no extra render pass.
function PipelineBoard({
  byStage,
  onDragEnd,
}: {
  byStage: Map<string, PipelineCard[]>;
  onDragEnd: (event: DragEndEvent) => void;
}) {
  const isClient = useSyncExternalStore(subscribeNever, () => true, () => false);

  if (!isClient) {
    return (
      <div className="flex gap-3 overflow-x-auto pb-4">
        {PIPELINE_STAGES.map((stage) => (
          <Column key={stage} stage={stage} cards={byStage.get(stage) ?? []} />
        ))}
      </div>
    );
  }

  return (
    <DndContext onDragEnd={onDragEnd}>
      <div className="flex gap-3 overflow-x-auto pb-4">
        {PIPELINE_STAGES.map((stage) => (
          <Column key={stage} stage={stage} cards={byStage.get(stage) ?? []} />
        ))}
      </div>
    </DndContext>
  );
}

function Column({ stage, cards }: { stage: (typeof PIPELINE_STAGES)[number]; cards: PipelineCard[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <div ref={setNodeRef} className={`flex w-64 shrink-0 flex-col rounded-md border bg-muted/20 ${isOver ? "ring-2 ring-primary" : ""}`}>
      <div className="border-b p-2 text-xs font-semibold">
        {STAGE_LABELS[stage]} <span className="text-muted-foreground">({cards.length})</span>
      </div>
      <div className="flex flex-col gap-2 p-2">
        {cards.map((c) => (
          <Card key={c.leadId} card={c} />
        ))}
      </div>
    </div>
  );
}

function NotificationBell({ notifications, unreadCount }: { notifications: Notification[]; unreadCount: number }) {
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();

  return (
    <div className="relative">
      <Button variant="outline" size="icon" onClick={() => setOpen((o) => !o)}>
        <Bell className="size-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-destructive text-[10px] text-destructive-foreground">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </Button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-80 rounded-md border bg-popover p-2 shadow-md">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium">Notifications</span>
            {unreadCount > 0 && (
              <button
                className="text-xs text-primary hover:underline"
                onClick={() => startTransition(async () => { await markAllNotificationsRead(); })}
              >
                Mark all read
              </button>
            )}
          </div>
          <div className="flex max-h-80 flex-col gap-1 overflow-y-auto">
            {notifications.length === 0 && <div className="py-4 text-center text-xs text-muted-foreground">No notifications</div>}
            {notifications.map((n) => (
              <button
                key={n.id}
                onClick={() => startTransition(async () => { await markNotificationRead(n.id); })}
                className={`rounded p-2 text-left text-xs hover:bg-muted ${n.isRead ? "" : "bg-muted/60 font-medium"}`}
              >
                <div>{n.title}</div>
                {n.body && <div className="text-muted-foreground">{n.body}</div>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function verdictBadgeVariant(status: LeadImportVerdict["status"]): "default" | "secondary" | "destructive" {
  if (status === "READY") return "default";
  if (status === "DUPLICATE") return "secondary";
  return "destructive";
}

// Upload -> preview (per-row READY/DUPLICATE/MISSING_FIELD verdicts) ->
// confirm. Mirrors CRM's own lead-import wizard, scoped down: column/value
// mapping is auto-detected (parseLeadImportFile), not an interactive
// remapping step — see the comment above parseLeadImportFile in actions.ts.
// A second source tab (Scan a document, Phase 3d / Sarvam Vision OCR) feeds
// the identical preview-and-confirm path — see parseLeadDocument and the
// comment in src/lib/lead-document-extract.ts for why that works: OCR
// produces one row shaped exactly like a spreadsheet row.
function ImportLeadsDialog({ onImported }: { onImported: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [verdicts, setVerdicts] = useState<LeadImportVerdict[] | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [scannedFileId, setScannedFileId] = useState<string | null>(null);
  const [pagesProcessed, setPagesProcessed] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);

  const readyCount = verdicts?.filter((v) => v.status === "READY").length ?? 0;

  function reset() {
    setVerdicts(null);
    setParseError(null);
    setScannedFileId(null);
    setPagesProcessed(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (documentInputRef.current) documentInputRef.current.value = "";
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    startTransition(async () => {
      const formData = new FormData();
      formData.set("file", file);
      const result = await parseLeadImportFile(formData);
      if (!result.ok) {
        setParseError(result.error);
        setVerdicts(null);
        return;
      }
      setVerdicts(result.verdicts);
    });
  }

  function handleDocumentChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    startTransition(async () => {
      const formData = new FormData();
      formData.set("file", file);
      const result = await parseLeadDocument(formData);
      if (!result.ok) {
        setParseError(result.error);
        setVerdicts(null);
        return;
      }
      setVerdicts(result.verdicts);
      setScannedFileId(result.fileId);
      setPagesProcessed(result.pagesProcessed);
    });
  }

  function handleConfirm() {
    const ready = verdicts?.filter((v): v is LeadImportVerdict & { status: "READY" } => v.status === "READY");
    if (!ready || ready.length === 0) return;
    startTransition(async () => {
      const result = await commitLeadImport(ready.map((v) => v.data));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Imported ${result.createdCount} lead${result.createdCount === 1 ? "" : "s"}${result.skippedCount ? ` (${result.skippedCount} skipped)` : ""}`);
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
          <DialogTitle>Import Leads</DialogTitle>
          <DialogDescription>
            {scannedFileId
              ? "Scanned document — review the extracted fields before confirming."
              : "Upload an XLSX/CSV file, or scan a single enquiry form/photo."}
          </DialogDescription>
        </DialogHeader>

        {!verdicts && (
          <Tabs defaultValue="spreadsheet">
            <TabsList>
              <TabsTrigger value="spreadsheet">Spreadsheet</TabsTrigger>
              <TabsTrigger value="document">Scan a document</TabsTrigger>
            </TabsList>
            <TabsContent value="spreadsheet">
              <div className="flex flex-col gap-2 pt-2">
                <Input ref={fileInputRef} type="file" accept=".xlsx,.csv" onChange={handleFileChange} disabled={pending} />
                {pending && <p className="text-sm text-muted-foreground">Reading file…</p>}
              </div>
            </TabsContent>
            <TabsContent value="document">
              <div className="flex flex-col gap-2 pt-2">
                <Input ref={documentInputRef} type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={handleDocumentChange} disabled={pending} />
                <p className="text-xs text-muted-foreground">
                  A photo or scan of a single enquiry form. Extraction can misread handwriting — review every field below before confirming.
                </p>
                {pending && <p className="text-sm text-muted-foreground">Reading document… this can take up to a minute.</p>}
              </div>
            </TabsContent>
          </Tabs>
        )}
        {!verdicts && parseError && <p className="text-sm text-destructive">{parseError}</p>}

        {verdicts && (
          <>
            {scannedFileId && (
              <p className="text-xs text-muted-foreground">
                {pagesProcessed !== null && `${pagesProcessed} page${pagesProcessed === 1 ? "" : "s"} read. `}
                <a href={`/api/documents/${scannedFileId}`} target="_blank" rel="noreferrer" className="underline">
                  View the scanned document
                </a>{" "}
                to check against what was captured.
              </p>
            )}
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
                Import {readyCount} lead{readyCount === 1 ? "" : "s"}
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

export function SalesView(props: {
  board: PipelineCard[];
  leads: LeadRow[];
  notifications: Notification[];
  unreadCount: number;
  hasCrmIdentity: boolean;
  initialTab?: string;
  salesProducts: SalesProductRow[];
  erpProducts: ErpProductOption[];
}) {
  const router = useRouter();
  const [board, setBoard] = useState(props.board);
  const [search, setSearch] = useState("");
  const [, startTransition] = useTransition();

  const byStage = useMemo(() => {
    const map = new Map<string, PipelineCard[]>();
    for (const stage of PIPELINE_STAGES) map.set(stage, []);
    for (const card of board) map.get(card.stage)?.push(card);
    return map;
  }, [board]);

  const filteredLeads = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return props.leads;
    return props.leads.filter(
      (l) => l.name.toLowerCase().includes(term) || l.phone.includes(term) || l.leadNumber.toLowerCase().includes(term)
    );
  }, [props.leads, search]);

  function onDragEnd(event: DragEndEvent) {
    const leadId = event.active.id as string;
    const toStage = event.over?.id as string | undefined;
    if (!toStage) return;
    const card = board.find((c) => c.leadId === leadId);
    if (!card || card.stage === toStage) return;

    const previous = board;
    setBoard((b) => b.map((c) => (c.leadId === leadId ? { ...c, stage: toStage as typeof c.stage } : c)));
    startTransition(async () => {
      const result = await moveLeadStage(leadId, toStage);
      if (!result.ok) {
        toast.error(result.error);
        setBoard(previous);
      }
    });
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Sales</h1>
          <p className="text-sm text-muted-foreground">Leads and pipeline, ported from CRM — unification roadmap Phase 3b.</p>
          {!props.hasCrmIdentity && (
            <p className="mt-1 text-xs text-destructive">
              Your account isn&apos;t linked to a CRM identity — stage moves, notes, follow-ups and tasks are disabled for you.
            </p>
          )}
        </div>
        <NotificationBell notifications={props.notifications} unreadCount={props.unreadCount} />
      </div>

      <Tabs defaultValue={props.initialTab ?? "pipeline"}>
        <TabsList>
          <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
          <TabsTrigger value="leads">Leads</TabsTrigger>
          <TabsTrigger value="products">Products</TabsTrigger>
        </TabsList>

        <TabsContent value="pipeline">
          <PipelineBoard byStage={byStage} onDragEnd={onDragEnd} />
        </TabsContent>

        <TabsContent value="leads">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Search className="size-4 text-muted-foreground" />
              <Input placeholder="Search name, phone or lead number" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" />
            </div>
            {props.hasCrmIdentity && <ImportLeadsDialog onImported={() => router.refresh()} />}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Lead #</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Assigned To</TableHead>
                <TableHead className="text-right">Est. Value</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredLeads.map((l) => (
                <TableRow key={l.id} className="cursor-pointer" onClick={() => (window.location.href = `/sales/${l.id}`)}>
                  <TableCell>{l.leadNumber}</TableCell>
                  <TableCell>{l.name}{l.companyName && <span className="text-muted-foreground"> · {l.companyName}</span>}</TableCell>
                  <TableCell>{l.phone}</TableCell>
                  <TableCell>{l.state}</TableCell>
                  <TableCell>
                    <Badge variant={LEAD_STATUS_VARIANT[l.status]}>{LEAD_STATUS_LABELS[l.status]}</Badge>
                  </TableCell>
                  <TableCell>{l.assignedToName ?? "—"}</TableCell>
                  <TableCell className="text-right">{money(l.estimatedValue)}</TableCell>
                </TableRow>
              ))}
              {filteredLeads.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground">
                    No leads found.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TabsContent>

        <TabsContent value="products">
          <ProductsTab rows={props.salesProducts} erpProducts={props.erpProducts} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
