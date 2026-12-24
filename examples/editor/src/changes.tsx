/** @jsxImportSource @sunglint/ui */
import { Row, Show, Text, createEffect, createSignal, onCleanup, type Child } from "@sunglint/ui"
import { CodeDiff, type CodeDiffViewMode } from "@sunglint/components"
import type { FileChange } from "./repository"
import { SelectList } from "./select-list"
import { Message, PathLabel } from "./parts"
import { changeTab, type ChangeTab } from "./tabs"
import type { Comparison, Workspace } from "./workspace"

const letters = { added: "A", modified: "M", deleted: "D" } as const
export const changeRowHeight = 32

export function ChangeRow(props: { change: FileChange }): Child {
  const kind = () => props.change.kind
  return (
    <Row grow={1} minWidth={0} height={changeRowHeight} class="items-center gap-2.5 px-2">
      <Row
        width={18} height={18} shrink={0} class="items-center justify-center rounded"
        classList={{ "bg-success/15": kind() === "added", "bg-warning/15": kind() === "modified", "bg-danger/15": kind() === "deleted" }}
      >
        <Text
          text={letters[kind()]} class="text-[11px] font-semibold"
          classList={{ "text-success": kind() === "added", "text-warning": kind() === "modified", "text-danger": kind() === "deleted" }}
        />
      </Row>
      <PathLabel path={props.change.path} />
    </Row>
  )
}

/** The files that differ from the last commit. */
export function ChangeList(props: { workspace: Workspace }): Child {
  const { workspace } = props
  const changes = () => workspace.status().changes
  return (
    <Show
      when={changes().length > 0}
      fallback={<Message title="No changes" detail={workspace.withoutHistory ?? "Every file is the same as in the last commit."} />}
    >
      <SelectList
        ariaLabel="Changed files" items={changes()} itemKey={item => changeTab(item).id} itemLabel={item => `${item.path}, ${item.kind}`}
        selected={workspace.active()?.id} rowHeight={() => changeRowHeight} onSelect={item => workspace.openChange(item)}
      >
        {item => <ChangeRow change={item} />}
      </SelectList>
    </Show>
  )
}

/** What a commit changed in a file, or how the file on disk differs from the last commit. */
export function ChangeView(props: { workspace: Workspace; tab: ChangeTab; layout: CodeDiffViewMode }): Child {
  const { workspace } = props
  const { path, commit } = props.tab
  const [shown, setShown] = createSignal<Comparison | undefined>()

  createEffect(() => {
    const change = commit ? props.tab.change : workspace.status().changes.find(item => item.path === path)
    // Files on disk can change without a change in the list.
    if (!commit) workspace.revision()
    if (!change) {
      setShown({ reason: "This file is the same as in the last commit." })
      return
    }
    let current = true
    onCleanup(() => { current = false })
    void workspace.compare(change, commit ? commit.parent : workspace.status().head, commit?.hash).then(content => {
      if (current) setShown(content)
    })
  })

  const sides = () => {
    const content = shown()
    return content && "before" in content ? content : undefined
  }
  const reason = () => {
    const content = shown()
    return content && "reason" in content ? content.reason : undefined
  }
  return (
    <Show when={sides()} fallback={<Show when={reason()}>{text => <Message title={path} detail={text()} />}</Show>}>
      {both => (
        <CodeDiff
          grow={1} variant="flush" showHeader={false} view={props.layout} original={both().before} modified={both().after}
          language={path.split(".").at(-1)} fontSize={12}
        />
      )}
    </Show>
  )
}
