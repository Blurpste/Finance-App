import { AppNav } from "@/components/AppNav";
import { DashboardClient } from "@/components/DashboardClient";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
      <AppNav />
      <DashboardClient />
    </div>
  );
}
