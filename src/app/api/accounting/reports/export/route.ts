// Phase 4f part 4 — ported in spirit from D:\urvar-crm's own report export
// route and `src/app/api/reports/export/route.ts` (Sales reports, Phase 3e):
// CSV is hand-rolled (comma-join + quote escaping), XLSX reuses exceljs,
// PDF reuses the one shared tabular template (report-pdf.tsx). Downloads
// are the one documented exception to "mutations are Server Actions, not
// API routes" (AGENTS.md).
import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { requireCapability } from "@/lib/session";
import { getReportData, type AnyReportId } from "@/modules/accounting/queries";
import { toExportSheets } from "@/modules/accounting/report-export";
import { renderReportPdf } from "@/modules/accounting/report-pdf";

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows: Record<string, string | number>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(","), ...rows.map((row) => headers.map((h) => csvCell(row[h] ?? "")).join(","))];
  return lines.join("\n");
}

const one = (v: string | null) => v ?? undefined;

export async function GET(req: Request) {
  await requireCapability("accounts");

  const url = new URL(req.url);
  const reportId = url.searchParams.get("report") as AnyReportId | null;
  const format = url.searchParams.get("format") ?? "csv";
  if (!reportId) return new NextResponse("Missing report id", { status: 400 });

  const asOf = one(url.searchParams.get("asOf"));
  const from = one(url.searchParams.get("from"));
  const to = one(url.searchParams.get("to"));
  const accountId = one(url.searchParams.get("accountId"));
  const partyId = one(url.searchParams.get("partyId"));
  const partyType = url.searchParams.get("partyType") === "SUPPLIER" ? ("SUPPLIER" as const) : ("CUSTOMER" as const);
  const loanId = one(url.searchParams.get("loanId"));

  let data;
  try {
    data = await getReportData(reportId, {
      asOf: asOf ? new Date(asOf) : undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      accountId,
      partyId,
      partyType,
      loanId,
    });
  } catch {
    return new NextResponse("Unknown report", { status: 400 });
  }
  if (!data) return new NextResponse("Unknown report", { status: 400 });

  const sheets = toExportSheets(reportId, data);
  const filename = sheets[0]?.name.replace(/[^a-zA-Z0-9]+/g, "_") || reportId;

  if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    for (const sheet of sheets) {
      const ws = workbook.addWorksheet(sheet.name.slice(0, 31));
      if (sheet.rows.length > 0) {
        ws.columns = Object.keys(sheet.rows[0]).map((key) => ({ header: key, key }));
        ws.addRows(sheet.rows);
        ws.getRow(1).font = { bold: true };
      }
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

  if (format === "pdf") {
    const buffer = await renderReportPdf(sheets[0]?.name ?? reportId, `${from ?? ""} ${from && to ? "to" : ""} ${to ?? asOf ?? ""}`.trim(), sheets[0] ?? { name: reportId, rows: [] });
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}.pdf"`,
      },
    });
  }

  return new NextResponse(toCsv(sheets[0]?.rows ?? []), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}.csv"`,
    },
  });
}
