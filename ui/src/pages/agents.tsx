import { AppSetup } from "@/components/app-setup"
import { PageHeader } from "@/components/common"

/** Pick the app you use, and get its settings filled in with your gateway key. */
export function AgentsPage() {
  return (
    <>
      <PageHeader title="Agents" description="Connect your editor, coding agent or code to the gateway. Create a key, pick your app and copy the settings. Two steps." />
      <AppSetup />
    </>
  )
}
