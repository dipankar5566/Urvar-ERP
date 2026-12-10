import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/session";
import { getEmployeeDetail, getHrSettings } from "@/modules/hr/queries";
import { fmtMoney } from "@/lib/format";
import { PrintButton } from "@/components/print-button";

// Ported from D:\urvar-hr\server.js's /api/employees/:id/contract — a
// server-rendered, print-styled page, not a generated PDF file.
export default async function EmployeeContractPage({ params }: { params: Promise<{ employeeId: string }> }) {
  await requireCapability("hr");
  const { employeeId } = await params;
  const [employee, settings] = await Promise.all([getEmployeeDetail(employeeId), getHrSettings()]);
  if (!employee) notFound();

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-4 flex justify-end print:hidden">
        <PrintButton />
      </div>
      <div className="space-y-4 rounded-md border bg-card p-8 text-sm leading-relaxed print:border-none print:p-0">
        <div className="text-center">
          <h1 className="text-lg font-semibold">{settings.companyName}</h1>
          <p className="text-muted-foreground">{settings.companyAddress}</p>
        </div>
        <h2 className="text-center text-base font-semibold underline">Employment Contract</h2>

        <p>
          This agreement is made with <strong>{employee.name}</strong> (Employee ID:{" "}
          <strong>{employee.id}</strong>), residing at {employee.address || "—"}, appointed as{" "}
          <strong>{employee.role || "—"}</strong>, effective from <strong>{employee.joinDate}</strong>.
        </p>

        <table className="w-full border-collapse">
          <tbody>
            <Row label="PAN" value={employee.pan || "—"} />
            <Row label="Aadhaar" value={employee.aadhaar || "—"} />
            <Row label="Bank Account" value={employee.bankAccount || "—"} />
            <Row label="IFSC" value={employee.bankIfsc || "—"} />
            <Row label="Weekly Off" value={employee.weeklyOff || "—"} />
            <Row label="Basic Salary" value={fmtMoney(employee.basicSalary)} />
          </tbody>
        </table>

        <p>
          Either party may terminate this engagement by giving <strong>30 days&apos; written notice</strong>.
        </p>
        <p>
          The employee agrees to keep confidential all business, financial and operational
          information of the company, both during and after the term of this engagement.
        </p>

        <div className="mt-12 flex justify-between">
          <div>
            <div className="mb-8">Employee Signature</div>
            <div className="border-t pt-1 text-xs text-muted-foreground">{employee.name}</div>
          </div>
          <div>
            <div className="mb-8">For {settings.companyName}</div>
            <div className="border-t pt-1 text-xs text-muted-foreground">
              {settings.signatoryName}
              {settings.signatoryTitle ? `, ${settings.signatoryTitle}` : ""}
            </div>
          </div>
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
