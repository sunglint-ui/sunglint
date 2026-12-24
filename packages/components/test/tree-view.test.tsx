/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Text, createScrollController, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { TreeView, collectBranchIds, flattenTree, type TreeNode } from "../src"

const FILES: readonly TreeNode[] = [
  {
    id: "src",
    label: "src",
    children: [
      {
        id: "components",
        label: "components",
        children: [
          { id: "button.tsx", label: "button.tsx" },
          { id: "table.tsx", label: "table.tsx" },
        ],
      },
      { id: "index.ts", label: "index.ts" },
    ],
  },
  { id: "locked", label: "locked.env", disabled: true },
  {
    id: "test",
    label: "test",
    children: [
      { id: "tree.test.tsx", label: "tree.test.tsx" },
    ],
  },
  { id: "package.json", label: "package.json" },
]

describe("TreeView", () => {
  test("custom row content follows the node and its state", () => {
    const [nodes, setNodes] = createSignal<readonly TreeNode[]>([{ id: "a", label: "a", children: [{ id: "b", label: "b" }] }])
    const app = render(
      () => (
        <TreeView
          nodes={nodes()}
          renderIcon={(node, state) => <Text text={`${node.id}:${state.expanded ? "open" : "closed"}`} />}
          renderTrailing={node => <Text text={`${node.id}:${node.meta ?? "none"}`} />}
        />
      ),
      { size: { width: 300, height: 400 } },
    )
    const labels = () => app.snapshot().map(node => node.label)
    expect(labels()).toContain("a:closed")
    expect(labels()).toContain("a:none")
    app.click(app.getByRole("treeitem", { name: "a" }))
    expect(labels()).toContain("a:open")
    setNodes([{ id: "a", label: "a", meta: "edited", children: [] }])
    app.advanceTime(16)
    expect(labels()).toContain("a:edited")
    app.unmount()
  })

  test("grow fills the free height, and a screen reader's press activates a row", () => {
    const activated: string[] = []
    const app = render(
      () => <Col width="100%" height="100%"><TreeView nodes={FILES} grow={1} onActivate={node => activated.push(node.id)} /></Col>,
      { size: { width: 300, height: 400 } },
    )
    expect(app.getByRole("tree").bounds.height).toBeGreaterThan(390)
    app.press(app.getByRole("treeitem", { name: "package.json" }))
    expect(activated).toEqual(["package.json"])
    app.unmount()
  })

  test("flattens visible nodes and collects branch IDs accurately", () => {
    expect(collectBranchIds(FILES)).toEqual(["src", "components", "test"])

    const collapsed = flattenTree(FILES, new Set())
    expect(collapsed.map(r => `${r.depth}:${r.node.id}`)).toEqual([
      "0:src", "0:locked", "0:test", "0:package.json",
    ])

    const expanded = flattenTree(FILES, new Set(["src", "components"]))
    expect(expanded.map(r => `${r.depth}:${r.node.id}`)).toEqual([
      "0:src", "1:components", "2:button.tsx", "2:table.tsx", "1:index.ts", "0:locked", "0:test", "0:package.json",
    ])
  })

  test("expands/collapses on click, exposes treeitem level/expanded/selected, and skips disabled nodes", () => {
    const [selected, setSelected] = createSignal<readonly string[]>([])

    const app = render(() => (
      <Col width={320} height={360} padding={12}>
        <TreeView
          ariaLabel="Project files"
          nodes={FILES}
          selectedIds={selected()}
          onSelectedChange={setSelected}
        />
      </Col>
    ))
    try {
      expect(app.getByRole("tree", { name: "Project files" })).toBeDefined()
      const src = app.getByRole("treeitem", { name: "src" })
      expect(src.level).toBe(1)
      expect(src.expanded).toBe(false)
      expect(app.queryByRole("treeitem", { name: "components" })).toBeNull()

      // Clicking branch selects and expands it
      expect(app.click(src)).toBe(true)
      expect(selected()).toEqual(["src"])
      expect(app.getByRole("treeitem", { name: "src" }).expanded).toBe(true)
      const comp = app.getByRole("treeitem", { name: "components" })
      expect(comp.level).toBe(2)

      // Expand nested branch -> depth 3 leaf appears
      expect(app.click(comp)).toBe(true)
      const btnFile = app.getByRole("treeitem", { name: "button.tsx" })
      expect(btnFile.level).toBe(3)
      expect(btnFile.expanded).toBeUndefined()

      // Clicking leaf selects it
      expect(app.click(btnFile)).toBe(true)
      expect(selected()).toEqual(["button.tsx"])
      expect(app.getByRole("treeitem", { name: "button.tsx" }).selected).toBe(true)

      // Disabled item ignores clicks
      const locked = app.getByRole("treeitem", { name: "locked.env" })
      expect(locked.disabled).toBe(true)
      app.click(locked)
      expect(selected()).toEqual(["button.tsx"])
    } finally {
      app.unmount()
    }
  })

  test("supports full WAI-ARIA keyboard navigation (Arrows, Home/End, Enter/Space, *, typeahead)", () => {
    const activated: string[] = []
    const [expanded, setExpanded] = createSignal<readonly string[]>([])
    const [selected, setSelected] = createSignal<readonly string[]>([])

    const app = render(() => (
      <Col width={320} height={360} padding={12}>
        <TreeView
          ariaLabel="Files"
          nodes={FILES}
          expandedIds={expanded()}
          onExpandedChange={setExpanded}
          selectedIds={selected()}
          onSelectedChange={setSelected}
          onActivate={node => activated.push(node.id)}
        />
      </Col>
    ))
    try {
      // Tab focuses the tree container (initial focus lands on first enabled row "src")
      expect(app.pressKey("Tab")).toBe(true)
      expect(app.getByRole("tree", { name: "Files" }).focused).toBe(true)

      // ArrowRight on collapsed "src" expands it
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(expanded()).toEqual(["src"])

      // ArrowRight on expanded "src" moves focus to its first child "components"
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(app.pressKey(" ")).toBe(true)
      expect(selected()).toEqual(["components"])

      // ArrowLeft on collapsed "components" jumps focus back to parent "src"
      expect(app.pressKey("ArrowLeft")).toBe(true)
      // ArrowLeft on expanded "src" collapses it
      expect(app.pressKey("ArrowLeft")).toBe(true)
      expect(expanded()).toEqual([])

      // ArrowDown skips disabled "locked.env" -> lands on "test"
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey(" ")).toBe(true)
      expect(selected()).toEqual(["test"])

      // "*" expands all sibling branches at root level ("src" and "test")
      expect(app.pressKey("*")).toBe(true)
      expect(expanded()).toEqual(["src", "test"])

      // End -> "package.json", Enter activates it
      expect(app.pressKey("End")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(selected()).toEqual(["package.json"])
      expect(activated).toEqual(["package.json"])

      // Home -> "src", typeahead "t" -> jumps to "test"
      expect(app.pressKey("Home")).toBe(true)
      expect(app.pressKey("t")).toBe(true)
      expect(app.pressKey(" ")).toBe(true)
      expect(selected()).toEqual(["test"])
    } finally {
      app.unmount()
    }
  })

  test("supports checkable multi-select and chevron-only expansion when expandOnClick={false}", () => {
    const [selected, setSelected] = createSignal<readonly string[]>([])

    const app = render(() => (
      <Col width={320} height={320} padding={12}>
        <TreeView
          nodes={FILES}
          selectionMode="multiple"
          checkable
          expandOnClick={false}
          selectedIds={selected()}
          onSelectedChange={setSelected}
        />
      </Col>
    ))
    try {
      const srcRow = app.getByRole("treeitem", { name: "src" })

      // Clicking the right half of "src" selects without expanding
      app.click({ x: srcRow.bounds.x + srcRow.bounds.width - 20, y: srcRow.bounds.y + srcRow.bounds.height / 2 })
      expect(selected()).toEqual(["src"])
      expect(app.getByRole("treeitem", { name: "src" }).expanded).toBe(false)

      // Clicking the chevron area on the left expands without deselecting
      app.click({ x: srcRow.bounds.x + 14, y: srcRow.bounds.y + srcRow.bounds.height / 2 })
      expect(app.getByRole("treeitem", { name: "src" }).expanded).toBe(true)
      expect(selected()).toEqual(["src"])

      // Checking another row adds it to multi-selection
      expect(app.click(app.getByRole("checkbox", { name: "Select package.json" }))).toBe(true)
      expect(selected()).toEqual(["src", "package.json"])
    } finally {
      app.unmount()
    }
  })

  test("virtualizes 10,000 nodes via custom layout protocol and jumps with controller.scrollTo", () => {
    const controller = createScrollController()
    const bigTree: TreeNode[] = Array.from({ length: 100 }, (_, g) => ({
      id: `folder-${g}`,
      label: `Folder ${g}`,
      children: Array.from({ length: 100 }, (_, f) => ({
        id: `file-${g}-${f}`,
        label: `file-${g}-${f}.ts`,
      })),
    }))
    const allExpanded = collectBranchIds(bigTree)

    const app = render(() => (
      <Col width={320} height={260} padding={10}>
        <TreeView
          nodes={bigTree}
          defaultExpandedIds={allExpanded}
          height={240}
          size="sm"
          controller={controller}
        />
      </Col>
    ), { size: { width: 320, height: 260 } })
    try {
      // Total visible rows = 10,100; only first viewport + overscan mounted
      expect(app.queryByRole("treeitem", { name: "Folder 0" })).not.toBeNull()
      expect(app.queryByRole("treeitem", { name: "file-50-25.ts" })).toBeNull()

      // Jump directly to file-50-25
      controller.scrollTo("file-50-25", { align: "center" })
      app.flush()
      app.flush()
      expect(app.queryByRole("treeitem", { name: "file-50-25.ts" })).not.toBeNull()
      expect(app.queryByRole("treeitem", { name: "Folder 0" })).toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class and classList overrides on TreeView container", () => {
    const [accent, setAccent] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <TreeView
        nodes={FILES}
        class="rounded-2xl bg-panel p-2"
        classList={{ "border border-accent/50": accent() }}
      />
    ))

    const rootTree = tree.root.children[0]
    const treeProps = rootTree.spec.props as Record<string, any>
    expect(treeProps.style.radius).toBe(16)
    expect(treeProps.style.fill).toBe("panel")
    expect(treeProps.padding).toBe(8)

    setAccent(true)
    expect((rootTree.spec.props as Record<string, any>).style.border).toEqual({ width: 1, color: "accent/50" })
  })
})
