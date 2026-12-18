import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getSalaryPaymentDetail, getHrSettings } from "@/modules/hr/queries";
import { PAYMENT_MODE_LABELS } from "@/modules/hr/types";
import { fmtMoney, fmtQty } from "@/lib/format";
import { PrintButton } from "@/components/print-button";

// Ported from D:\urvar-hr\server.js's /api/payments/:id/payslip — built
// only from the stored salary snapshot and its (non-voided) instalments,
// never recomputed, so a payslip always matches what was actually recorded
// even if attendance is edited afterward.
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
            <Row label="Employee ID" value={payment.employeeId} />
            <Row label="Employee" value={payment.employeeName} />
            <Row label="Designation" value={payment.employeeRole || "—"} />
            <Row
              label="Bank account"
              value={payment.bankAccountMasked ? `${payment.bankAccountMasked}${payment.bankIfsc ? ` (IFSC ${payment.bankIfsc})` : ""}` : "—"}
            />
          </tbody>
        </table>

        <table className="w-full border-collapse">
          <tbody>
            <Row label="Basic Salary" value={fmtMoney(payment.basicSalary)} />
            <Row label="Gross Salary" value={fmtMoney(payment.grossSalary)} />
            <Row label="Unpaid Days" value={fmtQty(payment.leaveDays)} />
            <Row label="Deductions" value={`− ${fmtMoney(payment.deductions)}`} />
            <Row label="Phone Recharge" value={fmtMoney(payment.phoneRecharge)} />
            {payment.advanceRecovered > 0 && <Row label="Advance Recovered" value={`− ${fmtMoney(payment.advanceRecovered)}`} />}
            <tr className="border-b font-semibold">
              <td className="w-40 py-1">Net Salary</td>
              <td className="py-1">{fmtMoney(payment.netSalary)}</td>
            </tr>
          </tbody>
        </table>

        <div>
          <h3 className="mb-1 font-semibold">Payments</h3>
          {payment.instalments.length === 0 ? (
            <p className="text-muted-foreground">Nothing paid yet.</p>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-1 font-normal">Date</th>
                  <th className="py-1 font-normal">Mode</th>
                  <th className="py-1 font-normal">Reference</th>
                  <th className="py-1 text-right font-normal">Amount</th>
                </tr>
              </thead>
              <tbody>
                {payment.instalments.map((i) => (
                  <tr key={i.id} className="border-b">
                    <td className="py-1">{i.paidDate}</td>
                    <td className="py-1">{PAYMENT_MODE_LABELS[i.mode]}</td>
                    <td className="py-1">{i.reference || "—"}</td>
                    <td className="py-1 text-right">{fmtMoney(i.amount)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="py-1" colSpan={3}>Total paid</td>
                  <td className="py-1 text-right">{fmtMoney(payment.amountPaid)}</td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        <table className="w-full border-collapse">
          <tbody>
            {payment.balance > 0 ? (
              <Row label="Balance Due" value={`${fmtMoney(payment.balance)}${payment.dueDate ? ` by ${payment.dueDate}` : ""}`} />
            ) : (
              <Row label="Status" value="Paid in full" />
            )}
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
