import { AppSetup } from "@/components/app-setup"
import { PageHeader } from "@/components/common"
import { KeysList } from "@/components/keys-list"
import { HashTabs } from "@/components/hash-tabs"
import { useKeys } from "@/lib/queries"

/** Everything for pointing an app at the gateway: pick the app, copy its settings, and manage the keys. */
export function ConnectPage() {
  const keys = useKeys()
  const active = keys.data?.filter((k) => !k.revokedAt).length

  return (
    <>
      <PageHeader title="Connect" description="Point your editor, app or code at the gateway, and manage the keys they use." />
      <HashTabs
        tabs={[
          { id: "apps", label: "Set up an app", content: <AppSetup /> },
          { id: "keys", label: <>Your keys {active != null && <span className="text-xs text-muted-foreground tabular-nums">{active}</span>}</>, content: <KeysList /> },
        ]}
      />
    </>
  )
}
