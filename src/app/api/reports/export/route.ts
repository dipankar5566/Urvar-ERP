// Ported from D:\urvar-crm\src\app\api\reports\export\route.ts. CSV is
// hand-rolled (comma-join + quote escaping) rather than CRM's papaparse —
// matches this repo's existing CSV export convention (inventory-view.tsx's
// exportLedgerCsv) instead of adding a new dependency for something this
// small. XLSX reuses exceljs, already a dependency (lead import, Phase 3b).
import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { requireCapability } from "@/lib/session";
import { parseReportFilters, getLeadsReport, getOrdersReport, getQuotationsReport } from "@/modules/reports/queries";

type ExportRow = Record<string, string | number>;

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: ExportRow[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(","), ...rows.map((row) => headers.map((h) => csvCell(row[h])).join(","))];
  return lines.join("\n");
}

async function buildRows(type: string, filters: ReturnType<typeof parseReportFilters>): Promise<{ rows: ExportRow[]; filename: string } | null> {
  if (type === "leads") {
    const { leads } = await getLeadsReport(filters);
    return {
      filename: "leads",
      rows: leads.map((l) => ({
        "Lead #": l.leadNumber,
        Name: l.name,
        Company: l.companyName ?? "",
        Phone: l.phone,
        State: l.state,
        District: l.district,
        Source: l.source,
        Status: l.status,
        "Estimated Value": Number(l.estimatedValue ?? 0),
        "Assigned To": l.assignedToName,
        "Created At": l.createdAt.slice(0, 10),
      })),
    };
  }
  if (type === "orders") {
    const { orders } = await getOrdersReport(filters);
    return {
      filename: "orders",
      rows: orders.map((o) => ({
        "Order #": o.orderNumber,
        Customer: o.customerName,
        "Customer #": o.customerNumber,
        State: o.state,
        District: o.district,
        Status: o.status,
        "Payment Status": o.paymentStatus,
        "Total Amount": Number(o.totalAmount),
        "Ordered At": o.orderedAt.slice(0, 10),
      })),
    };
  }
  if (type === "quotations") {
    const { quotations } = await getQuotationsReport(filters);
    return {
      filename: "quotations",
      rows: quotations.map((q) => ({
        "Quotation #": q.quotationNumber,
        "Customer/Lead": q.customerName ?? q.leadName ?? "—",
        Status: q.status,
        "Total Amount": Number(q.totalAmount),
        "Created By": q.createdByName ?? "—",
        "Created At": q.createdAt.slice(0, 10),
      })),
    };
  }
  return null;
}

export async function GET(req: Request) {
  await requireCapability("sales");

  const url = new URL(req.url);
  const type = url.searchParams.get("type") ?? "";
  const format = url.searchParams.get("format") ?? "csv";
  const filters = parseReportFilters({
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    state: url.searchParams.get("state") ?? undefined,
    repId: url.searchParams.get("repId") ?? undefined,
  });

  const result = await buildRows(type, filters);
  if (!result) {
    return new NextResponse("Unknown report type", { status: 400 });
  }
  const { rows, filename } = result;

  if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(filename);
    if (rows.length > 0) {
      sheet.columns = Object.keys(rows[0]).map((key) => ({ header: key, key }));
      sheet.addRows(rows);
      sheet.getRow(1).font = { bold: true };
    }
    const buffer = await workbook.xlsx.writeBuffer();
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}.xlsx"`,
      },
    });
  }

  return new NextResponse(toCsv(rows), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}.csv"`,
    },
  });
}
