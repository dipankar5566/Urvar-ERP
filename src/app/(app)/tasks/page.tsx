import { asc } from "drizzle-orm";
import { db } from "@/db";
import { items } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { getMyTasks } from "@/modules/tasks/queries";
import { TasksView } from "./tasks-view";

export default async function TasksPage() {
  const user = await requireUser();
  const tasks = await getMyTasks(user);

  // Same bio-enzyme item picker inputs the site map's maintenance log uses.
  const rawMaterialItems = (await db.select().from(items).orderBy(asc(items.name))).filter(
    (i) => i.category === "raw_material" && i.active
  );
  const defaultBioEnzymeItemId =
    rawMaterialItems.find((i) => i.name.toLowerCase().includes("enzyme"))?.id ?? null;

  return (
    <TasksView
      tasks={tasks}
      isAdmin={user.role === "admin"}
      rawMaterialItems={rawMaterialItems}
      defaultBioEnzymeItemId={defaultBioEnzymeItemId}
    />
  );
}
