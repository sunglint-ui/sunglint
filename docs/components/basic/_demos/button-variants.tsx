import { Row } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function ButtonVariants() {
  return (
    <Row gap={8} align="center">
      <Button>Default</Button>
      <Button variant="secondary">Secondary</Button>
      <Button variant="outline">Outline</Button>
      <Button variant="ghost">Ghost</Button>
      <Button variant="destructive">Destructive</Button>
      <Button variant="link">Link</Button>
    </Row>
  )
}
