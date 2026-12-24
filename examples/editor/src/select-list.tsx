/** @jsxImportSource @sunglint/ui */
import { Col, Layers, LazyList, Row, createFocusHandle, createScrollController, createSignal, type Child, type KeyInputEvent } from "@sunglint/ui"
import { VerticalScrollbar } from "@sunglint/components"

export interface SelectListProps<T> {
  ariaLabel: string
  items: readonly T[]
  itemKey: (item: T) => string
  itemLabel: (item: T) => string
  selected: string | undefined
  /** `pressed` tells a click or Enter from a move with the arrow keys. */
  onSelect: (item: T, pressed: boolean) => void
  /** Whether what belongs to a row is shown below it, or `undefined` for rows without such content. */
  isExpanded?: (item: T) => boolean | undefined
  /** The least height of a row. Its content can make it taller. */
  rowHeight: (item: T) => number
  children: (item: T, index: () => number) => Child
}

/** A long list with one selected row. The arrow keys move the selection. */
export function SelectList<T>(props: SelectListProps<T>): Child {
  const controller = createScrollController()
  const focus = createFocusHandle()
  // The selected row shows the focus, as in native lists.
  const [focused, setFocused] = createSignal(false)

  function select(index: number): void {
    const item = props.items[Math.max(0, Math.min(props.items.length - 1, index))]
    if (item === undefined) return
    const key = props.itemKey(item)
    if (key === props.selected) return
    props.onSelect(item, false)
    controller.scrollTo(key, { align: "nearest" })
  }

  function handleKey(event: KeyInputEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const at = props.items.findIndex(item => props.itemKey(item) === props.selected)
    const current = props.items[at]
    if (event.key === "Enter" && current !== undefined) {
      event.preventDefault()
      props.onSelect(current, true)
      return
    }
    const page = Math.max(1, Math.floor(controller.metrics.get().viewportHeight / props.rowHeight(current ?? props.items[0])) - 1)
    const moves: Record<string, number> = {
      ArrowUp: at - 1, ArrowDown: at + 1, PageUp: at - page, PageDown: at + page, Home: 0, End: props.items.length - 1,
    }
    const next = moves[event.key]
    if (next === undefined) return
    event.preventDefault()
    select(next)
  }

  return (
    <Col
      grow={1} width="100%" tabIndex={0} focusRef={focus} onKeyDown={handleKey}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      accessibility={{ role: "listbox", label: props.ariaLabel }}
    >
      <Layers grow={1}>
        <LazyList
          items={props.items} itemKey={props.itemKey} controller={controller}
          estimatedItemHeight={props.rowHeight(props.items[0])} sizing="matchParent"
          renderItem={(item, index) => {
            const key = props.itemKey(item)
            const selected = () => props.selected === key
            const press = () => { focus.focus(); props.onSelect(item, true) }
            return (
              <Row
                width="100%" minHeight={props.rowHeight(item)} padding={{ left: 8, right: 8 }} cursor="pointer" onClick={press}
                accessibility={{ role: "option", label: props.itemLabel(item), selected: selected(), expanded: props.isExpanded?.(item), onPress: press }}
              >
                <Row
                  grow={1} minHeight={props.rowHeight(item)} class="items-stretch rounded-md"
                  classList={{ "bg-accent/25": selected() && focused(), "bg-selection/40 dark:bg-selection/55": selected() && !focused(), "hover:bg-state-hover": !selected() }}
                >
                  {props.children(item, index)}
                </Row>
              </Row>
            )
          }}
        />
        <VerticalScrollbar controller={controller} />
      </Layers>
    </Col>
  )
}
