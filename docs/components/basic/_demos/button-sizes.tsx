import { Row } from "@sunglint/ui"
import { Button, Icon } from "@sunglint/components"
import { Plus, X } from "lucide"

export default function ButtonSizes() {
  return (
    <Row gap={10} align="center">
      <Button size="sm" variant="outline">Small</Button>
      <Button size="md" variant="outline">Medium</Button>
      <Button size="lg" variant="outline">Large</Button>
      <Button size="icon" variant="outline" ariaLabel="Add"><Icon icon={Plus} /></Button>
      <Button size="icon-sm" variant="ghost" ariaLabel="Close"><Icon icon={X} /></Button>
    </Row>
  )
}
