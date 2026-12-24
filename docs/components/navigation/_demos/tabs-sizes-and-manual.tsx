import { Col, Text, createSignal } from "@sunglint/ui"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sunglint/components"

export default function TabsManualDemo() {
  const [tab, setTab] = createSignal("stable")

  return (
    <Col minHeight={170} class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text
        text="Manual mode: ArrowLeft / ArrowRight move focus without switching until Enter or Space is pressed."
        class="text-xs text-muted-text"
      />
      <Tabs value={tab()} onChange={setTab} size="sm" activationMode="manual">
        <TabsList>
          <TabsTrigger value="stable">Stable</TabsTrigger>
          <TabsTrigger value="beta">Beta</TabsTrigger>
          <TabsTrigger value="canary" disabled>Canary</TabsTrigger>
          <TabsTrigger value="lts">LTS</TabsTrigger>
        </TabsList>
        <TabsContent value="stable">
          <Text text="Channel: Stable (v2.4.1)" class="text-sm text-text" />
        </TabsContent>
        <TabsContent value="beta">
          <Text text="Channel: Beta (v2.5.0-beta.3)" class="text-sm text-text" />
        </TabsContent>
        <TabsContent value="lts">
          <Text text="Channel: Long-Term Support (v2.0.14)" class="text-sm text-text" />
        </TabsContent>
      </Tabs>
    </Col>
  )
}
