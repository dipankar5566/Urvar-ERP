"use client";

// Phase 4e (unification roadmap) — Fixed asset detail.
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInr } from "@/lib/accounting/money";
import { FIXED_ASSET_STATUS_VARIANT } from "@/modules/accounting/badges";
import type { FixedAssetDetail } from "@/modules/accounting/queries";
import { PostDepreciationDialog, DisposeAssetDialog, CancelDepreciationEntryButton, CancelFixedAssetButton } from "./fixed-asset-detail-actions";

type Account = { id: string; code: string; name: string };

export function FixedAssetDetailView({ detail, proceedsAccounts }: { detail: FixedAssetDetail; proceedsAccounts: Account[] }) {
  const { asset, categoryCode, categoryName, depreciationEntries, accumulatedDepreciation } = detail;
  const wdv = (Number(asset.cost) - Number(accumulatedDepreciation)).toFixed(2);
  const isActive = asset.status === "ACTIVE";
  const hasDepreciation = depreciationEntries.some((d) => !d.cancelledAt);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/accounting/fixed-assets" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back to Fixed Assets
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{asset.name}</h1>
          <p className="text-sm text-muted-foreground">
            {categoryCode} {categoryName} · {new Date(asset.purchaseDate).toLocaleDateString("en-IN")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={FIXED_ASSET_STATUS_VARIANT[asset.status] ?? "secondary"}>{asset.status}</Badge>
          {isActive && <CancelFixedAssetButton fixedAssetId={asset.id} disabled={hasDepreciation} />}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Cost</p>
          <p className="tabular-nums font-medium">{formatInr(asset.cost)}</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Rate</p>
          <p className="tabular-nums font-medium">{asset.depreciationRatePercent}%</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Accum. Depreciation</p>
          <p className="tabular-nums font-medium">{formatInr(accumulatedDepreciation)}</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">WDV</p>
          <p className="tabular-nums font-medium">{formatInr(wdv)}</p>
        </div>
      </div>

      {isActive && (
        <div className="flex flex-wrap gap-2">
          <PostDepreciationDialog fixedAssetId={asset.id} />
          <DisposeAssetDialog fixedAssetId={asset.id} proceedsAccounts={proceedsAccounts} />
        </div>
      )}

      {asset.status === "DISPOSED" && (
        <div className="rounded-md border p-3 text-sm">
          <p className="text-xs text-muted-foreground">Disposed {asset.disposalDate && new Date(asset.disposalDate).toLocaleDateString("en-IN")}</p>
          <p className="tabular-nums">Proceeds: {formatInr(asset.disposalProceeds ?? 0)}</p>
          {asset.disposalNotes && <p className="text-muted-foreground">{asset.disposalNotes}</p>}
        </div>
      )}

      <div>
        <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Depreciation history</h2>
        {depreciationEntries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No depreciation posted yet.</p>
        ) : (
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>FY</TableHead>
                    <TableHead className="text-right">Opening WDV</TableHead>
                    <TableHead className="text-right">Charge</TableHead>
                    <TableHead className="text-right">Closing WDV</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {depreciationEntries.map((d) => (
                    <TableRow key={d.id} className={d.cancelledAt ? "opacity-50" : ""}>
                      <TableCell>{d.financialYear}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInr(d.openingWdv)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInr(d.amount)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatInr(d.closingWdv)}</TableCell>
                      <TableCell className="text-right">
                        {d.cancelledAt ? <span className="text-xs text-muted-foreground">Cancelled</span> : <CancelDepreciationEntryButton depreciationEntryId={d.id} fixedAssetId={asset.id} />}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
