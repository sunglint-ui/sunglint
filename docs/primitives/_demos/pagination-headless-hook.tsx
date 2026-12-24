import { Col, For, Layers, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Button, createPagination } from "@sunglint/components"

export default function PaginationHeadlessHookDemo() {
  const [page, setPage] = createSignal(4)
  const pager = createPagination({
    page,
    totalPages: 10,
    onPageChange: setPage,
    visibleCount: 5,
  })

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text={`Headless Hook · ${String(pager.page()).padStart(2, "0")} / 10`} class="text-xs font-mono text-muted-text" />
      <Row class="items-center gap-2">
        <Button variant="outline" size="sm" disabled={!pager.canPrev()} onPress={() => pager.prev()}>Back</Button>

        <Row class="items-center gap-1.5">
          <For each={pager.visiblePages()} itemKey={p => String(p)}>
            {p => (
              <Layers
                width={28}
                height={28}
                cursor="pointer"
                accessibility={pager.getPageProps(p).accessibility}
                onClick={() => pager.getPageProps(p).onClick()}
                onKeyDown={e => pager.getPageProps(p).onKeyDown(e)}
              >
                <Rect
                  sizing="matchParent"
                  class={p === pager.page() ? "rounded-full border-2 border-accent" : "rounded-full bg-control hover:bg-s2"}
                />
                <Text
                  text={String(p).padStart(2, "0")}
                  accessibility={false}
                  class={p === pager.page() ? "text-xs font-mono font-bold text-text" : "text-xs font-mono text-muted-text"}
                />
              </Layers>
            )}
          </For>
        </Row>

        <Button variant="outline" size="sm" disabled={!pager.canNext()} onPress={() => pager.next()}>Next</Button>
      </Row>
    </Col>
  )
}
