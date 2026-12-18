// Shared segment for every HR sub-page. It renders nothing of its own; it
// exists so HR actions can refresh the whole subtree with
// revalidatePath("/hr", "layout"). Navigation between sub-pages lives in the
// sidebar's HR group (src/components/app-shell.tsx). Each page still does its
// own requireCapability("hr").
export default function HrLayout({ children }: { children: React.ReactNode }) {
  return <div className="space-y-6">{children}</div>;
}
