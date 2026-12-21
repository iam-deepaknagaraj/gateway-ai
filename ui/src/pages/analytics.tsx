import { PageHeader } from "@/components/common"
import { HashTabs } from "@/components/hash-tabs"
import { UsageView } from "@/pages/usage"
import { RequestsView } from "@/pages/logs"
import { ServerLogsView } from "@/components/server-logs"
import { SessionsView } from "@/pages/sessions"
import { TestsView } from "@/components/tests-view"

/** What went through the gateway: how much, which requests, and which conversations. */
export function AnalyticsPage() {
  return (
    <>
      <PageHeader title="Analytics" description="How much you have used, every request, and the conversations your apps had." />
      <HashTabs
        tabs={[
          { id: "usage", label: "Usage", content: <UsageView /> },
          { id: "requests", label: "Requests", content: <RequestsView /> },
          { id: "sessions", label: "Sessions", content: <SessionsView /> },
          { id: "tests", label: "Tests", content: <TestsView /> },
          { id: "server", label: "Server events", content: <ServerLogsView /> },
        ]}
      />
    </>
  )
}
