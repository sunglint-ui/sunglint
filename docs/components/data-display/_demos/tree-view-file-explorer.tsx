import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, TreeView, collectBranchIds, type TreeNode } from "@sunglint/components"

const WORKSPACE_TREE: readonly TreeNode[] = [
  {
    id: "packages",
    label: "packages",
    meta: "3 dirs",
    children: [
      {
        id: "packages/ui",
        label: "ui",
        children: [
          { id: "packages/ui/scene.ts", label: "scene.ts", meta: "14 KB" },
          { id: "packages/ui/layout.ts", label: "layout.ts", meta: "28 KB" },
        ],
      },
      {
        id: "packages/components",
        label: "components",
        children: [
          { id: "packages/components/table.tsx", label: "table.tsx", meta: "18 KB" },
          { id: "packages/components/tree-view.tsx", label: "tree-view.tsx", meta: "15 KB" },
          { id: "packages/components/index.ts", label: "index.ts", meta: "3 KB" },
        ],
      },
      {
        id: "packages/tailwind",
        label: "tailwind",
        children: [
          { id: "packages/tailwind/theme.ts", label: "theme.ts", meta: "9 KB" },
        ],
      },
    ],
  },
  { id: "env", label: ".env.production", meta: "locked", disabled: true },
  { id: "package.json", label: "package.json", meta: "2 KB" },
  { id: "tsconfig.json", label: "tsconfig.json", meta: "1 KB" },
]

const ALL_BRANCHES = collectBranchIds(WORKSPACE_TREE)

export default function TreeViewExplorerDemo() {
  const [expanded, setExpanded] = createSignal<readonly string[]>(["packages", "packages/components"])
  const [selected, setSelected] = createSignal<readonly string[]>(["packages/components/tree-view.tsx"])

  return (
    <Col minHeight={480} class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text
          text={`Selected: ${selected()[0] ?? "none"}`}
          class="text-xs font-mono text-muted-text"
        />
        <Row class="items-center gap-1.5">
          <Button size="sm" variant="outline" onPress={() => setExpanded(ALL_BRANCHES)}>Expand All</Button>
          <Button size="sm" variant="ghost" onPress={() => setExpanded([])}>Collapse All</Button>
        </Row>
      </Row>
      <TreeView
        ariaLabel="Workspace files"
        nodes={WORKSPACE_TREE}
        expandedIds={expanded()}
        onExpandedChange={setExpanded}
        selectedIds={selected()}
        onSelectedChange={setSelected}
        maxWidth={440}
      />
    </Col>
  )
}
