import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from "@tanstack/react-router";
import { AppLayout, PublicLayout } from "./layout";
import { OverviewPage } from "./overview";
import { ExperimentsPage } from "@/features/experiments/ExperimentsPage";
import { ExperimentDetailPage } from "@/features/experiments/ExperimentDetailPage";
import { ServicesPage } from "@/features/services/ServicesPage";
import { LibraryPage } from "@/features/library/LibraryPage";
import { PlaybooksPage } from "@/features/playbooks/PlaybooksPage";
import { FindingsPage } from "@/features/findings/FindingsPage";
import { ReportsPage } from "@/features/reports/ReportsPage";
import { AiSpendPage } from "@/features/ai-spend/AiSpendPage";
import { MonitoringPage } from "@/features/monitoring/MonitoringPage";
import { SchedulesPage } from "@/features/schedules/SchedulesPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { PublicReportPage } from "@/features/public-report/PublicReportPage";

const rootRoute = createRootRoute({ component: Outlet });

// Two sibling trees under the root. The authed tree renders AppLayout, which
// gates on a session; the public tree deliberately does not, so a shared
// report link works for someone with no account.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AppLayout,
});

const publicRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "public",
  component: PublicLayout,
});

const child = (path: string, component: () => JSX.Element) =>
  createRoute({ getParentRoute: () => appRoute, path, component });

const routeTree = rootRoute.addChildren([
  appRoute.addChildren([
    child("/", OverviewPage),
    child("/experiments", ExperimentsPage),
    createRoute({
      getParentRoute: () => appRoute,
      path: "/experiments/$experimentId",
      component: ExperimentDetailPage,
    }),
    child("/services", ServicesPage),
    child("/library", LibraryPage),
    child("/playbooks", PlaybooksPage),
    child("/findings", FindingsPage),
    child("/monitoring", MonitoringPage),
    child("/schedules", SchedulesPage),
    child("/reports", ReportsPage),
    child("/ai-spend", AiSpendPage),
    child("/settings", SettingsPage),
  ]),
  publicRoute.addChildren([
    createRoute({
      getParentRoute: () => publicRoute,
      path: "/r/$slug",
      component: PublicReportPage,
    }),
  ]),
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
