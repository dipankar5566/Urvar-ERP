import { requireCapability } from "@/lib/session";
import { getCalls } from "@/modules/calls/queries";
import { CallsView } from "./calls-view";

export default async function CallsPage() {
  await requireCapability("sales");
  const calls = await getCalls();
  return <CallsView calls={calls} />;
}
