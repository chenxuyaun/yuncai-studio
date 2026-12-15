import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import AppRoot from "./AppRoot";
import HomeDashboard from "./HomeDashboard";
import { LoginPage } from "./pages/LoginPage";
import LiveDialoguePage from "./redesign/LiveDialoguePage";
import SourceDesignApp from "./redesign/SourceDesignApp";
import "./redesign/source-design.css";

const rootRoute = createRootRoute({
  component: () => <AppRoot><Outlet /></AppRoot>,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: LiveDialoguePage,
});

const legacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/legacy",
  component: HomeDashboard,
});

const prototypeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/prototype",
  component: SourceDesignApp,
});

const pageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/$pageId",
  component: HomeDashboard,
});

const botRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bots/$botId",
  component: BotDialogueRoute,
});

function BotDialogueRoute() {
  const { botId } = botRoute.useParams();
  return <LiveDialoguePage initialBotId={botId} />;
}

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginRouteView,
});

function LoginRouteView() {
  return (
    <LoginPage
      onDone={() => {
        void appRouter.navigate({ to: "/" });
      }}
    />
  );
}

const routeTree = rootRoute.addChildren([indexRoute, loginRoute, legacyRoute, prototypeRoute, botRoute, pageRoute]);

export const appRouter = createRouter({
  routeTree,
  defaultNotFoundComponent: HomeDashboard,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof appRouter;
  }
}
