import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Icon, Pagination, createPagination } from "@sunglint/components"
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide"

export default function PaginationComposedDemo() {
  const [page, setPage] = createSignal(5)
  const pager = createPagination({ page, totalPages: 12, onPageChange: setPage })

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text={`Showing items ${(page() - 1) * 20 + 1}–${page() * 20} of 240`} class="text-xs text-muted-text" />
      <Row class="items-center gap-1">
        <Button variant="ghost" size="icon" ariaLabel="First page" disabled={!pager.canPrev()} onPress={() => pager.first()}><Icon icon={ChevronsLeft} /></Button>
        <Button variant="ghost" size="icon" ariaLabel="Previous page" disabled={!pager.canPrev()} onPress={() => pager.prev()}><Icon icon={ChevronLeft} /></Button>

        <Pagination control={pager} />

        <Button variant="ghost" size="icon" ariaLabel="Next page" disabled={!pager.canNext()} onPress={() => pager.next()}><Icon icon={ChevronRight} /></Button>
        <Button variant="ghost" size="icon" ariaLabel="Last page" disabled={!pager.canNext()} onPress={() => pager.last()}><Icon icon={ChevronsRight} /></Button>
      </Row>
    </Col>
  )
}
