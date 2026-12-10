import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getSalaryPaymentDetail, getHrSettings } from "@/modules/hr/queries";
import { fmtMoney, fmtQty } from "@/lib/format";
import { PrintButton } from "@/components/print-button";

// Ported from D:\urvar-hr\server.js's /api/payments/:id/payslip — built
// only from the stored payment snapshot, never recomputed, so a payslip
// always matches what was actually recorded even if attendance is edited
// afterward.
export default async function PayslipPage({ params }: { params: Promise<{ paymentId: string }> }) {
  await requireCapability("hr");
  const { paymentId } = await params;
  const id = Number(paymentId);
  if (!Number.isFinite(id)) notFound();
  const [payment, settings] = await Promise.all([getSalaryPaymentDetail(id), getHrSettings()]);
  if (!payment) notFound();

  return (
    <div className="mx-auto max-w-xl">
      <div className="mb-4 flex justify-end print:hidden">
        <PrintButton />
      </div>
      <div className="space-y-4 rounded-md border bg-card p-8 text-sm leading-relaxed print:border-none print:p-0">
        <div className="text-center">
          <h1 className="text-lg font-semibold">{settings.companyName}</h1>
          <p className="text-muted-foreground">{settings.companyAddress}</p>
        </div>
        <h2 className="text-center text-base font-semibold underline">Payslip — {payment.workMonth}</h2>

        <table className="w-full border-collapse">
          <tbody>
            <Row label="Employee" value={payment.employeeName} />
            <Row label="Role" value={payment.employeeRole || "—"} />
            <Row label="Basic Salary" value={fmtMoney(payment.basicSalary)} />
            <Row label="Unpaid Days" value={fmtQty(payment.leaveDays)} />
            <Row label="Deductions" value={fmtMoney(payment.deductions)} />
            <Row label="Phone Recharge" value={fmtMoney(payment.phoneRecharge)} />
            <Row label="Gross Salary" value={fmtMoney(payment.grossSalary)} />
            <tr className="border-b font-semibold">
              <td className="w-40 py-1">Net Salary</td>
              <td className="py-1">{fmtMoney(payment.netSalary)}</td>
            </tr>
            <Row label="Amount Paid" value={fmtMoney(payment.amountPaid)} />
            <Row label="Balance" value={fmtMoney(payment.balance)} />
            <Row label="Paid Date" value={payment.paidDate} />
            {payment.dueDate && <Row label="Due Date" value={payment.dueDate} />}
            <Row label="Payment Type" value={payment.paymentType === "full" ? "Full" : "Partial"} />
            {payment.notes && <Row label="Notes" value={payment.notes} />}
          </tbody>
        </table>

        <div className="mt-12 text-right text-xs text-muted-foreground">
          {settings.signatoryName}
          {settings.signatoryTitle ? `, ${settings.signatoryTitle}` : ""} — {settings.companyName}
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <tr className="border-b">
      <td className="w-40 py-1 text-muted-foreground">{label}</td>
      <td className="py-1 font-medium">{value}</td>
    </tr>
  );
}
