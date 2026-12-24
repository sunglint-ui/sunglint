/** @jsxImportSource @sunglint/ui */
import { Col, Rect, Resizer, Row, Show, Text, type Child, type ResizerProps } from "@sunglint/ui"
import { Button, Icon, Tooltip, type IconSource } from "@sunglint/components"

/** Height of the strip at the top of the window, which also holds the buttons of the window. */
export const stripHeight = 44

/** Changes the width of the sidebar. The content draws the thin line at rest, and this one only shows while it is in use. */
export function SidebarEdge(props: Pick<ResizerProps, "value" | "onChange" | "min" | "max" | "ariaLabel">): Child {
  return (
    <Resizer value={props.value} onChange={props.onChange} min={props.min} max={props.max} ariaLabel={props.ariaLabel}>
      {state => (
        <Row grow={1} class="justify-center">
          <Rect
            width={2} height="100%"
            classList={{ "bg-accent": state.hovered.get() || state.dragging.get() || state.focused.get() }}
          />
        </Row>
      )}
    </Resizer>
  )
}

export function splitPath(path: string): { readonly name: string; readonly folder: string } {
  const slash = path.lastIndexOf("/")
  return { name: path.slice(slash + 1), folder: slash < 0 ? "" : path.slice(0, slash) }
}

/** A path with the emphasis on the file. */
export function PathLabel(props: { path: string }): Child {
  const parts = () => splitPath(props.path)
  return (
    <Row minWidth={0} class="items-center gap-2">
      <Text text={parts().name} shrink={0} class="text-[13px] text-text" />
      <Text text={parts().folder} minWidth={0} maxLines={1} overflow="ellipsis" class="text-xs text-muted-text" />
    </Row>
  )
}

/** A small button with a picture. Its name shows on hover. */
export function IconButton(props: { icon: IconSource; label: string; disabled?: boolean; onPress: () => void }): Child {
  return (
    <Tooltip content={props.label} side="bottom">
      <Button size="icon-sm" variant="ghost" ariaLabel={props.label} disabled={props.disabled} onPress={props.onPress}>
        <Icon icon={props.icon} size={16} />
      </Button>
    </Tooltip>
  )
}

export function Message(props: { title: string; detail?: string }): Child {
  return (
    <Col grow={1} width="100%" class="items-center justify-center gap-1.5 p-6">
      <Text text={props.title} class="text-base font-semibold text-text" />
      <Show when={props.detail}>{detail => <Text text={detail()} class="text-sm text-muted-text" />}</Show>
    </Col>
  )
}
