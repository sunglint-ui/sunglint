/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, For, Row, Show, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  Breadcrumb,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  DialogHeader,
  DialogTitle,
  Drawer,
  DrawerHeader,
  DrawerTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Pagination,
  Primitive,
  Radio,
  RadioGroup,
  Select,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../src"

describe("Primitive.Navigation", () => {
  test("publishes navigation landmark owning links with active/current semantics", () => {
    const [route, setRoute] = createSignal<"home" | "docs" | "pricing">("docs")

    const app = render(() => (
      <Col padding={16} width={360}>
        <Primitive.Navigation as={Row} ariaLabel="Main Navigation" gap={8} height={32}>
          <Primitive.Navigation.Link
            as={Row}
            ariaLabel="Home"
            active={route() === "home"}
            onPress={() => setRoute("home")}
            width={60}
            height={28}
          >
            <Text text="Home" accessibility={false} />
          </Primitive.Navigation.Link>
          <Primitive.Navigation.Link
            as={Row}
            ariaLabel="Docs"
            active={route() === "docs"}
            onPress={() => setRoute("docs")}
            width={60}
            height={28}
          >
            <Text text="Docs" accessibility={false} />
          </Primitive.Navigation.Link>
          <Primitive.Navigation.Link
            as={Text}
            text="Pricing"
            current={route() === "pricing" ? "step" : undefined}
            onPress={() => setRoute("pricing")}
          />
        </Primitive.Navigation>
      </Col>
    ))

    try {
      const nav = app.getByRole("navigation", { name: "Main Navigation" })
      const home = app.getByRole("link", { name: "Home", within: nav })
      const docs = app.getByRole("link", { name: "Docs", within: nav })
      const pricing = app.getByRole("link", { name: "Pricing", within: nav })

      expect(home.parentId).toBe(nav.id)
      expect(docs.parentId).toBe(nav.id)
      expect(pricing.parentId).toBe(nav.id)
      expect(home.current).toBeUndefined()
      expect(docs.current).toBe("page")

      expect(app.click(pricing)).toBe(true)
      expect(route()).toBe("pricing")
      expect(app.getByRole("link", { name: "Docs", within: nav }).current).toBeUndefined()
      expect(app.getByRole("link", { name: "Pricing", within: nav }).current).toBe("step")
    } finally {
      app.unmount()
    }
  })
})

