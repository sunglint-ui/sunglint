/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, Show, Text, createSignal } from "@sunglint/ui"
import { createScene, type AccessibilityNode } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { Primitive } from "../src"

describe("Phase F: Primitive.Tree & onExpand accessibility sugar (tree + treeitem)", () => {
  test("supports WAI-ARIA tree arrow-key expand/collapse/parent navigation and activation", () => {
    const [expanded, setExpanded] = createSignal<readonly string[]>([])
    const [selected, setSelected] = createSignal<readonly string[]>([])
    const activated: string[] = []

    const app = render(() => (
      <Col padding={16} width={280}>
        <Primitive.Tree
          ariaLabel="Project Files"
          expandedIds={expanded()}
          onExpandedChange={setExpanded}
          selectedIds={selected()}
          onSelectedChange={setSelected}
          onActivate={id => activated.push(id)}
          gap={2}
        >
          <Primitive.Tree.Item id="src" ariaLabel="src" hasChildren level={1} height={24}>
            {s => <Text text={`${s.expanded ? "v" : ">"} src`} accessibility={false} />}
          </Primitive.Tree.Item>
          <Show when={expanded().includes("src")}>
            <Primitive.Tree.Item id="index.ts" parentId="src" ariaLabel="index.ts" level={2} height={24}>
              <Text text="  index.ts" accessibility={false} />
            </Primitive.Tree.Item>
          </Show>
          <Primitive.Tree.Item id="README.md" ariaLabel="README.md" level={1} height={24}>
            <Text text="README.md" accessibility={false} />
          </Primitive.Tree.Item>
        </Primitive.Tree>
      </Col>
    ))

    try {
      expect(app.getByRole("tree", { name: "Project Files" })).toBeDefined()
      const srcItem = app.getByRole("treeitem", { name: "src" })
      expect(srcItem.level).toBe(1)
      expect(srcItem.expanded).toBe(false)
      expect(app.queryByRole("treeitem", { name: "index.ts" })).toBeNull()

      // Focus src via click (selects without expanding since expandOnClick=false by default)
      expect(app.click(srcItem)).toBe(true)
      expect(selected()).toEqual(["src"])
      expect(expanded()).toEqual([])

      // ArrowRight expands src
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(expanded()).toEqual(["src"])
      const indexItem = app.getByRole("treeitem", { name: "index.ts" })
      expect(indexItem.level).toBe(2)

      // Second ArrowRight moves focus into first child (index.ts)
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(app.getByRole("treeitem", { name: "index.ts" }).focused).toBe(true)

      // Enter activates and selects index.ts
      expect(app.pressKey("Enter")).toBe(true)
      expect(selected()).toEqual(["index.ts"])
      expect(activated).toEqual(["index.ts"])

      // ArrowLeft from leaf moves focus back to parent (src)
      expect(app.pressKey("ArrowLeft")).toBe(true)
      expect(app.getByRole("treeitem", { name: "src" }).focused).toBe(true)

      // Second ArrowLeft collapses src
      expect(app.pressKey("ArrowLeft")).toBe(true)
      expect(expanded()).toEqual([])
      expect(app.queryByRole("treeitem", { name: "index.ts" })).toBeNull()

      // ArrowDown moves to README.md
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("treeitem", { name: "README.md" }).focused).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("LLM / assistive technology decouples expand/collapse (onExpand) from selection (press)", () => {
    const [expanded, setExpanded] = createSignal<readonly string[]>([])
    const [selected, setSelected] = createSignal<readonly string[]>(["README.md"])
    let nodes: readonly AccessibilityNode[] = []
    let pending: ((now: number) => void) | undefined
    const size = { width: 280, height: 220, scale: 1 }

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
        <Primitive.Tree
          ariaLabel="Explorer"
          expandedIds={expanded()}
          onExpandedChange={setExpanded}
          selectedIds={selected()}
          onSelectedChange={setSelected}
        >
          <Primitive.Tree.Item id="src" ariaLabel="src" hasChildren level={1} width={200} height={24} />
          <Show when={expanded().includes("src")}>
            <Primitive.Tree.Item id="app.tsx" parentId="src" ariaLabel="app.tsx" level={2} width={200} height={24} />
          </Show>
          <Primitive.Tree.Item id="README.md" ariaLabel="README.md" level={1} width={200} height={24} />
        </Primitive.Tree>
      ))
      flush(0)

      const srcNode = nodes.find(n => n.role === "treeitem" && n.label === "src")!
      expect(srcNode.expanded).toBe(false)
      expect(srcNode.selected).toBe(false)

      // LLM calls expand -> expands src WITHOUT changing selection away from README.md!
      expect(scene.performAccessibility({ id: srcNode.id, action: "expand" })).toBe(true)
      flush(16)
      expect(expanded()).toEqual(["src"])
      expect(selected()).toEqual(["README.md"])
      expect(nodes.find(n => n.id === srcNode.id)?.expanded).toBe(true)

      // LLM selects newly revealed child app.tsx via press
      const appNode = nodes.find(n => n.role === "treeitem" && n.label === "app.tsx")!
      expect(appNode.level).toBe(2)
      expect(scene.performAccessibility({ id: appNode.id, action: "press" })).toBe(true)
      flush(32)
      expect(selected()).toEqual(["app.tsx"])

      // LLM calls collapse on src -> collapses WITHOUT changing selection!
      expect(scene.performAccessibility({ id: srcNode.id, action: "collapse" })).toBe(true)
      flush(48)
      expect(expanded()).toEqual([])
      expect(selected()).toEqual(["app.tsx"])
    } finally {
      scene.dispose()
    }
  })
})
