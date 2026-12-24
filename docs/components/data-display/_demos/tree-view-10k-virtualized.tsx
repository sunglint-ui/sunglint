import { Col, Row, Text, createScrollController } from "@sunglint/ui"
import { Button, TreeView, collectBranchIds, type TreeNode } from "@sunglint/components"

const BIG_TREE: readonly TreeNode[] = Array.from({ length: 100 }, (_, folderIdx) => ({
  id: `folder-${folderIdx}`,
  label: `module-${String(folderIdx).padStart(2, "0")}`,
  meta: "100 files",
  children: Array.from({ length: 100 }, (_, fileIdx) => ({
    id: `file-${folderIdx}-${fileIdx}`,
    label: `shader-${folderIdx}-${String(fileIdx).padStart(2, "0")}.wgsl`,
    meta: `${2 + ((folderIdx + fileIdx) % 18)} KB`,
  })),
}))

const ALL_BIG_BRANCHES = collectBranchIds(BIG_TREE)

export default function TreeViewVirtualizedDemo() {
  const controller = createScrollController()

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text text="10,100 expanded nodes · O(visible) mounted rows" class="text-xs text-muted-text" />
        <Row class="items-center gap-1.5">
          <Button size="sm" variant="outline" onPress={() => controller.scrollToStart()}>Top</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("file-50-25", { align: "center" })}>Jump #5,025</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollToEnd()}>Bottom</Button>
        </Row>
      </Row>
      <TreeView
        ariaLabel="Large shader tree"
        nodes={BIG_TREE}
        defaultExpandedIds={ALL_BIG_BRANCHES}
        size="sm"
        height={260}
        controller={controller}
      />
    </Col>
  )
}
