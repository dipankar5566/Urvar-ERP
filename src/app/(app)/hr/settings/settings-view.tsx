"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { updateHrSettings } from "@/modules/hr/actions";
import type { HrSettings } from "@/modules/hr/types";
import { HrPageHeader } from "../hr-shared";

// A plain page form (the old Settings tab was a FormDialog forced open).
// Defaults are frozen on mount so the post-save revalidate doesn't change an
// uncontrolled field's defaultValue under Base UI.
export function SettingsView({ settings }: { settings: HrSettings }) {
  const [initial] = useState(settings);
  const [pending, startTransition] = useTransition();
  return (
    <div className="max-w-xl space-y-4">
      <HrPageHeader title="HR Settings" description="Used on payslips, contracts and in salary calculation." />
      <Card>
        <CardContent className="py-4">
          <form
            className="space-y-4"
            action={(fd) =>
              startTransition(async () => {
                const result = await updateHrSettings(fd);
                if (result.ok) toast.success("Settings saved");
                else toast.error(result.error);
              })
            }
          >
            <div className="space-y-2">
              <Label htmlFor="s-company">Company name</Label>
              <Input id="s-company" name="companyName" defaultValue={initial.companyName} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="s-address">Company address</Label>
              <Textarea id="s-address" name="companyAddress" defaultValue={initial.companyAddress} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="s-sig-name">Signatory name</Label>
                <Input id="s-sig-name" name="signatoryName" defaultValue={initial.signatoryName} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="s-sig-title">Signatory title</Label>
                <Input id="s-sig-title" name="signatoryTitle" defaultValue={initial.signatoryTitle} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="s-denom">Per-day salary denominator</Label>
                <Input id="s-denom" name="perDayDenominator" type="number" min={1} max={31} defaultValue={initial.perDayDenominator} required />
                <p className="text-xs text-muted-foreground">Basic salary ÷ this = one day&apos;s deduction.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="s-due">Balance due after (days)</Label>
                <Input id="s-due" name="balanceDueDays" type="number" min={0} max={60} defaultValue={initial.balanceDueDays} required />
                <p className="text-xs text-muted-foreground">A part-paid salary&apos;s remaining balance falls due this many days after it was recorded.</p>
              </div>
            </div>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