describe("Primitive.Breadcrumb & built-in <Breadcrumb>", () => {
  test("Primitive.Breadcrumb owns links/page/ellipsis with current='page' and hides decorative separators", () => {
    const [expanded, setExpanded] = createSignal(false)
    let visited = ""

    const app = render(() => (
      <Col padding={16} width={420}>
        <Primitive.Breadcrumb as={Row} ariaLabel="File Path" gap={4} height={30}>
          <Primitive.Breadcrumb.Link as={Row} ariaLabel="Root" onPress={() => { visited = "root" }} width={48} height={24}>
            <Text text="Root" accessibility={false} />
          </Primitive.Breadcrumb.Link>
          <Primitive.Breadcrumb.Separator as={Row} width={12} height={24}>
            <Text text="/" accessibility={false} />
          </Primitive.Breadcrumb.Separator>
          <Show
            when={expanded()}
            fallback={
              <Primitive.Breadcrumb.Ellipsis
                as={Row}
                expanded={false}
                onExpand={() => setExpanded(true)}
                width={24}
                height={24}
              >
                <Text text="…" accessibility={false} />
              </Primitive.Breadcrumb.Ellipsis>
            }
          >
            <Primitive.Breadcrumb.Link as={Row} ariaLabel="Components" onPress={() => { visited = "components" }} width={80} height={24}>
              <Text text="Components" accessibility={false} />
            </Primitive.Breadcrumb.Link>
          </Show>
          <Primitive.Breadcrumb.Separator as={Row} width={12} height={24}>
            <Text text="/" accessibility={false} />
          </Primitive.Breadcrumb.Separator>
          <Primitive.Breadcrumb.Page as={Row} ariaLabel="Breadcrumb" width={80} height={24}>
            <Text text="Breadcrumb" accessibility={false} />
          </Primitive.Breadcrumb.Page>
        </Primitive.Breadcrumb>
      </Col>
    ))

    try {
      const nav = app.getByRole("navigation", { name: "File Path" })
      const rootLink = app.getByRole("link", { name: "Root", within: nav })
      const currentPage = app.getByRole("text", { name: "Breadcrumb", within: nav })
      expect(currentPage.current).toBe("page")
      expect(currentPage.parentId).toBe(nav.id)

      // Separator is excluded from accessibility tree
      expect(app.queryByLabel("/")).toBeNull()

      expect(app.click(rootLink)).toBe(true)
      expect(visited).toBe("root")

      // Ellipsis expands hidden segment
      const ellipsis = app.getByRole("button", { name: "Show hidden path segments", within: nav })
      expect(ellipsis.expanded).toBe(false)
      expect(app.click(ellipsis)).toBe(true)
      expect(expanded()).toBe(true)
      expect(app.getByRole("link", { name: "Components", within: nav }).parentId).toBe(nav.id)
    } finally {
      app.unmount()
    }
  })

  test("built-in <Breadcrumb> publishes navigation landmark, ariaLabel, and current='page'", () => {
    const app = render(() => (
      <Col padding={16} width={420}>
        <Breadcrumb
          ariaLabel="Workspace Trail"
          items={[
            { label: "Home", onPress: () => {} },
            { label: "Settings", onPress: () => {} },
            { label: "Security" },
          ]}
        />
      </Col>
    ))

    try {
      const nav = app.getByRole("navigation", { name: "Workspace Trail" })
      expect(app.getByRole("link", { name: "Home", within: nav }).parentId).toBe(nav.id)
      const current = app.getByRole("text", { name: "Security", within: nav })
      expect(current.current).toBe("page")
      expect(current.parentId).toBe(nav.id)
    } finally {
      app.unmount()
    }
  })
})

