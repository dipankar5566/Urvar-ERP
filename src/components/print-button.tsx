"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

// Browser print → "Save as PDF", same approach as D:\urvar-hr's
// contract/payslip pages — no PDF library needed. Hidden on the printout
// itself via print:hidden.
export function PrintButton() {
  return (
    <Button onClick={() => window.print()} className="print:hidden">
      <Printer className="mr-2 h-4 w-4" />
      Print / Save as PDF
    </Button>
  );
}
