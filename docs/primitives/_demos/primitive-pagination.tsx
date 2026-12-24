import { Col, For, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitivePaginationDemo() {
  const [page, setPage] = createSignal(5)

  return (
    <Col gap={8}>
      <Primitive.Pagination
        as={Row}
        page={page()}
        totalPages={12}
        onPageChange={setPage}
        ariaLabel="Search results"
        class="items-center gap-1"
      >
        {state => (
          <>
            <Primitive.Pagination.Prev
              as={Row}
              class="h-7 px-2 items-center justify-center rounded-md border border-border bg-surface hover:bg-s2 disabled:opacity-40"
            >
              <Text text="‹" accessibility={false} class="text-xs text-text" />
            </Primitive.Pagination.Prev>

            <For each={state.items}>
              {tok => (
                <Show
                  when={tok.kind === "page"}
                  fallback={
                    <Primitive.Pagination.Ellipsis as={Row} class="h-7 px-1.5 items-center justify-center">
                      <Text text="…" accessibility={false} class="text-xs text-muted-text" />
                    </Primitive.Pagination.Ellipsis>
                  }
                >
                  <Primitive.Pagination.Item
                    as={Row}
                    page={(tok as { kind: "page"; page: number }).page}
                    class={cn(
                      "h-7 min-w-7 px-2 items-center justify-center rounded-md border",
                      state.page === (tok as { kind: "page"; page: number }).page
                        ? "bg-accent border-accent"
                        : "bg-surface border-border hover:bg-s2",
                    )}
                  >
                    {item => (
                      <Text
                        text={String(item.page)}
                        accessibility={false}
                        class={cn(
                          "text-xs font-mono",
                          item.current ? "font-medium text-on-accent" : "text-text",
                        )}
                      />
                    )}
                  </Primitive.Pagination.Item>
                </Show>
              )}
            </For>

            <Primitive.Pagination.Next
              as={Row}
              class="h-7 px-2 items-center justify-center rounded-md border border-border bg-surface hover:bg-s2 disabled:opacity-40"
            >
              <Text text="›" accessibility={false} class="text-xs text-text" />
            </Primitive.Pagination.Next>
          </>
        )}
      </Primitive.Pagination>

      <Text text={`Page ${page()} of 12`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
