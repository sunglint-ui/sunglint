import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Field, Input, Tabs, TabsContent, TabsList, TabsTrigger } from "@sunglint/components"

export default function TabsPillDemo() {
  const [tab, setTab] = createSignal("account")
  const [name, setName] = createSignal("Ada Lovelace")
  const [handle, setHandle] = createSignal("@ada")

  return (
    <Col minHeight={240} class="p-4 rounded-xl bg-surface border border-border">
      <Tabs value={tab()} onChange={setTab} maxWidth={440}>
        <TabsList fullWidth>
          <TabsTrigger value="account">Account</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="billing">Billing</TabsTrigger>
        </TabsList>

        <TabsContent value="account">
          <Col class="p-4 gap-3 rounded-lg bg-panel border border-border">
            <Field label="Display Name">
              <Input value={name()} onChange={setName} />
            </Field>
            <Field label="Username">
              <Input value={handle()} onChange={setHandle} />
            </Field>
          </Col>
        </TabsContent>

        <TabsContent value="security">
          <Col class="p-4 gap-2 rounded-lg bg-panel border border-border">
            <Text text="Two-Factor Authentication" class="text-sm font-medium text-text" />
            <Text
              text="Hardware keys and authenticator apps are active for all production workspaces."
              class="text-xs text-muted-text"
            />
            <Row class="pt-1">
              <Button size="sm" variant="outline">Manage Keys</Button>
            </Row>
          </Col>
        </TabsContent>

        <TabsContent value="billing">
          <Col class="p-4 gap-1.5 rounded-lg bg-panel border border-border">
            <Text text="Pro Workspace — $24 / month" class="text-sm font-medium text-text" />
            <Text text="Next invoice scheduled for May 1, 2027." class="text-xs text-muted-text" />
          </Col>
        </TabsContent>
      </Tabs>
    </Col>
  )
}
