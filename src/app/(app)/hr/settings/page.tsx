import { requireCapability } from "@/lib/session";
import { getHrSettings } from "@/modules/hr/queries";
import { SettingsView } from "./settings-view";

export default async function HrSettingsPage() {
  await requireCapability("hr");
  const settings = await getHrSettings();
  return <SettingsView settings={settings} />;
}
