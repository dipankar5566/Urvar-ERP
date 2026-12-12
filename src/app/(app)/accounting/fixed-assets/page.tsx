// Phase 4e (unification roadmap) — Fixed asset register.
import Link from "next/link";
import { requireCapability } from "@/lib/session";
import { getFixedAssets, getFixedAssetCategoryAccounts, getPaymentAccountOptions, getCapitalizablePurchaseInvoices } from "@/modules/accounting/queries";
import { FIXED_ASSET_STATUS_VARIANT } from "@/modules/accounting/badges";
import { formatInr } from "@/lib/accounting/money";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewFixedAssetDialog } from "./fixed-asset-actions";

export default async function FixedAssetsPage() {
  await requireCapability("accounts");
  const [assets, categories, paymentAccounts, invoices] = await Promise.all([
    getFixedAssets(),
    getFixedAssetCategoryAccounts(),
    getPaymentAccountOptions(),
    getCapitalizablePurchaseInvoices(),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Fixed Assets</h1>
          <p className="text-sm text-muted-foreground">{assets.length === 0 ? "No fixed assets recorded yet." : `${assets.length} asset${assets.length === 1 ? "" : "s"}.`}</p>
        </div>
        <NewFixedAssetDialog categories={categories} paymentAccounts={paymentAccounts} invoices={invoices} />
      </div>

      {assets.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">Record a fixed asset to get started.</CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="text-right">Accum. Depreciation</TableHead>
                  <TableHead className="text-right">WDV</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {assets.map((a) => (
                  <TableRow key={a.asset.id}>
                    <TableCell>
                      <Link href={`/accounting/fixed-assets/${a.asset.id}`} className="underline">
                        {a.asset.name}
                      </Link>
                    </TableCell>
                    <TableCell className="font-mono text-muted-foreground">
                      {a.categoryCode} {a.categoryName}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(a.asset.cost)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(a.accumulatedDepreciation)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatInr(Number(a.asset.cost) - Number(a.accumulatedDepreciation))}</TableCell>
                    <TableCell>
                      <Badge variant={FIXED_ASSET_STATUS_VARIANT[a.asset.status] ?? "secondary"}>{a.asset.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
