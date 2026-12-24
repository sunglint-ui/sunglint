import { Col, Row, Text } from "@sunglint/ui"
import { Icon, type IconifyIconData } from "@sunglint/components"

const HERO_CHECK: IconifyIconData = {
  width: 20,
  height: 20,
  body: `<path fill="currentColor" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"/>`,
}

const SVG_RINGS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/></svg>`

export default function IconAdaptersDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-4">
        <Row class="items-center gap-1.5">
          <Icon icon={HERO_CHECK} size="md" class="text-success" />
          <Text text="Iconify Object" class="text-xs text-text" />
        </Row>
        <Row class="items-center gap-1.5">
          <Icon icon={SVG_RINGS} size="lg" class="text-accent" />
          <Text text="Inline SVG" class="text-xs text-text" />
        </Row>
        <Row class="items-center gap-1.5">
          <Icon
            size="lg"
            color="warning"
            icon={(vec, _size, color) => {
              vec.beginPath()
              vec.moveTo(12, 3)
              vec.lineTo(21, 19)
              vec.lineTo(3, 19)
              vec.closePath()
              vec.stroke(color, { width: 2, join: "round" })
            }}
          />
          <Text text="VectorCanvas Fn" class="text-xs text-text" />
        </Row>
      </Row>
    </Col>
  )
}
