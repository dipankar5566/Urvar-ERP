import { Suspense } from "react";
import { DateRangeFilter } from "@/components/date-range-filter";
import { requireUser } from "@/lib/session";
import { parsePeriod } from "@/modules/dashboard/period";
import { visibleSections } from "@/modules/dashboard/sections";
import { FinanceSection } from "./sections/finance-section";
import { HrSection } from "./sections/hr-section";
import { InventorySection } from "./sections/inventory-section";
import { ProcurementSection } from "./sections/procurement-section";
import { ProductionSection } from "./sections/production-section";
import { QualitySection } from "./sections/quality-section";
import { SalesSection } from "./sections/sales-section";
import { SectionSkeleton } from "./sections/section-skeleton";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // One session lookup for the whole page; sections get the role as a prop and
  // re-check it themselves before running any query.
  const user = await requireUser();
  const period = parsePeriod(await searchParams);
  const key = `${period.range}-${period.current.from}-${period.current.to}`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Dashboard</h1>
        <p className="mt-1 text-sm text-muted-foreground">Welcome back, {user.name.split(" ")[0]}.</p>
      </div>

      <div className="space-y-1">
        <DateRangeFilter range={period.range} current={period.current} />
        <p className="text-xs text-muted-foreground">{period.label}</p>
      </div>

      {visibleSections(user.role).map((section) => {
        switch (section) {
          case "sales":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton cards={4} />}>
                <SalesSection period={period} role={user.role} />
              </Suspense>
            );
          case "finance":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton cards={4} />}>
                <FinanceSection period={period} role={user.role} />
              </Suspense>
            );
          case "production":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton cards={3} />}>
                <ProductionSection period={period} role={user.role} />
              </Suspense>
            );
          case "quality":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton />}>
                <QualitySection role={user.role} />
              </Suspense>
            );
          case "inventory":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton cards={3} />}>
                <InventorySection role={user.role} />
              </Suspense>
            );
          case "procurement":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton cards={4} />}>
                <ProcurementSection period={period} role={user.role} />
              </Suspense>
            );
          case "hr":
            return (
              <Suspense key={`${section}-${key}`} fallback={<SectionSkeleton cards={4} />}>
                <HrSection period={period} role={user.role} />
              </Suspense>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
