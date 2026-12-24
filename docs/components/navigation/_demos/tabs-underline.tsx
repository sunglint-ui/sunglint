import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sunglint/components"

export default function TabsUnderlineDemo() {
  const [tab, setTab] = createSignal("overview")

  return (
    <Col minHeight={190} class="p-4 rounded-xl bg-surface border border-border">
      <Tabs value={tab()} onChange={setTab} variant="underline">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="deployments" ariaLabel="Deployments">
            Deployments
            <Row class="px-1.5 py-0.5 rounded-full bg-panel border border-border">
              <Text text="4" accessibility={false} class="text-xs text-muted-text" />
            </Row>
          </TabsTrigger>
          <TabsTrigger value="logs">Runtime Logs</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <Col class="gap-1">
            <Text text="Production Cluster" class="text-sm font-medium text-text" />
            <Text text="All 6 edge regions healthy · p99 frame time 4.2 ms." class="text-xs text-muted-text" />
          </Col>
        </TabsContent>

        <TabsContent value="deployments">
          <Col class="gap-1">
            <Text text="4 Active Rollouts" class="text-sm font-medium text-text" />
            <Text text="Latest release v2.4.1 promoted to 100% traffic 18 minutes ago." class="text-xs text-muted-text" />
          </Col>
        </TabsContent>

        <TabsContent value="logs">
          <Col class="gap-1">
            <Text text="Live Stream" class="text-sm font-medium text-text" />
            <Text text="[14:02:11] shader-cache warm (42 pipelines compiled in 9.1 ms)" class="text-xs text-muted-text" />
          </Col>
        </TabsContent>

        <TabsContent value="settings">
          <Col class="gap-1">
            <Text text="Environment Variables" class="text-sm font-medium text-text" />
            <Text text="12 encrypted secrets synced across Web and Desktop targets." class="text-xs text-muted-text" />
          </Col>
        </TabsContent>
      </Tabs>
    </Col>
  )
}