describe("Primitive.Pagination & built-in <Pagination>", () => {
  test("Primitive.Pagination calculates ellipsis tokens, sets current='page', and handles keyboard/step navigation", () => {
    const [page, setPage] = createSignal(5)

    const app = render(() => (
      <Col padding={16} width={520}>
        <Primitive.Pagination
          as={Row}
          page={page()}
          totalPages={12}
          onPageChange={setPage}
          ariaLabel="Results Pagination"
          gap={4}
          height={32}
        >
          {state => (
            <>
              <Primitive.Pagination.Prev as={Row} step="edge" width={28} height={28}>
                <Text text="«" accessibility={false} />
              </Primitive.Pagination.Prev>
              <Primitive.Pagination.Prev as={Row} width={28} height={28}>
                <Text text="‹" accessibility={false} />
              </Primitive.Pagination.Prev>
              <For each={state.items}>
                {tok => (
                  <Show
                    when={tok.kind === "page"}
                    fallback={
                      <Primitive.Pagination.Ellipsis as={Row} width={24} height={28}>
                        <Text text="…" accessibility={false} />
                      </Primitive.Pagination.Ellipsis>
                    }
                  >
                    <Primitive.Pagination.Item
                      as={Row}
                      page={(tok as { kind: "page"; page: number }).page}
                      width={28}
                      height={28}
                    >
                      <Text text={String((tok as { kind: "page"; page: number }).page)} accessibility={false} />
                    </Primitive.Pagination.Item>
                  </Show>
                )}
              </For>
              <Primitive.Pagination.Next as={Row} width={28} height={28}>
                <Text text="›" accessibility={false} />
              </Primitive.Pagination.Next>
              <Primitive.Pagination.Next as={Row} step="edge" width={28} height={28}>
                <Text text="»" accessibility={false} />
              </Primitive.Pagination.Next>
            </>
          )}
        </Primitive.Pagination>
      </Col>
    ))

    try {
      const nav = app.getByRole("navigation", { name: "Results Pagination" })
      const p5 = app.getByRole("button", { name: "Page 5", within: nav })
      expect(p5.current).toBe("page")
      expect(p5.parentId).toBe(nav.id)
      expect(app.getByRole("button", { name: "Page 4", within: nav }).current).toBeUndefined()
      expect(app.getByRole("button", { name: "Page 12", within: nav }).parentId).toBe(nav.id)

      // Next button advances page
      expect(app.click(app.getByRole("button", { name: "Next page", within: nav }))).toBe(true)
      expect(page()).toBe(6)
      expect(app.getByRole("button", { name: "Page 6", within: nav }).current).toBe("page")

      // Home jumps to first, End jumps to last
      expect(app.pressKey("Home")).toBe(true)
      expect(page()).toBe(1)
      expect(app.getByRole("button", { name: "Previous page", within: nav }).disabled).toBe(true)

      expect(app.pressKey("End")).toBe(true)
      expect(page()).toBe(12)
      expect(app.getByRole("button", { name: "Next page", within: nav }).disabled).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("built-in <Pagination> publishes navigation landmark and current='page'", () => {
    const [page, setPage] = createSignal(3)
    const app = render(() => (
      <Col padding={16} width={360}>
        <Pagination page={page()} totalPages={8} onPageChange={setPage} ariaLabel="Pages" />
      </Col>
    ))

    try {
      const nav = app.getByRole("navigation", { name: "Pages" })
      const active = app.getByRole("button", { name: "Page 3", within: nav })
      expect(active.current).toBe("page")
      expect(active.parentId).toBe(nav.id)
    } finally {
      app.unmount()
    }
  })
})

describe("Primitive.Dialog & built-in container alignment", () => {
  test("Primitive.Dialog auto-labels role='dialog' from Title, owns descendants, isolates modal, and restores focus", () => {
    const app = render(() => (
      <Col padding={16} width={400} height={300}>
        <Primitive.Dialog>
          <Primitive.Dialog.Trigger as={Row} ariaLabel="Delete Project" width={120} height={32}>
            <Text text="Delete Project" accessibility={false} />
          </Primitive.Dialog.Trigger>
          <Primitive.Dialog.Content as={Col} width={280} padding={16} gap={8}>
            <Primitive.Dialog.Title text="Confirm Deletion" />
            <Primitive.Dialog.Description text="This action cannot be undone." />
            <Primitive.Dialog.Close as={Row} ariaLabel="Cancel" width={80} height={28}>
              <Text text="Cancel" accessibility={false} />
            </Primitive.Dialog.Close>
          </Primitive.Dialog.Content>
        </Primitive.Dialog>
      </Col>
    ))

    try {
      const trigger = app.getByRole("button", { name: "Delete Project" })
      expect(trigger.expanded).toBe(false)
      expect(app.queryByRole("dialog")).toBeNull()

      // Open dialog
      expect(app.click(trigger)).toBe(true)
      const dialog = app.getByRole("dialog", { name: "Confirm Deletion" })
      const heading = app.getByRole("heading", { name: "Confirm Deletion", within: dialog })
      const closeBtn = app.getByRole("button", { name: "Cancel", within: dialog })
      expect(heading.parentId).toBe(dialog.id)
      expect(closeBtn.parentId).toBe(dialog.id)

      // Background trigger is isolated while modal dialog is open
      expect(app.queryByRole("button", { name: "Delete Project" })).toBeNull()

      // Close button dismisses and restores focus to trigger
      expect(app.click(closeBtn)).toBe(true)
      expect(app.queryByRole("dialog")).toBeNull()
      const restored = app.getByRole("button", { name: "Delete Project" })
      expect(restored.expanded).toBe(false)
      expect(restored.focused).toBe(true)

      // Reopen then dismiss via Escape -> restores focus to trigger
      expect(app.click(restored)).toBe(true)
      expect(app.getByRole("dialog", { name: "Confirm Deletion" })).toBeDefined()
      expect(app.pressKey("Escape")).toBe(true)
      expect(app.queryByRole("dialog")).toBeNull()
      expect(app.getByRole("button", { name: "Delete Project" }).focused).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("built-in Dialog, Drawer, DropdownMenu, ContextMenu, Tabs, Select, RadioGroup publish standard container roles", () => {
    const [tab, setTab] = createSignal("a")
    const [radio, setRadio] = createSignal("x")
    const [dialogOpen, setDialogOpen] = createSignal(false)
    const [drawerOpen, setDrawerOpen] = createSignal(false)

    const app = render(() => (
      <Col padding={16} gap={8} width={480} height={420}>
        <Tabs value={tab()} onChange={setTab}>
          <TabsList ariaLabel="Settings Tabs">
            <TabsTrigger value="a">General</TabsTrigger>
            <TabsTrigger value="b">Advanced</TabsTrigger>
          </TabsList>
          <TabsContent value="a" ariaLabel="General Tab">
            <Button>Save Settings</Button>
          </TabsContent>
        </Tabs>

        <RadioGroup ariaLabel="Theme Choice" value={radio()} onChange={setRadio}>
          <Radio value="x" ariaLabel="Light" />
          <Radio value="y" ariaLabel="Dark" />
        </RadioGroup>

        <Select
          ariaLabel="Region"
          defaultOpen
          options={[{ value: "us", label: "US East" }]}
        />

        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>
            <Button>Actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent ariaLabel="Item Actions">
            <DropdownMenuItem>Duplicate</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <ContextMenu>
          <ContextMenuTrigger>
            <Row width={100} height={24} accessibility={{ role: "button", label: "Canvas Area", onPress: () => {} }} />
          </ContextMenuTrigger>
          <ContextMenuContent ariaLabel="Canvas Menu">
            <ContextMenuItem>Inspect</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>

        <Dialog open={dialogOpen()} onOpenChange={setDialogOpen}>
          <DialogHeader>
            <DialogTitle>About Sunglint</DialogTitle>
          </DialogHeader>
          <Text text="Version 1.0" />
        </Dialog>

        <Drawer open={drawerOpen()} onOpenChange={setDrawerOpen}>
          <DrawerHeader>
            <DrawerTitle>Inspector Drawer</DrawerTitle>
          </DrawerHeader>
          <Text text="Properties" />
        </Drawer>
      </Col>
    ))

    try {
      const tablist = app.getByRole("tablist", { name: "Settings Tabs" })
      expect(app.getByRole("tab", { name: "General", within: tablist }).parentId).toBe(tablist.id)

      const panel = app.getByRole("tabpanel", { name: "General Tab" })
      expect(app.getByRole("button", { name: "Save Settings", within: panel }).parentId).toBe(panel.id)

      const rg = app.getByRole("radiogroup", { name: "Theme Choice" })
      expect(app.getByRole("radio", { name: "Light", within: rg }).parentId).toBe(rg.id)

      const lb = app.getByRole("listbox", { name: "Region" })
      expect(app.getByRole("option", { name: "US East", within: lb }).parentId).toBe(lb.id)

      const menu = app.getByRole("menu", { name: "Item Actions" })
      expect(app.getByRole("menuitem", { name: "Duplicate", within: menu }).parentId).toBe(menu.id)

      // Open Dialog and verify dialog container owns heading + close button
      setDialogOpen(true)
      app.flush()
      const dialog = app.getByRole("dialog", { name: "About Sunglint" })
      expect(app.getByRole("heading", { name: "About Sunglint", within: dialog }).parentId).toBe(dialog.id)
      expect(app.getByRole("button", { name: "Close", within: dialog }).parentId).toBe(dialog.id)
      setDialogOpen(false)
      app.flush()

      // Open Drawer and verify dialog container owns heading + close button once slide-in settles
      setDrawerOpen(true)
      app.flush()
      app.advanceTime(260)
      const drawer = app.getByRole("dialog", { name: "Inspector Drawer" })
      expect(app.getByRole("heading", { name: "Inspector Drawer", within: drawer }).parentId).toBe(drawer.id)
      expect(app.getByRole("button", { name: "Close", within: drawer }).parentId).toBe(drawer.id)
    } finally {
      app.unmount()
    }
  })
})
