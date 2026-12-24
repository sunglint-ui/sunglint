/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Breadcrumb, BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbSeparator } from "../src"

describe("Breadcrumb", () => {
  test("renders shorthand items, invokes link callbacks, and expands collapsed middle items on ellipsis click", () => {
    const navigated: string[] = []

    const app = render(() => (
      <Col width={480} height={160} padding={16} gap={12}>
        <Breadcrumb
          maxItems={3}
          items={[
            { label: "Home", onPress: () => navigated.push("home") },
            { label: "Docs", onPress: () => navigated.push("docs") },
            { label: "Components", onPress: () => navigated.push("components") },
            { label: "Breadcrumb" },
          ]}
        />
      </Col>
    ))
    try {
      // Collapsed: Home / … / Components / Breadcrumb ("Docs" is hidden behind ellipsis)
      expect(app.getByRole("link", { name: "Home" })).toBeDefined()
      expect(app.queryByRole("link", { name: "Docs" })).toBeNull()
      expect(app.getByRole("link", { name: "Components" })).toBeDefined()
      const nav = app.getByRole("navigation", { name: "Breadcrumb" })
      const current = app.getByRole("text", { name: "Breadcrumb", within: nav })
      expect(current.current).toBe("page")
      expect(current.parentId).toBe(nav.id)

      // Click ellipsis expands full trail
      expect(app.click(app.getByRole("button", { name: "Show hidden path segments" }))).toBe(true)
      expect(app.getByRole("link", { name: "Docs" })).toBeDefined()

      // Clicking links fires callbacks
      expect(app.click(app.getByRole("link", { name: "Docs" }))).toBe(true)
      expect(app.click(app.getByRole("link", { name: "Home" }))).toBe(true)
      expect(navigated).toEqual(["docs", "home"])
    } finally {
      app.unmount()
    }
  })

  test("supports composable children with slash separator and disabled items", () => {
    let clicked = false

    const app = render(() => (
      <Col width={420} height={120} padding={16}>
        <Breadcrumb>
          <BreadcrumbItem onPress={() => { clicked = true }}>Workspace</BreadcrumbItem>
          <BreadcrumbSeparator kind="slash" />
          <BreadcrumbItem disabled onPress={() => { clicked = true }}>Restricted</BreadcrumbItem>
          <BreadcrumbSeparator kind="slash" />
          <BreadcrumbItem current>Settings</BreadcrumbItem>
        </Breadcrumb>
      </Col>
    ))
    try {
      expect(app.click(app.getByRole("link", { name: "Workspace" }))).toBe(true)
      expect(clicked).toBe(true)
      expect(app.queryByRole("link", { name: "Restricted" })).toBeNull()
      expect(app.queryByLabel("Settings")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class and classList overrides on Breadcrumb parts", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Breadcrumb class="gap-2 p-2 rounded-lg bg-panel" classList={{ "border border-accent/50": active() }}>
        <BreadcrumbItem
          onPress={() => {}}
          class="px-3 rounded-lg bg-surface text-accent"
        >
          Root
        </BreadcrumbItem>
        <BreadcrumbSeparator kind="slash" class="px-1" />
        <BreadcrumbEllipsis onPress={() => {}} class="rounded-full bg-surface" />
        <BreadcrumbSeparator kind="slash" />
        <BreadcrumbItem current>Current</BreadcrumbItem>
      </Breadcrumb>
    ))

    const rootRow = tree.root.children[0]
    const rootProps = rootRow.spec.props as Record<string, any>
    expect(rootProps.gap).toBe(8)
    expect(rootProps.padding).toBe(8)
    expect(rootProps.style.fill).toBe("panel")

    setActive(true)
    expect((rootRow.spec.props as Record<string, any>).style.border).toEqual({ width: 1, color: "accent/50" })

    const itemProps = rootRow.children[0].spec.props as Record<string, any>
    expect(itemProps.padding).toEqual({ left: 12, right: 12 })
    expect(itemProps.style.fill).toBe("surface")
    expect(itemProps.style.radius).toBe(8)
  })
})
