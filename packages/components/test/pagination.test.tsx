/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, For, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { render } from "../../testing/src"
import { Button, Pagination, createPagination } from "../src"

describe("Pagination", () => {
  test("composes built-in Pagination strip with external icon Buttons via createPagination", () => {
    const [page, setPage] = createSignal(2)

    const app = render(() => {
      const pager = createPagination({ page, totalPages: 12, onPageChange: setPage })
      return (
        <Col width={560} height={160} padding={16}>
          <Row class="items-center gap-1">
            <Button variant="ghost" size="icon" ariaLabel="First page" disabled={!pager.canPrev()} onPress={() => pager.first()}>
              <Text text="«" accessibility={false} />
            </Button>
            <Button variant="ghost" size="icon" ariaLabel="Previous page" disabled={!pager.canPrev()} onPress={() => pager.prev()}>
              <Text text="‹" accessibility={false} />
            </Button>
            <Pagination control={pager} />
            <Button variant="ghost" size="icon" ariaLabel="Next page" disabled={!pager.canNext()} onPress={() => pager.next()}>
              <Text text="›" accessibility={false} />
            </Button>
            <Button variant="ghost" size="icon" ariaLabel="Last page" disabled={!pager.canNext()} onPress={() => pager.last()}>
              <Text text="»" accessibility={false} />
            </Button>
          </Row>
        </Col>
      )
    })
    try {
      expect(app.click(app.getByRole("button", { name: "Previous page" }))).toBe(true)
      expect(page()).toBe(1)
      expect(app.getByRole("button", { name: "Previous page" }).disabled).toBe(true)
      expect(app.getByRole("button", { name: "First page" }).disabled).toBe(true)

      expect(app.click(app.getByRole("button", { name: "Next page" }))).toBe(true)
      expect(page()).toBe(2)

      expect(app.click(app.getByRole("button", { name: "Last page" }))).toBe(true)
      expect(page()).toBe(12)
      expect(app.getByRole("button", { name: "Next page" }).disabled).toBe(true)
      expect(app.getByRole("button", { name: "Last page" }).disabled).toBe(true)

      expect(app.click(app.getByRole("button", { name: "First page" }))).toBe(true)
      expect(page()).toBe(1)
      for (let i = 0; i < 60; i++) app.advanceTime(16)
      app.flush()

      expect(app.focus(app.getByRole("button", { name: "Page 1" }))).toBe(true)
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(page()).toBe(2)
      expect(app.pressKey("End")).toBe(true)
      expect(page()).toBe(12)
      expect(app.pressKey("Home")).toBe(true)
      expect(page()).toBe(1)
    } finally {
      app.unmount()
    }
  })

  test("enforces stationary center block invariant and constant strip width while sliding continuous tape", () => {
    const [page, setPage] = createSignal(1)

    const app = render(() => {
      const pager = createPagination({ page, totalPages: 12, onPageChange: setPage })
      return (
        <Col width={560} height={160} padding={16}>
          <Row class="items-center gap-1">
            <Button variant="ghost" size="icon" ariaLabel="Previous page" disabled={!pager.canPrev()} onPress={() => pager.prev()}>
              <Text text="‹" accessibility={false} />
            </Button>
            <Pagination control={pager} />
            <Button variant="ghost" size="icon" ariaLabel="Next page" disabled={!pager.canNext()} onPress={() => pager.next()}>
              <Text text="›" accessibility={false} />
            </Button>
          </Row>
        </Col>
      )
    })
    try {
      const nextBtn = () => app.getByRole("button", { name: "Next page" }).bounds
      const activeBounds = () =>
        app.queryAllByRole("button").find(b => b.selected)!.bounds

      const centerSlot = activeBounds()
      const initialNextX = nextBtn().x

      expect(app.click(app.getByRole("button", { name: "Next page" }))).toBe(true)
      expect(page()).toBe(2)
      expect(nextBtn().x).toBe(initialNextX)
      for (let i = 0; i < 45; i++) app.advanceTime(16)
      app.flush()
      expect(Math.round(activeBounds().x)).toBe(Math.round(centerSlot.x))

      expect(app.click(app.getByRole("button", { name: "Page 4" }))).toBe(true)
      expect(page()).toBe(4)
      for (let i = 0; i < 45; i++) app.advanceTime(16)
      app.flush()
      expect(nextBtn().x).toBe(initialNextX)
      expect(Math.round(activeBounds().x)).toBe(Math.round(centerSlot.x))

      setPage(12)
      for (let i = 0; i < 60; i++) app.advanceTime(16)
      app.flush()
      expect(nextBtn().x).toBe(initialNextX)
      expect(Math.round(activeBounds().x)).toBe(Math.round(centerSlot.x))
    } finally {
      app.unmount()
    }
  })

  test("supports drag-scrubbing the continuous number tape around the stationary center capsule", () => {
    const [page, setPage] = createSignal(5)

    const app = render(() => (
      <Col width={560} height={160} padding={16}>
        <Pagination page={page()} totalPages={12} onPageChange={setPage} />
      </Col>
    ))
    try {
      const page5 = app.getByRole("button", { name: "Page 5" })
      const page4 = app.getByRole("button", { name: "Page 4" })
      const center = {
        x: page5.bounds.x + page5.bounds.width / 2,
        y: page5.bounds.y + page5.bounds.height / 2,
      }
      const stepDx = page5.bounds.x - page4.bounds.x

      app.drag(center, { x: center.x - stepDx, y: center.y })
      expect(page()).toBe(6)

      for (let i = 0; i < 45; i++) app.advanceTime(16)
      app.flush()

      const page6 = app.getByRole("button", { name: "Page 6" })
      const c6 = { x: page6.bounds.x + page6.bounds.width / 2, y: page6.bounds.y + page6.bounds.height / 2 }
      app.drag(c6, { x: c6.x + stepDx, y: c6.y })
      expect(page()).toBe(5)
    } finally {
      app.unmount()
    }
  })

  test("supports inline editing inside the stationary center block (Enter commits, Escape cancels)", () => {
    const [page, setPage] = createSignal(5)

    const app = render(() => (
      <Col width={560} height={160} padding={16}>
        <Pagination page={page()} totalPages={12} onPageChange={setPage} />
      </Col>
    ))
    try {
      expect(app.click(app.getByRole("button", { name: "Page 5" }))).toBe(true)
      const textbox = app.getByRole("textbox", { name: "Jump to page" })
      expect(textbox.value).toBe("5")

      expect(app.typeText("11")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(page()).toBe(11)
      expect(app.queryByRole("textbox", { name: "Jump to page" })).toBeNull()

      for (let i = 0; i < 60; i++) app.advanceTime(16)
      app.flush()

      expect(app.click(app.getByRole("button", { name: "Page 11" }))).toBe(true)
      expect(app.typeText("99")).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      expect(page()).toBe(11)
      expect(app.queryByRole("textbox", { name: "Jump to page" })).toBeNull()

      expect(app.click(app.getByRole("button", { name: "Page 11" }))).toBe(true)
      expect(app.typeText("99")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(page()).toBe(12)
    } finally {
      app.unmount()
    }
  })

  test("works purely headless via createPagination() prop getters and visiblePages() without Pagination", () => {
    const [page, setPage] = createSignal(3)

    const app = render(() => {
      const pager = createPagination({ page, totalPages: 7, onPageChange: setPage, visibleCount: 3 })
      return (
        <Col width={420} height={120} padding={16}>
          <Row class="items-center gap-2">
            <Row
              class="px-2 py-1"
              accessibility={pager.getPrevProps().accessibility}
              onClick={() => pager.getPrevProps().onClick()}
              onKeyDown={e => pager.getPrevProps().onKeyDown(e)}
            >
              <Text text="Back" accessibility={false} />
            </Row>
            <For each={pager.visiblePages()} itemKey={p => String(p)}>
              {p => (
                <Rect
                  width={24}
                  height={24}
                  accessibility={pager.getPageProps(p).accessibility}
                  onClick={() => pager.getPageProps(p).onClick()}
                  onKeyDown={e => pager.getPageProps(p).onKeyDown(e)}
                />
              )}
            </For>
            <Row
              class="px-2 py-1"
              accessibility={pager.getNextProps().accessibility}
              onClick={() => pager.getNextProps().onClick()}
              onKeyDown={e => pager.getNextProps().onKeyDown(e)}
            >
              <Text text="Forward" accessibility={false} />
            </Row>
          </Row>
        </Col>
      )
    })
    try {
      // visibleCount=3 around Page 3 -> [2, 3, 4].
      expect(app.getByRole("button", { name: "Page 2" })).toBeDefined()
      expect(app.getByRole("button", { name: "Page 3" }).selected).toBe(true)
      expect(app.getByRole("button", { name: "Page 4" })).toBeDefined()

      expect(app.click(app.getByRole("button", { name: "Next page" }))).toBe(true)
      expect(page()).toBe(4)

      expect(app.click(app.getByRole("button", { name: "Page 5" }))).toBe(true)
      expect(page()).toBe(5)

      expect(app.focus(app.getByRole("button", { name: "Page 5" }))).toBe(true)
      expect(app.pressKey("ArrowLeft")).toBe(true)
      expect(page()).toBe(4)
    } finally {
      app.unmount()
    }
  })
})
