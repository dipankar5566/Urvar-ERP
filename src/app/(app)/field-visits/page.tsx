import { requireCapability } from "@/lib/session";
import { getFieldVisits } from "@/modules/field-visits/queries";
import { FieldVisitsView } from "./field-visits-view";

export default async function FieldVisitsPage() {
  await requireCapability("sales");
  const visits = await getFieldVisits();
  return <FieldVisitsView visits={visits} />;
}
