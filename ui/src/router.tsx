import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router"
import { Layout } from "@/components/layout"
import { DashboardPage } from "@/pages/dashboard"
import { ModelsPage } from "@/pages/models"
import { ProvidersPage } from "@/pages/providers"
import { ProviderDetailPage } from "@/pages/provider-detail"
import { AccountDetailPage } from "@/pages/account-detail"
import { RoutesPage } from "@/pages/routes"
import { OpenRouterCallbackPage } from "@/pages/oauth-openrouter"

import { ConnectPage } from "@/pages/connect"
import { KeysPage } from "@/pages/keys"
import { LogsPage } from "@/pages/logs"
import { SessionsPage } from "@/pages/sessions"
import { UsagePage } from "@/pages/usage"
import { PlaygroundPage } from "@/pages/playground"
import { SetupPage } from "@/pages/setup"
import { SettingsPage } from "@/pages/settings"
import { ProfilePage } from "@/pages/profile"

const root = createRootRoute({ component: Layout })
const page = (path: string, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component })

// Old addresses of pages that are now part of another one
const moved = (path: string, to = "/providers", hash = "") =>
  createRoute({
    getParentRoute: () => root,
    path,
    beforeLoad: () => {
      throw redirect({ to, hash })
    },
  })

const routeTree = root.addChildren([
  page("/", DashboardPage),
  moved("/my-providers"),
  page("/keys", KeysPage),
  page("/providers", ProvidersPage),
  page("/models", ModelsPage),
  page("/providers/$id", ProviderDetailPage),
  moved("/accounts"),
  moved("/accounts/new"),
  page("/accounts/$id", AccountDetailPage),
  page("/routes", RoutesPage),
  moved("/ide", "/connect"),
  page("/oauth/openrouter", OpenRouterCallbackPage),
  moved("/routes/auto", "/routes"),
  page("/connect", ConnectPage),
  page("/logs", LogsPage),
  page("/sessions", SessionsPage),
  page("/usage", UsagePage),
  page("/playground", PlaygroundPage),
  moved("/compare", "/playground", "compare"),
  page("/setup", SetupPage),
  moved("/users", "/settings", "users"),
  page("/profile", ProfilePage),
  page("/settings", SettingsPage),
])

export const router = createRouter({ routeTree })
