/** @jsxImportSource @sunglint/ui */
import { Text, createMemo, type Child } from "@sunglint/ui"
import { TreeView, type TreeNode } from "@sunglint/components"
import type { Workspace } from "./workspace"

/** Turn paths into a tree with the folders first. */
export function fileTree(paths: readonly string[], edited: ReadonlySet<string>): readonly TreeNode[] {
  interface Folder { readonly folders: Map<string, Folder>; readonly files: TreeNode[] }
  const create = (): Folder => ({ folders: new Map(), files: [] })
  const root = create()
  for (const path of paths) {
    const parts = path.split("/")
    const label = parts.pop()!
    let folder = root
    for (const part of parts) {
      let next = folder.folders.get(part)
      if (!next) folder.folders.set(part, next = create())
      folder = next
    }
    folder.files.push({ id: path, label, meta: edited.has(path) ? "●" : undefined })
  }
  const nodes = (folder: Folder, prefix: string): TreeNode[] => [
    ...[...folder.folders].map(([label, inner]) => ({ id: `${prefix}${label}/`, label, children: nodes(inner, `${prefix}${label}/`) })),
    ...folder.files,
  ]
  return nodes(root, "")
}

export function FileTree(props: { workspace: Workspace }): Child {
  const { workspace } = props
  const nodes = createMemo(() => fileTree(workspace.files(), new Set(workspace.edited())))
  const selected = () => {
    const tab = workspace.active()
    return tab?.kind === "file" ? [tab.path] : []
  }
  return (
    <TreeView
      nodes={nodes()} size="sm" bordered={false} grow={1} indent={14} ariaLabel="Files" selectedIds={selected()}
      renderTrailing={node => <Text text={node.meta ?? ""} class="text-xs text-warning" />}
      onActivate={node => { if (!node.children) void workspace.open(node.id) }}
    />
  )
}
