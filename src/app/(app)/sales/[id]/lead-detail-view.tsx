"use client";

import { useRef, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/form-dialog";
import { fmtMoney } from "@/lib/format";
import { fmtDateTime } from "@/lib/dates";
import { addLeadNote, createFollowUp, completeFollowUp, createTask, completeTask } from "@/modules/sales/actions";
import { convertLeadToCustomer } from "@/modules/customers/actions";
import { LEAD_STATUS_LABELS, LEAD_STATUS_VARIANT, STAGE_LABELS } from "@/modules/sales/badges";
import type { LeadDetail } from "@/modules/sales/queries";
import { FieldVisitWidget } from "@/components/field-visit-widget";
import type { FieldVisit } from "@/modules/field-visits/types";
import { LogCallWidget } from "@/components/log-call-widget";
import { CallButton } from "@/components/call-button";

function money(v: string | null): string {
  return v === null ? "—" : fmtMoney(Number(v));
}

function ConvertToCustomerButton({ leadId }: { leadId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function handleConvert() {
    startTransition(async () => {
      const result = await convertLeadToCustomer(leadId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Converted to customer");
      router.push(`/customers/${result.customerId}`);
    });
  }

  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={handleConvert}>
      <UserCheck className="mr-1 size-4" /> Convert to Customer
    </Button>
  );
}

export function LeadDetailView({
  detail,
  hasCrmIdentity,
  openFieldVisit,
}: {
  detail: LeadDetail;
  hasCrmIdentity: boolean;
  openFieldVisit: FieldVisit | null;
}) {
  const { lead, assignedToName, pipeline, stageHistory, activities, followUps, tasks } = detail;
  const [isPending, startTransition] = useTransition();
  const noteRef = useRef<HTMLFormElement>(null);
  const followUpRef = useRef<HTMLFormElement>(null);
  const taskRef = useRef<HTMLFormElement>(null);

  function submitNote(formData: FormData) {
    startTransition(async () => {
      const result = await addLeadNote(formData);
      if (result.ok) {
        toast.success("Note added");
        noteRef.current?.reset();
      } else toast.error(result.error);
    });
  }

  function submitFollowUp(formData: FormData) {
    startTransition(async () => {
      const result = await createFollowUp(formData);
      if (result.ok) {
        toast.success("Follow-up created");
        followUpRef.current?.reset();
      } else toast.error(result.error);
    });
  }

  function submitTask(formData: FormData) {
    startTransition(async () => {
      const result = await createTask(formData);
      if (result.ok) {
        toast.success("Task created");
        taskRef.current?.reset();
      } else toast.error(result.error);
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex items-center justify-between">
        <Link href="/sales" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Back to Sales
        </Link>
        {hasCrmIdentity && !lead.convertedAt && <ConvertToCustomerButton leadId={lead.id} />}
      </div>

      <div className="mb-4 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{lead.name}</h1>
          <p className="text-sm text-muted-foreground">
            {lead.leadNumber} · {lead.phone} · {lead.district}, {lead.state}
          </p>
          {lead.convertedAt && (
            <p className="mt-1 text-xs text-success">
              Converted to a customer on {fmtDateTime(lead.convertedAt)}.
            </p>
          )}
        </div>
        <div className="text-right">
          <Badge variant={LEAD_STATUS_VARIANT[lead.status]}>{LEAD_STATUS_LABELS[lead.status]}</Badge>
          {pipeline && <div className="mt-1 text-xs text-muted-foreground">Stage: {STAGE_LABELS[pipeline.stage]}</div>}
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 rounded-md border p-4 text-sm sm:grid-cols-4">
        <div>
          <div className="text-xs text-muted-foreground">Assigned To</div>
          <div>{assignedToName ?? "—"}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Estimated Value</div>
          <div>{money(lead.estimatedValue)}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Source</div>
          <div>{lead.source}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Customer Type</div>
          <div>{lead.customerType}</div>
        </div>
      </div>

      {!hasCrmIdentity && (
        <p className="mb-4 text-xs text-destructive">
          Your account isn&apos;t linked to a CRM identity — adding notes, follow-ups and tasks is disabled for you.
        </p>
      )}

      {hasCrmIdentity && (
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex-1">
            <h2 className="mb-2 font-medium">Field Visit</h2>
            <FieldVisitWidget leadId={lead.id} openVisit={openFieldVisit} />
          </div>
          <div>
            <h2 className="mb-2 font-medium">Calls</h2>
            <div className="flex gap-2">
              <CallButton leadId={lead.id} name={lead.name} />
              <LogCallWidget leadId={lead.id} />
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-6 sm:grid-cols-2">
        <section>
          <h2 className="mb-2 font-medium">Activity</h2>
          <form ref={noteRef} action={submitNote} className="mb-3 flex gap-2">
            <input type="hidden" name="leadId" value={lead.id} />
            <Textarea name="note" placeholder="Add a note…" className="min-h-9" required disabled={!hasCrmIdentity} />
            <Button type="submit" disabled={isPending || !hasCrmIdentity}>
              Add
            </Button>
          </form>
          <ul className="flex flex-col gap-2 text-sm">
            {activities.map(({ activity, createdByName }) => (
              <li key={activity.id} className="rounded border p-2">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{createdByName ?? "—"}</span>
                  <span>{fmtDateTime(activity.createdAt)}</span>
                </div>
                <div>{activity.description}</div>
              </li>
            ))}
            {activities.length === 0 && <li className="text-sm text-muted-foreground">No activity yet.</li>}
          </ul>

          {stageHistory.length > 0 && (
            <>
              <h2 className="mb-2 mt-4 font-medium">Stage History</h2>
              <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                {stageHistory.map(({ history, movedByName }) => (
                  <li key={history.id}>
                    {fmtDateTime(history.movedAt)} — {history.fromStage ?? "(none)"} → {history.toStage} by {movedByName ?? "—"}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section>
          <h2 className="mb-2 font-medium">Follow-ups</h2>
          <form ref={followUpRef} action={submitFollowUp} className="mb-3 flex flex-col gap-2 rounded border p-2">
            <input type="hidden" name="leadId" value={lead.id} />
            <div className="flex gap-2">
              <div className="flex-1">
                <Label className="text-xs">Due</Label>
                <Input type="datetime-local" name="dueAt" required disabled={!hasCrmIdentity} />
              </div>
              <div className="w-28">
                <Label className="text-xs">Priority</Label>
                <NativeSelect name="priority" defaultValue="MEDIUM" disabled={!hasCrmIdentity}>
                  <option value="LOW">Low</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="HIGH">High</option>
                </NativeSelect>
              </div>
            </div>
            <Textarea name="notes" placeholder="Notes (optional)" className="min-h-9" disabled={!hasCrmIdentity} />
            <Button type="submit" size="sm" disabled={isPending || !hasCrmIdentity}>
              Create Follow-up
            </Button>
          </form>
          <ul className="flex flex-col gap-2 text-sm">
            {followUps.map(({ followUp, assignedToName: fuName }) => (
              <li key={followUp.id} className="flex items-center justify-between rounded border p-2">
                <div>
                  <div>{fmtDateTime(followUp.dueAt)}</div>
                  <div className="text-xs text-muted-foreground">
                    {followUp.priority} · {fuName ?? "—"} · {followUp.status}
                  </div>
                </div>
                {followUp.status === "PENDING" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isPending}
                    onClick={() => startTransition(async () => { await completeFollowUp(followUp.id, lead.id); })}
                  >
                    Complete
                  </Button>
                )}
              </li>
            ))}
            {followUps.length === 0 && <li className="text-sm text-muted-foreground">No follow-ups.</li>}
          </ul>

          <h2 className="mb-2 mt-4 font-medium">Tasks</h2>
          <form ref={taskRef} action={submitTask} className="mb-3 flex flex-col gap-2 rounded border p-2">
            <input type="hidden" name="leadId" value={lead.id} />
            <Input name="title" placeholder="Task title" required disabled={!hasCrmIdentity} />
            <div className="flex gap-2">
              <Input type="datetime-local" name="dueAt" className="flex-1" disabled={!hasCrmIdentity} />
              <NativeSelect name="priority" defaultValue="MEDIUM" className="w-28" disabled={!hasCrmIdentity}>
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </NativeSelect>
            </div>
            <Button type="submit" size="sm" disabled={isPending || !hasCrmIdentity}>
              Create Task
            </Button>
          </form>
          <ul className="flex flex-col gap-2 text-sm">
            {tasks.map(({ task, assignedToName: taskAssignee }) => (
              <li key={task.id} className="flex items-center justify-between rounded border p-2">
                <div>
                  <div>{task.title}</div>
                  <div className="text-xs text-muted-foreground">
                    {task.priority} · {taskAssignee ?? "—"} · {task.status}
                    {task.dueAt && ` · due ${fmtDateTime(task.dueAt)}`}
                  </div>
                </div>
                {task.status === "OPEN" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isPending}
                    onClick={() => startTransition(async () => { await completeTask(task.id, lead.id); })}
                  >
                    Complete
                  </Button>
                )}
              </li>
            ))}
            {tasks.length === 0 && <li className="text-sm text-muted-foreground">No tasks.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}
