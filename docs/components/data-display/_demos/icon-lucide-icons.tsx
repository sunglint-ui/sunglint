import { Col, Row, Text } from "@sunglint/ui"
import { Button, Icon } from "@sunglint/components"
import { Bell, Check, ChevronRight, Download, Search, Settings, Sparkles, Trash2 } from "lucide"

export default function IconLucideDemo() {
  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-4">
        <Icon icon={Search} />
        <Icon icon={Bell} class="text-accent" />
        <Icon icon={Sparkles} color="warning" />
        <Icon icon={Check} color="success" />
        <Icon icon={Trash2} color="danger" />
        <Icon icon={Settings} disabled />
      </Row>

      <Row class="items-center gap-2">
        <Button><Icon icon={Download} />Download</Button>
        <Button variant="outline">Settings<Icon icon={ChevronRight} /></Button>
        <Button variant="destructive" size="icon" ariaLabel="Delete item"><Icon icon={Trash2} /></Button>
        <Button variant="ghost" size="icon" ariaLabel="Settings"><Icon icon={Settings} /></Button>
      </Row>
      <Text text="Lucide IconNodes compile directly to VectorCanvas strokes with live theme colors." class="text-xs text-muted-text" />
    </Col>
  )
}
