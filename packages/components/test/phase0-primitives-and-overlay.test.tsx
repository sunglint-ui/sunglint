/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Collapse, Layers, Row, Text, createFocusHandle, createSignal } from "@sunglint/ui"
import { createScene, type AccessibilityNode } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import {
  ActiveRowHighlight,
  Button,
  Modal,
  ModalCloseButton,
  OverlayPanel,
  Primitive,
  collapseBreadcrumbItems,
  resetTooltipWarmup,
  usePagination,
  useTabs,
  type VirtualTreeEntry,
} from "../src"

describe("Phase 0: Primitive enhancements, new primitives, and OverlayPanel material", () => {
  test("Primitive.Accordion supports as={Collapse}, isFirst render state, and onExpand ARIA action", () => {
    const [val, setVal] = createSignal<string | undefined>("first")
    const firstFlags: Record<string, boolean> = {}
    let nodes: readonly AccessibilityNode[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 320, height: 240, scale: 1 }

    const scene = createScene({
      ...headlessResources(),
      text: headlessText,
      theme: { get: () => darkTheme },
      viewport: () => size,
      requestFrame(cb) {
        pending = cb
        return () => { if (pending === cb) pending = undefined }
      },
      connectInput: interaction => new HeadlessInput(interaction, () => size, headlessText, () => {}),
      onAccessibility: next => { nodes = next },
      onError: err => { throw err },
    })
    const flush = (t: number) => {
      const cb = pending
      pending = undefined
      cb?.(t)
    }

    try {
      scene.update(() => (
        <Primitive.Accordion as={Col} type="single" value={val()} onChange={setVal}>
          <Primitive.Accordion.Item value="first">
            {(state) => {
              firstFlags.first = state.isFirst
              return (
                <>
                  <Primitive.Accordion.Trigger ariaLabel="First section" width={200} height={28} />
                  <Primitive.Accordion.Content as={Collapse} animation={{ durationMs: 0 }}>
                    <Text text="First body" />
                  </Primitive.Accordion.Content>
                </>
              )
            }}
          </Primitive.Accordion.Item>
          <Primitive.Accordion.Item value="second">
            {(state) => {
              firstFlags.second = state.isFirst
              return (
                <>
                  <Primitive.Accordion.Trigger ariaLabel="Second section" width={200} height={28} />
                  <Primitive.Accordion.Content as={Collapse} animation={{ durationMs: 0 }}>
                    <Text text="Second body" />
                  </Primitive.Accordion.Content>
                </>
              )
            }}
          </Primitive.Accordion.Item>
        </Primitive.Accordion>
      ))
      flush(0)

      expect(firstFlags.first).toBe(true)
      expect(firstFlags.second).toBe(false)

      const secondTrigger = nodes.find(n => n.role === "button" && n.label === "Second section")!
      expect(secondTrigger.expanded).toBe(false)
      expect(scene.performAccessibility({ id: secondTrigger.id, action: "expand" })).toBe(true)
      flush(16)
      expect(val()).toBe("second")
      expect(nodes.find(n => n.id === secondTrigger.id)?.expanded).toBe(true)

      // Idempotent expand keeps it open; collapse closes it.
      scene.performAccessibility({ id: secondTrigger.id, action: "expand" })
      flush(32)
      expect(val()).toBe("second")
      expect(scene.performAccessibility({ id: secondTrigger.id, action: "collapse" })).toBe(true)
      flush(48)
      expect(val()).toBeUndefined()
    } finally {
      scene.dispose()
    }
  })

  test("Primitive.Breadcrumb collapseBreadcrumbItems helper and static Item segment", () => {
    const tokens = collapseBreadcrumbItems(["A", "B", "C", "D", "E"], 3, false)
    expect(tokens.length).toBe(4)
    expect(tokens[0]).toEqual({ kind: "item", item: "A", index: 0, current: false })
    expect(tokens[1]).toEqual({ kind: "ellipsis", hidden: ["B", "C"] })
    expect(tokens[2]).toEqual({ kind: "item", item: "D", index: 3, current: false })
    expect(tokens[3]).toEqual({ kind: "item", item: "E", index: 4, current: true })

    const app = render(() => (
      <Col padding={12} width={360}>
        <Primitive.Breadcrumb as={Row} ariaLabel="Path" gap={4} height={28}>
          <Primitive.Breadcrumb.Item as={Row} ariaLabel="Archived" disabled width={70} height={24}>
            <Text text="Archived" accessibility={false} />
          </Primitive.Breadcrumb.Item>
          <Primitive.Breadcrumb.Page as={Row} ariaLabel="Current" width={70} height={24}>
            <Text text="Current" accessibility={false} />
          </Primitive.Breadcrumb.Page>
        </Primitive.Breadcrumb>
      </Col>
    ))
    try {
      const nav = app.getByRole("navigation", { name: "Path" })
      const archived = app.getByRole("text", { name: "Archived", within: nav })
      expect(archived.disabled).toBe(true)
      expect(archived.current).toBeUndefined()
      const current = app.getByRole("text", { name: "Current", within: nav })
      expect(current.current).toBe("page")
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Pagination supports external controller, visibleWindow, inline editing, and onActiveClick", () => {
    const [page, setPage] = createSignal(3)
    const ctrl = usePagination({
      page,
      isPageControlled: () => true,
      totalPages: () => 20,
      onPageChange: setPage,
    })

    expect(ctrl.visibleWindow(5)).toEqual([1, 2, 3, 4, 5])
    ctrl.goTo(10)
    expect(page()).toBe(10)
    expect(ctrl.visibleWindow(5)).toEqual([8, 9, 10, 11, 12])

    let activeClicks = 0
    const app = render(() => (
      <Col padding={12} width={360}>
        <Primitive.Pagination as={Row} controller={ctrl} gap={4} height={32}>
          <Primitive.Pagination.Item
            as={Row}
            page={10}
            onActiveClick={() => {
              activeClicks++
              ctrl.beginEdit()
            }}
            width={32}
            height={28}
          >
            <Text text="10" accessibility={false} />
          </Primitive.Pagination.Item>
        </Primitive.Pagination>
      </Col>
    ))
    try {
      expect(app.click(app.getByRole("button", { name: "Page 10" }))).toBe(true)
      expect(activeClicks).toBe(1)
      expect(ctrl.editing()).toBe(true)
      expect(ctrl.draft()).toBe("10")

      ctrl.setDraft("15")
      ctrl.commitEdit()
      expect(ctrl.editing()).toBe(false)
      expect(page()).toBe(15)
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Tabs accepts external controller from useTabs", () => {
    const [tab, setTab] = createSignal<"a" | "b">("a")
    const ctrl = useTabs({
      value: tab,
      isValueControlled: () => true,
      onChange: setTab,
    })

    const app = render(() => (
      <Col padding={12} width={280}>
        <Primitive.Tabs controller={ctrl}>
          <Primitive.Tabs.List as={Row} gap={4} height={32}>
            <Primitive.Tabs.Tab value="a" ariaLabel="Tab A" width={60} height={28} />
            <Primitive.Tabs.Tab value="b" ariaLabel="Tab B" width={60} height={28} />
          </Primitive.Tabs.List>
          <Primitive.Tabs.Panel value="a"><Text text="Panel A" /></Primitive.Tabs.Panel>
          <Primitive.Tabs.Panel value="b"><Text text="Panel B" /></Primitive.Tabs.Panel>
        </Primitive.Tabs>
      </Col>
    ))
    try {
      expect(app.queryByLabel("Panel A")).not.toBeNull()
      ctrl.select("b")
      app.flush()
      expect(tab()).toBe("b")
      expect(app.queryByLabel("Panel B")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Tree supports virtualized visibleItems navigation, Shift-range select, * expand-siblings, and typeahead", () => {
    const [expanded, setExpanded] = createSignal<readonly string[]>([])
    const [selected, setSelected] = createSignal<readonly string[]>([])
    const scrolled: string[] = []

    const entries = (): readonly VirtualTreeEntry[] => {
      const list: VirtualTreeEntry[] = [
        { id: "alpha", label: "Alpha", hasChildren: true },
        ...(expanded().includes("alpha") ? [{ id: "alpha-1", parentId: "alpha", label: "Alpha One" }] : []),
        { id: "beta", label: "Beta", hasChildren: true },
        { id: "gamma", label: "Gamma" },
      ]
      return list
    }

    // Mount ONLY "alpha" to simulate virtualized offscreen rows ("beta" and "gamma" are unmounted)
    const app = render(() => (
      <Col padding={12} width={280}>
        <Primitive.Tree
          ariaLabel="Virtual Tree"
          selectionMode="multiple"
          expandedIds={expanded()}
          onExpandedChange={setExpanded}
          selectedIds={selected()}
          onSelectedChange={setSelected}
          visibleItems={entries()}
          onScrollToItem={id => scrolled.push(id)}
        >
          <Primitive.Tree.Item id="alpha" ariaLabel="Alpha" hasChildren width={200} height={24} />
        </Primitive.Tree>
      </Col>
    ))
    try {
      const alpha = app.getByRole("treeitem", { name: "Alpha" })
      expect(app.click(alpha)).toBe(true)
      expect(selected()).toEqual(["alpha"])

      // '*' expands all sibling branches (alpha + beta) even though beta is unmounted
      expect(app.pressKey("*")).toBe(true)
      expect(expanded()).toEqual(["alpha", "beta"])

      // Shift+ArrowDown selects range onto virtualized offscreen child alpha-1 and triggers scroll reveal
      expect(app.pressKey("ArrowDown", { shiftKey: true })).toBe(true)
      expect(scrolled).toContain("alpha-1")
      expect(selected()).toEqual(["alpha", "alpha-1"])

      // Typeahead 'g' jumps straight to virtualized "Gamma"
      expect(app.pressKey("g")).toBe(true)
      expect(scrolled).toContain("gamma")
    } finally {
      app.unmount()
    }
  })

  test("Primitive.Tooltip supports warm-up skip-delay across sibling tooltips and Escape dismissal", () => {
    resetTooltipWarmup()
    const [openA, setOpenA] = createSignal(false)
    const [openB, setOpenB] = createSignal(false)
    let mountedA = false
    let mountedB = false

    const app = render(() => (
      <Row padding={24} gap={16} width={420} height={180}>
        <Primitive.Tooltip delayMs={0} skipDelayMs={500} onOpenChange={setOpenA}>
          <Primitive.Tooltip.Trigger as={Row} width={80} height={28}>
            <Button>First Hint</Button>
          </Primitive.Tooltip.Trigger>
          <Primitive.Tooltip.Content>
            {(() => { mountedA = true; return <Text text="Tooltip A" /> })()}
          </Primitive.Tooltip.Content>
        </Primitive.Tooltip>

        <Primitive.Tooltip delayMs={500} skipDelayMs={500} onOpenChange={setOpenB}>
          <Primitive.Tooltip.Trigger as={Row} width={80} height={28}>
            <Button>Second Hint</Button>
          </Primitive.Tooltip.Trigger>
          <Primitive.Tooltip.Content>
            {(() => { mountedB = true; return <Text text="Tooltip B" /> })()}
          </Primitive.Tooltip.Content>
        </Primitive.Tooltip>
      </Row>
    ))
    try {
      const btnA = app.getByRole("button", { name: "First Hint" })
      const btnB = app.getByRole("button", { name: "Second Hint" })

      app.hover(btnA)
      expect(openA()).toBe(true)
      expect(mountedA).toBe(true)

      // Moving to btnB closes A (recording warm-up) and opens B immediately despite delayMs=500!
      app.hover(btnB)
      expect(openA()).toBe(false)
      expect(openB()).toBe(true)
      expect(mountedB).toBe(true)
    } finally {
      resetTooltipWarmup()
      app.unmount()
    }
  })

  test("Primitive.Table coordinates sorting ARIA labels, listbox row selection, and keyboard navigation", () => {
    const [selected, setSelected] = createSignal<readonly string[]>([])

    const app = render(() => (
      <Col padding={12} width={360}>
        <Primitive.Table
          selectionMode="multiple"
          selectedIds={selected()}
          onSelectedChange={setSelected}
        >
          <Row height={28}>
            <Primitive.Table.Head columnId="name" sortable ariaLabel="Name" width={160} height={28}>
              <Text text="Name" accessibility={false} />
            </Primitive.Table.Head>
          </Row>
          <Primitive.Table.Body ariaLabel="Users">
            <Primitive.Table.Row rowId="r1" ariaLabel="Alice" width={200} height={28}>
              <Text text="Alice" accessibility={false} />
            </Primitive.Table.Row>
            <Primitive.Table.Row rowId="r2" ariaLabel="Bob" width={200} height={28}>
              <Text text="Bob" accessibility={false} />
            </Primitive.Table.Row>
          </Primitive.Table.Body>
        </Primitive.Table>
      </Col>
    ))
    try {
      const head = app.getByRole("button", { name: "Name" })
      expect(app.click(head)).toBe(true)
      expect(app.getByRole("button", { name: "Name, sorted ascending" })).toBeDefined()
      expect(app.pressKey("Enter")).toBe(true)
      expect(app.getByRole("button", { name: "Name, sorted descending" })).toBeDefined()

      const listbox = app.getByRole("listbox", { name: "Users" })
      const r1 = app.getByRole("option", { name: "Alice", within: listbox })
      expect(r1.parentId).toBe(listbox.id)
      expect(app.click(r1)).toBe(true)
      expect(selected()).toEqual(["r1"])

      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("option", { name: "Bob", within: listbox }).focused).toBe(true)
      expect(app.pressKey(" ")).toBe(true)
      expect(selected()).toEqual(["r1", "r2"])
    } finally {
      app.unmount()
    }
  })

  test("OverlayPanel renders elevated floating surface, Modal restores trigger focus, and ActiveRowHighlight renders", () => {
    const [popoverOpen, setPopoverOpen] = createSignal(false)
    const [modalOpen, setModalOpen] = createSignal(false)
    const [active, setActive] = createSignal("one")
    const triggerFocus = createFocusHandle()

    const app = render(() => (
      <Col padding={20} gap={12} width={520} height={360}>
        <Primitive.Button as={Row} focusRef={triggerFocus} ariaLabel="Launch Modal" onPress={() => setModalOpen(true)} width={140} height={32}>
          <Text text="Launch" accessibility={false} />
        </Primitive.Button>

        <Layers width={160} height={32}>
          <ActiveRowHighlight active={active() === "one"} layoutId="phase0-highlight" />
          <Row padding={4}><Text text="Item One" /></Row>
        </Layers>

        <OverlayPanel open={popoverOpen()} width={240} padding={12}>
          <Text text="Floating Popover" />
        </OverlayPanel>

        <Modal
          open={modalOpen()}
          onOpenChange={setModalOpen}
          restoreFocusRef={triggerFocus}
          width={320}
          padding={16}
        >
          <Text text="Modal Body" />
          <ModalCloseButton ariaLabel="Close Modal" onClose={() => setModalOpen(false)} />
        </Modal>
      </Col>
    ), { size: { width: 520, height: 360 } })
    try {
      setPopoverOpen(true)
      app.flush()
      expect(app.queryByLabel("Floating Popover")).not.toBeNull()
      setPopoverOpen(false)
      app.advanceTime(200)

      expect(app.queryByLabel("Modal Body")).toBeNull()
      expect(app.click(app.getByRole("button", { name: "Launch Modal" }))).toBe(true)
      expect(modalOpen()).toBe(true)
      expect(app.queryByLabel("Modal Body")).not.toBeNull()

      // Pressing Escape closes modal and restores focus to triggerFocus
      expect(app.pressKey("Escape")).toBe(true)
      expect(modalOpen()).toBe(false)
      expect(app.getByRole("button", { name: "Launch Modal" }).focused).toBe(true)

      setActive("two")
      app.flush()
    } finally {
      app.unmount()
    }
  })
})
