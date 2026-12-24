/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import {
  DatePicker, Field, datePickerTriggerVariants, formatIsoDate, parseIsoDate, type DateRange,
} from "../src"

describe("DatePicker", () => {
  test("parses and validates ISO dates cleanly", () => {
    expect(parseIsoDate("2026-12-05")).toEqual({ year: 2026, month: 11, day: 5 })
    expect(parseIsoDate("2026-02-29")).toBeUndefined() // not a leap year
    expect(parseIsoDate("2024-02-29")).toEqual({ year: 2024, month: 1, day: 29 })
    expect(formatIsoDate(2026, 0, 9)).toBe("2026-01-09")
  })

  test("opens calendar popup, navigates months, selects a date, and clears via clear button", () => {
    const [date, setDate] = createSignal<string | undefined>("2026-06-15")

    const app = render(() => (
      <Col width={320} padding={16}>
        <Field label="Launch Date">
          <DatePicker
            width={220}
            clearable
            value={date()}
            onChange={setDate}
          />
        </Field>
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Launch Date" })
      expect(trigger.expanded).toBe(false)
      expect(trigger.value).toBe("Jun 15, 2026")

      // Open calendar popup
      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("combobox", { name: "Launch Date" }).expanded).toBe(true)

      // Navigate to next month (July 2026) and pick July 20
      const nextMonth = app.getByRole("button", { name: "Next month" })
      expect(app.click(nextMonth)).toBe(true)
      const july20 = app.getByRole("button", { name: "2026-07-20" })
      expect(app.click(july20)).toBe(true)
      expect(date()).toBe("2026-07-20")
      expect(app.getByRole("combobox", { name: "Launch Date" }).expanded).toBe(false)
      expect(app.getByRole("combobox", { name: "Launch Date" }).value).toBe("Jul 20, 2026")

      // Clear via trigger clear button
      const clearBtn = app.getByRole("button", { name: "Clear Launch Date" })
      expect(app.click(clearBtn)).toBe(true)
      expect(date()).toBeUndefined()
    } finally {
      app.unmount()
    }
  })

  test("supports keyboard navigation and blocks dates outside min/max or custom predicate", () => {
    const [date, setDate] = createSignal<string | undefined>("2026-06-10")

    const app = render(() => (
      <Col width={320} padding={16}>
        <Field label="Deadline">
          <DatePicker
            width={220}
            min="2026-06-05"
            max="2026-06-20"
            isDateDisabled={iso => iso === "2026-06-12"}
            value={date()}
            onChange={setDate}
          />
        </Field>
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Deadline" })
      expect(app.click(trigger)).toBe(true)

      // Out-of-range and custom-disabled dates are marked disabled and ignore clicks
      const tooEarly = app.getByRole("button", { name: "2026-06-04" })
      expect(tooEarly.disabled).toBe(true)
      app.click(tooEarly)
      expect(date()).toBe("2026-06-10")

      const blocked = app.getByRole("button", { name: "2026-06-12" })
      expect(blocked.disabled).toBe(true)
      app.click(blocked)
      expect(date()).toBe("2026-06-10")

      // Keyboard ArrowRight + ArrowDown moves from 2026-06-10 -> 11 -> 18, Enter selects
      expect(app.pressKey("ArrowRight")).toBe(true)
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.pressKey("Enter")).toBe(true)
      expect(date()).toBe("2026-06-18")
    } finally {
      app.unmount()
    }
  })

  test("supports date range selection with two-click picking, reverse-order normalization, and clear", () => {
    const [range, setRange] = createSignal<DateRange | undefined>({ start: "2026-06-05", end: "2026-06-10" })

    const app = render(() => (
      <Col width={340} padding={16}>
        <Field label="Sprint Window">
          <DatePicker
            mode="range"
            width={260}
            clearable
            value={range()}
            onChange={setRange}
          />
        </Field>
      </Col>
    ))
    try {
      const trigger = app.getByRole("combobox", { name: "Sprint Window" })
      expect(trigger.value).toBe("Jun 5, 2026 – Jun 10, 2026")

      // Open and verify zero dead hover gaps between adjacent day cells (horizontal & vertical)
      expect(app.click(trigger)).toBe(true)
      const day10 = app.getByRole("button", { name: "2026-06-10" })
      const day11 = app.getByRole("button", { name: "2026-06-11" })
      const day17 = app.getByRole("button", { name: "2026-06-17" })
      expect(Math.abs(day11.bounds.x - (day10.bounds.x + day10.bounds.width))).toBeLessThanOrEqual(0.5)
      expect(Math.abs(day17.bounds.y - (day10.bounds.y + day10.bounds.height))).toBeLessThanOrEqual(0.5)

      // Click first date (2026-06-18): starts new range and stays open
      expect(app.click(app.getByRole("button", { name: "2026-06-18" }))).toBe(true)
      expect(range()).toEqual({ start: "2026-06-18", end: undefined })
      expect(app.getByRole("combobox", { name: "Sprint Window" }).expanded).toBe(true)

      // Hovering to 2026-06-12 previews 12..18, then hovering back inside the range to 2026-06-15 updates preview to 15..18
      app.hover(app.getByRole("button", { name: "2026-06-12" }))
      expect(app.getByRole("button", { name: "2026-06-14" }).selected).toBe(true)
      app.hover(app.getByRole("button", { name: "2026-06-15" }))
      expect(app.getByRole("button", { name: "2026-06-14" }).selected).toBe(false)
      expect(app.getByRole("button", { name: "2026-06-16" }).selected).toBe(true)

      // Click earlier date (2026-06-12): normalizes start <= end and closes popup
      expect(app.click(app.getByRole("button", { name: "2026-06-12" }))).toBe(true)
      expect(range()).toEqual({ start: "2026-06-12", end: "2026-06-18" })
      expect(app.getByRole("combobox", { name: "Sprint Window" }).expanded).toBe(false)
      expect(app.getByRole("combobox", { name: "Sprint Window" }).value).toBe("Jun 12, 2026 – Jun 18, 2026")

      // Clear range via trigger button
      expect(app.click(app.getByRole("button", { name: "Clear Sprint Window" }))).toBe(true)
      expect(range()).toBeUndefined()
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <Col>
        <DatePicker
          ariaLabel="Styled date"
          value="2026-12-05"
          class="rounded-full bg-panel border border-accent text-accent"
          classList={{ "bg-sky-600 text-white": active() }}
        />
      </Col>
    ))

    const root = tree.root.children[0] as HostNode
    const trigger = root.children[0]
    const triggerProps = () => trigger.spec.props as Record<string, any>
    expect(triggerProps().style.radius).toBe(Number.MAX_SAFE_INTEGER)
    expect(triggerProps().style.fill).toBe("panel")
    expect(triggerProps().style.border).toEqual({ width: 1, color: "accent" })
    expect((trigger.children[1].spec.props as Record<string, any>).color).toBe("accent")

    setActive(true)
    expect(triggerProps().style.fill).toBe("sky-600")
    expect((trigger.children[1].spec.props as Record<string, any>).color).toBe("white")
    expect(datePickerTriggerVariants({ size: "lg" })).toBeDefined()
  })
})
