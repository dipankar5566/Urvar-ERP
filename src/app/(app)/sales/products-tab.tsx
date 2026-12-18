"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Plus } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormDialog, NativeSelect } from "@/components/form-dialog";
import { fmtMoney } from "@/lib/format";
import { saveSalesProduct, setSalesProductActive } from "@/modules/sales/product-actions";
import { SALES_PRODUCT_CATEGORIES, SALES_PRODUCT_CATEGORY_LABELS } from "@/modules/sales/product-types";
import type { SalesProductRow, ErpProductOption } from "@/modules/sales/product-queries";

export function ProductsTab({ rows, erpProducts }: { rows: SalesProductRow[]; erpProducts: ErpProductOption[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const soldErpIds = new Set(rows.filter((r) => r.isActive && r.productId != null).map((r) => r.productId));
  const noSku = erpProducts.filter((p) => !soldErpIds.has(p.id));

  function toggleActive(row: SalesProductRow) {
    const fd = new FormData();
    fd.set("id", row.id);
    fd.set("active", row.isActive ? "0" : "1");
    startTransition(async () => {
      const res = await setSalesProductActive(fd);
      if (res.ok) {
        toast.success(row.isActive ? "SKU deactivated" : "SKU activated");
        router.refresh();
      } else toast.error(res.error);
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Sellable SKUs. Each SKU links to one ERP product (Masters), so quotations and orders can raise production requests.
        </p>
        <SalesProductDialog
          erpProducts={erpProducts}
          trigger={
            <Button size="sm">
              <Plus className="mr-1 h-4 w-4" /> Add SKU
            </Button>
          }
        />
      </div>

      {noSku.length > 0 && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <span className="font-medium text-warning">ERP products with no active Sales SKU:</span>{" "}
          {noSku.map((p) => p.name).join(", ")}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>SKU</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Unit</TableHead>
              <TableHead className="text-right">MRP</TableHead>
              <TableHead className="text-right">GST</TableHead>
              <TableHead>ERP product</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className={r.isActive ? "" : "opacity-60"}>
                <TableCell className="font-mono text-xs">{r.sku}</TableCell>
                <TableCell className="font-medium">{r.name}</TableCell>
                <TableCell>{SALES_PRODUCT_CATEGORY_LABELS[r.category] ?? r.category}</TableCell>
                <TableCell>{r.unit}</TableCell>
                <TableCell className="text-right">{fmtMoney(r.mrp)}</TableCell>
                <TableCell className="text-right">{r.gstPercent}%</TableCell>
                <TableCell>
                  {r.erpName ? (
                    <span>
                      {r.erpName} <span className="text-xs text-muted-foreground">({r.erpCode})</span>
                    </span>
                  ) : (
                    <Badge variant="destructive">Unlinked</Badge>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={r.isActive ? "secondary" : "outline"}>{r.isActive ? "Active" : "Inactive"}</Badge>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-1">
                    <SalesProductDialog
                      product={r}
                      erpProducts={erpProducts}
                      trigger={
                        <Button variant="ghost" size="icon-sm" aria-label="Edit SKU">
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      }
                    />
                    <Button variant="ghost" size="sm" disabled={pending} onClick={() => toggleActive(r)}>
                      {r.isActive ? "Deactivate" : "Activate"}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="py-8 text-center text-muted-foreground">
                  No Sales SKUs yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function SalesProductDialog({
  product,
  erpProducts,
  trigger,
}: {
  product?: SalesProductRow;
  erpProducts: ErpProductOption[];
  trigger: React.ReactNode;
}) {
  return (
    <FormDialog
      key={product ? JSON.stringify(product) : "new"}
      trigger={trigger}
      title={product ? "Edit Sales SKU" : "Add Sales SKU"}
      action={saveSalesProduct}
    >
      {product && <input type="hidden" name="id" value={product.id} />}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="sp-sku">SKU</Label>
          <Input id="sp-sku" name="sku" defaultValue={product?.sku} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="sp-cat">Category</Label>
          <NativeSelect id="sp-cat" name="category" defaultValue={product?.category ?? "VERMICOMPOST"} required>
            {SALES_PRODUCT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {SALES_PRODUCT_CATEGORY_LABELS[c]}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="sp-name">Name</Label>
        <Input id="sp-name" name="name" defaultValue={product?.name} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="sp-erp">ERP product</Label>
        <NativeSelect id="sp-erp" name="productId" defaultValue={product?.productId ?? ""}>
          <option value="">— Not linked —</option>
          {erpProducts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.code}){p.hasFinishedGood ? "" : " — no finished-good item"}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="sp-unit">Unit</Label>
          <Input id="sp-unit" name="unit" defaultValue={product?.unit} placeholder="e.g. 50kg bag" required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="sp-pack">Pack size</Label>
          <Input id="sp-pack" name="packSize" defaultValue={product?.packSize ?? ""} />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div className="space-y-2">
          <Label htmlFor="sp-mrp">MRP (₹)</Label>
          <Input id="sp-mrp" name="mrp" type="number" min={0} step="0.01" defaultValue={product?.mrp} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="sp-dealer">Dealer (₹)</Label>
          <Input id="sp-dealer" name="dealerPrice" type="number" min={0} step="0.01" defaultValue={product?.dealerPrice ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="sp-dist">Distributor (₹)</Label>
          <Input id="sp-dist" name="distributorPrice" type="number" min={0} step="0.01" defaultValue={product?.distributorPrice ?? ""} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <Label htmlFor="sp-gst">GST %</Label>
          <Input id="sp-gst" name="gstPercent" type="number" min={0} max={100} step="0.01" defaultValue={product?.gstPercent ?? 5} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="sp-hsn">HSN</Label>
          <Input id="sp-hsn" name="hsnCode" defaultValue={product?.hsnCode ?? ""} />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="sp-desc">Description</Label>
        <Input id="sp-desc" name="description" defaultValue={product?.description ?? ""} />
      </div>
    </FormDialog>
  );
}
