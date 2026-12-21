import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router"
import { Layout } from "@/components/layout"
import { AnalyticsPage } from "@/pages/analytics"
import { ModelsPage } from "@/pages/models"
import { ModelDetailPage } from "@/pages/model-detail"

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
  moved("/models", "/models/chat"),
  page("/models/detail", ModelDetailPage),
  page("/models/$kind", ModelsPage),
  page("/agents", AgentsPage),
  page("/playground", PlaygroundPage),
  page("/settings", SettingsPage),
])

export const router = createRouter({ routeTree })
