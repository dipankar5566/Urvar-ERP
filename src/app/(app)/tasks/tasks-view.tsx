"use client";

import Link from "next/link";
import { Droplets, AlertTriangle, CheckCircle2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MaintenanceDialog } from "../layout-map/maintenance-dialog";
import { ReadingDialog, CompleteStageButton } from "../production/stage-controls";
import { MAINTENANCE_TASK_LABELS } from "@/modules/layout/types";
import type { MyTasks } from "@/modules/tasks/queries";
import type { Item } from "@/modules/masters/types";
import { fmtDateTime } from "@/lib/dates";

// Phone-first: one column, large tap targets, nothing that needs a hover.
export function TasksView({
  tasks,
  isAdmin,
  rawMaterialItems,
  defaultBioEnzymeItemId,
}: {
  tasks: MyTasks;
  isAdmin: boolean;
  rawMaterialItems: Item[];
  defaultBioEnzymeItemId: number | null;
}) {
  const { stages, maintenance } = tasks;
  const nothing = stages.length === 0 && maintenance.length === 0;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold">My Tasks</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {isAdmin ? "All orders in progress" : "Orders you supervise"} — what needs doing today.
        </p>
      </div>

      {nothing && (
        <Card>
          <CardContent className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-success" /> Nothing due right now.
          </CardContent>
        </Card>
      )}

      {maintenance.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Bed maintenance due ({maintenance.length})</CardTitle>
          </CardHeader>
          <CardContent className="divide-y p-0">
            {maintenance.map((t) => (
              <div key={`${t.bedId}-${t.task}`} className="flex items-center gap-3 px-4 py-3">
                <Droplets className={`h-4 w-4 shrink-0 ${t.overdue ? "text-warning" : "text-muted-foreground"}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">
                    {MAINTENANCE_TASK_LABELS[t.task]} · Bed {t.bedCode}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {t.orderNo} · {t.overdue ? "overdue since" : "due"} {fmtDateTime(t.nextDueAt)}
                  </div>
                </div>
                {t.overdue && (
                  <Badge variant="outline" className="border-warning text-warning">
                    Overdue
                  </Badge>
                )}
                <MaintenanceDialog
                  bedId={t.bedId}
                  items={rawMaterialItems}
                  defaultItemId={defaultBioEnzymeItemId}
                  defaultTask={t.task}
                  trigger={<Button size="sm">Log</Button>}
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {stages.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Active stages ({stages.length})</CardTitle>
          </CardHeader>
          <CardContent className="divide-y p-0">
            {stages.map((s) => {
              const owesReading = s.requiresReadings && !s.readingToday;
              return (
                <div key={s.id} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/production/${s.orderId}`} className="text-sm font-medium hover:underline">
                      {s.orderNo}
                    </Link>
                    <span className="text-sm text-muted-foreground">
                      {s.productName} · {s.seq}. {s.name}
                    </span>
                    {owesReading && (
                      <Badge variant="outline" className="border-warning text-warning">
                        <AlertTriangle className="mr-1 h-3 w-3" /> No reading today
                      </Badge>
                    )}
                  </div>
                  {s.beds.length > 0 && (
                    <div className="text-xs text-muted-foreground">Beds: {s.beds.map((b) => b.code).join(", ")}</div>
                  )}
                  <div className="flex gap-2">
                    {s.requiresReadings && <ReadingDialog stageId={s.id} assignedBeds={s.beds} />}
                    <CompleteStageButton
                      stageId={s.id}
                      stageName={s.name}
                      missingReadings={s.requiresReadings && s.readingCount === 0}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
