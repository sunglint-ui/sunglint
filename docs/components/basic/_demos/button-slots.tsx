import { Col, Row } from "@sunglint/ui"
import { Button, Icon } from "@sunglint/components"
import { ArrowRight, Plus, Search, Trash2 } from "lucide"

export default function ButtonSlots() {
  return (
    <Col gap={10}>
      <Row gap={8} align="center">
        <Button><Icon icon={Plus} />New Project</Button>
        <Button variant="outline">Continue<Icon icon={ArrowRight} /></Button>
        <Button variant="secondary"><Icon icon={Search} />Search</Button>
        <Button variant="destructive" size="icon" ariaLabel="Delete"><Icon icon={Trash2} /></Button>
      </Row>
      <Button variant="secondary" width="100%">Full Width Action</Button>
    </Col>
  )
}
