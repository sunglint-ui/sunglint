import { Col } from "@sunglint/ui"
import { Slider } from "@sunglint/components"

export default function SliderDisabled() {
  return (
    <Col gap={12}>
      <Slider ariaLabel="Disabled single" value={40} disabled />
      <Slider ariaLabel="Disabled range" value={[25, 70]} disabled />
    </Col>
  )
}
