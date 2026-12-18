import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router"
import { Layout } from "@/components/layout"
import { AnalyticsPage } from "@/pages/analytics"
import { ModelsPage } from "@/pages/models"
import { AccountDetailPage } from "@/pages/account-detail"

import { AgentsPage } from "@/pages/agents"
import { KeysPage } from "@/pages/keys"
import { PlaygroundPage } from "@/pages/playground"
import { SettingsPage } from "@/pages/settings"

const root = createRootRoute({ component: Layout })
const page = (path: string, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => root, path, component })

// Old addresses of pages that are now part of another one
const moved = (path: string, to = "/keys", hash = "") =>
  createRoute({
    getParentRoute: () => root,
    path,
    beforeLoad: () => {
      throw redirect({ to, hash })
    },
  })

const routeTree = root.addChildren([
  moved("/", "/models"),
  page("/analytics", AnalyticsPage),
  page("/keys", KeysPage),
  page("/models", ModelsPage),
  page("/accounts/$id", AccountDetailPage),
  page("/agents", AgentsPage),
  page("/playground", PlaygroundPage),
  page("/settings", SettingsPage),
])

export const router = createRouter({ routeTree })
