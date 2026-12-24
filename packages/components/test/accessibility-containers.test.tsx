/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Overlay, Row, Show, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import { Primitive } from "../src"

describe("Accessibility container roles, current state, and cross-node parentId", () => {
  test("propagates cross-node parentId through nested landmarks, respects Overlay boundaries, and supports within queries", () => {
    const [showNav, setShowNav] = createSignal(true)
    const [showDialog, setShowDialog] = createSignal(false)

    const app = render(() => (
      <Col padding={16} gap={8} width={420}>
        <Row
          accessibility={() => (showNav() ? { role: "navigation", label: "Primary Nav" } : false)}
          gap={8}
          height={32}
        >
          <Primitive.Link as={Row} ariaLabel="Docs" current="page" width={60} height={28}>
            <Text text="Docs" accessibility={false} />
          </Primitive.Link>
          <Primitive.Button as={Row} ariaLabel="Action" width={60} height={28}>
            <Text text="Action" accessibility={false} />
          </Primitive.Button>
        </Row>

        <Row accessibility={{ role: "navigation", label: "Footer Nav" }} gap={8} height={32}>
          <Primitive.Button as={Row} ariaLabel="Action" width={60} height={28}>
            <Text text="Action" accessibility={false} />
          </Primitive.Button>
        </Row>

        <Overlay open={showDialog()} placement={{ kind: "viewport", align: "center" }}>
          <Show when={showDialog()}>
            <Col accessibility={{ role: "dialog", label: "Confirm Modal" }} width={240} height={120} padding={12}>
              <Primitive.Button as={Row} ariaLabel="Action" width={80} height={28}>
                <Text text="Action" accessibility={false} />
              </Primitive.Button>
            </Col>
          </Show>
        </Overlay>
      </Col>
    ))

    try {
      const primaryNav = app.getByRole("navigation", { name: "Primary Nav" })
      const footerNav = app.getByRole("navigation", { name: "Footer Nav" })

      const docsLink = app.getByRole("link", { name: "Docs" })
      expect(docsLink.parentId).toBe(primaryNav.id)
      expect(docsLink.current).toBe("page")

      // Disambiguate identically named buttons via `within`
      const navAction = app.getByRole("button", { name: "Action", within: primaryNav })
      const footerAction = app.getByRole("button", { name: "Action", within: footerNav })
      expect(navAction.id).not.toBe(footerAction.id)
      expect(navAction.parentId).toBe(primaryNav.id)
      expect(footerAction.parentId).toBe(footerNav.id)

      // Dynamically disabling container clears descendant parentId on the next frame
      setShowNav(false)
      app.flush()
      expect(app.queryByRole("navigation", { name: "Primary Nav" })).toBeNull()
      expect(app.getByRole("link", { name: "Docs" }).parentId).toBeUndefined()

      // Re-enabling container restores descendant parentId
      setShowNav(true)
      app.flush()
      const restoredNav = app.getByRole("navigation", { name: "Primary Nav" })
      expect(app.getByRole("link", { name: "Docs" }).parentId).toBe(restoredNav.id)

      // Overlay dialog creates its own root container (parentId = undefined) and owns its inner button
      setShowDialog(true)
      app.flush()
      const dialog = app.getByRole("dialog", { name: "Confirm Modal" })
      expect(dialog.parentId).toBeUndefined()
      const modalAction = app.getByRole("button", { name: "Action", within: dialog })
      expect(modalAction.parentId).toBe(dialog.id)
    } finally {
      app.unmount()
    }
  })

  test("existing compound primitives publish WAI-ARIA container roles owning their items", () => {
    const [tab, setTab] = createSignal("overview")
    const [plan, setPlan] = createSignal("pro")
    const [radio, setRadio] = createSignal("a")

    const app = render(() => (
      <Col padding={16} gap={10} width={440}>
        <Primitive.Tabs value={tab()} onChange={setTab}>
          <Primitive.Tabs.List as={Row} ariaLabel="Account Tabs" gap={4} height={32}>
            <Primitive.Tabs.Tab as={Row} value="overview" ariaLabel="Overview" width={80} height={28} />
            <Primitive.Tabs.Tab as={Row} value="billing" ariaLabel="Billing" width={80} height={28} />
          </Primitive.Tabs.List>
          <Primitive.Tabs.Panel as={Col} value="overview" ariaLabel="Overview Panel" height={40}>
            <Primitive.Button as={Row} ariaLabel="Refresh" width={80} height={28} />
          </Primitive.Tabs.Panel>
        </Primitive.Tabs>

        <Primitive.RadioGroup as={Row} value={radio()} onChange={setRadio} ariaLabel="Size" gap={8} height={32}>
          <Primitive.Radio as={Row} value="a" ariaLabel="Small" width={60} height={28} />
          <Primitive.Radio as={Row} value="b" ariaLabel="Large" width={60} height={28} />
        </Primitive.RadioGroup>

        <Primitive.Select value={plan()} onChange={setPlan} defaultOpen ariaLabel="Plan">
          <Primitive.Select.Trigger as={Row} width={160} height={30} />
          <Primitive.Select.Content as={Col} width={160}>
            <Primitive.Select.Item as={Row} value="pro" label="Pro" height={28} />
          </Primitive.Select.Content>
        </Primitive.Select>

        <Primitive.Menu defaultOpen>
          <Primitive.Menu.Trigger as={Row} ariaLabel="More" width={80} height={28} />
          <Primitive.Menu.Content as={Col} ariaLabel="File Actions" width={160}>
            <Primitive.Menu.Item as={Row} label="Rename" height={28} />
          </Primitive.Menu.Content>
        </Primitive.Menu>
      </Col>
    ))

    try {
      const tablist = app.getByRole("tablist", { name: "Account Tabs" })
      const overviewTab = app.getByRole("tab", { name: "Overview", within: tablist })
      const billingTab = app.getByRole("tab", { name: "Billing", within: tablist })
      expect(overviewTab.parentId).toBe(tablist.id)
      expect(billingTab.parentId).toBe(tablist.id)

      const panel = app.getByRole("tabpanel", { name: "Overview Panel" })
      const refreshBtn = app.getByRole("button", { name: "Refresh", within: panel })
      expect(refreshBtn.parentId).toBe(panel.id)

      const radiogroup = app.getByRole("radiogroup", { name: "Size" })
      expect(app.getByRole("radio", { name: "Small", within: radiogroup }).parentId).toBe(radiogroup.id)
      expect(app.getByRole("radio", { name: "Large", within: radiogroup }).parentId).toBe(radiogroup.id)

      const listbox = app.getByRole("listbox", { name: "Plan" })
      expect(app.getByRole("option", { name: "Pro", within: listbox }).parentId).toBe(listbox.id)

      const menu = app.getByRole("menu", { name: "File Actions" })
      expect(app.getByRole("menuitem", { name: "Rename", within: menu }).parentId).toBe(menu.id)
    } finally {
      app.unmount()
    }
  })
})
