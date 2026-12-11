import { requireCapability } from "@/lib/session";
import { getCustomers } from "@/modules/customers/queries";
import { CustomersView } from "./customers-view";

export default async function CustomersPage() {
  const user = await requireCapability("sales");
  const customers = await getCustomers();
  return <CustomersView customers={customers} hasCrmIdentity={!!user.crmUserId} />;
}
