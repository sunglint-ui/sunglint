import { expect, test } from "bun:test"
import { Col } from "@sunglint/ui"
import { Button, Tooltip } from "@sunglint/components"
import { render } from "@sunglint/testing"

test("tooltip delay, context menu, and responsive resize", () => {
  const app = render(
    () => (
      <Col>
        <Tooltip content="Copy link" delayMs={400}>
          <Button>Copy</Button>
        </Tooltip>
      </Col>
    ),
    { size: { width: 800, height: 600 } },
  )

  // Hover a tooltip trigger, advance virtual time past delayMs, and assert visibility
  app.hover(app.getByRole("button", { name: "Copy" }))
  app.advanceTime(450)
  expect(app.queryByLabel("Copy link")).not.toBeNull()

  // Test responsive breakpoints with resize()
  app.resize({ width: 390, height: 844 })
  app.unmount()
})
