import { PageHeader } from "@/components/common"
import { HashTabs } from "@/components/hash-tabs"
import { UsageView } from "@/pages/usage"
import { RequestsView } from "@/pages/logs"
import { SessionsView } from "@/pages/sessions"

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
        ]}
      />
    </>
  )
}
