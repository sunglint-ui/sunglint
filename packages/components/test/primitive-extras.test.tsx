/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, For, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { createScene, type AccessibilityNode } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { render } from "../../testing/src"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import {
  ColorPicker,
  DatePicker,
  Primitive,
  type DateRange,
  type FileInputItem,
  type FileInputRejected,
} from "../src"

function createHeadlessA11yScene(width = 420, height = 360) {
  let nodes: readonly AccessibilityNode[] = []
  let pending: ((time: number) => void) | undefined
  const size = { width, height, scale: 1 }

  const scene = createScene({
    ...headlessResources(),
    text: headlessText,
    theme: { get: () => darkTheme },
    viewport: () => size,
    requestFrame(cb) {
      pending = cb
      return () => { if (pending === cb) pending = undefined }
    },
    connectInput: interaction => new HeadlessInput(interaction, () => size, headlessText, () => {}),
    onAccessibility: next => {
      nodes = next
    },
    onError: err => {
      throw err
    },
  })

  const flush = (t: number) => {
    const cb = pending
    pending = undefined
    cb?.(t)
  }

  return {
    scene,
    flush,
    nodes: () => nodes,
  }
}

describe("Primitive.Progress (progressbar role)", () => {
  test("exposes progressbar role, clamps value, computes fraction/percentage, and handles indeterminate mode", () => {
    const [val, setVal] = createSignal<number | undefined>(25)
    let seenFraction = -1
    let seenPercent = -1
    let seenIndeterminate = false

    const app = render(() => (
      <Col padding={16} width={280}>
        <Primitive.Progress
          as={Row}
          value={val()}
          min={0}
          max={200}
          ariaLabel="Upload progress"
          width={240}
          height={12}
        >
          {state => {
            seenFraction = state.fraction
            seenPercent = state.percentage
            seenIndeterminate = state.indeterminate
            return <Text text={state.indeterminate ? "Working..." : `${state.percentage}%`} accessibility={false} />
          }}
        </Primitive.Progress>
      </Col>
    ))

    try {
      const bar = app.getByRole("progressbar", { name: "Upload progress" })
      expect(bar.min).toBe(0)
      expect(bar.max).toBe(200)
      expect(bar.value).toBe(25)
      expect(seenFraction).toBeCloseTo(0.125, 4)
      expect(seenPercent).toBe(13)
      expect(seenIndeterminate).toBe(false)

      // Clamp above max
      setVal(350)
      app.flush()
      const clamped = app.getByRole("progressbar", { name: "Upload progress" })
      expect(clamped.value).toBe(200)
      expect(seenFraction).toBe(1)
      expect(seenPercent).toBe(100)

      // Indeterminate mode
      setVal(undefined)
      app.flush()
      const indet = app.getByRole("progressbar", { name: "Upload progress" })
      expect(indet.value).toBe("loading")
      expect(seenIndeterminate).toBe(true)
    } finally {
      app.unmount()
    }
  })
})

describe("Primitive.FileInput", () => {
  test("validates accept/maxSize/maxFiles, supports drag-drop, removeAt/clear, and Primitive.Label linking", () => {
    const [files, setFiles] = createSignal<readonly FileInputItem[]>([])
    const rejections: FileInputRejected[] = []
    let latestState: { removeAt: (i: number) => void; clear: () => void } | undefined

    const app = render(() => (
      <Col padding={16} width={360} gap={8}>
        <Primitive.Label as={Col} gap={4} text="Release Assets">
          <Text text="Release Assets" accessibility={false} />
          <Primitive.FileInput
            as={Row}
            multiple
            accept=".md,.json"
            maxSize={10_000}
            maxFiles={2}
            value={files()}
            onChange={setFiles}
            onReject={items => rejections.push(...items)}
            onPick={() => [
              { name: "virus.exe", size: 100, type: "application/octet-stream" },
              { name: "huge.json", size: 50_000, type: "application/json" },
              { name: "manifest.json", size: 400, type: "application/json" },
              { name: "readme.md", size: 300, type: "text/markdown" },
              { name: "extra.md", size: 200, type: "text/markdown" },
            ]}
            width={320}
            height={44}
          >
            {state => {
              latestState = { removeAt: state.removeAt, clear: state.clear }
              return <Text text={`${state.files.length} files`} accessibility={false} />
            }}
          </Primitive.FileInput>
        </Primitive.Label>
      </Col>
    ))

    try {
      const btn = app.getByRole("button", { name: "Release Assets" })
      expect(app.click(btn)).toBe(true)

      expect(files().map(f => f.name)).toEqual(["manifest.json", "readme.md"])
      expect(rejections.map(r => [r.file.name, r.reason])).toEqual([
        ["virus.exe", "type"],
        ["huge.json", "size"],
        ["extra.md", "count"],
      ])

      // Remove first item and drag-drop a replacement
      latestState!.removeAt(0)
      app.flush()
      expect(files().map(f => f.name)).toEqual(["readme.md"])

      const dropTarget = app.getByRole("button", { name: "Release Assets" })
      expect(app.dragOver(dropTarget, { types: ["Files"] })).toBe("copy")
      expect(
        app.drop(dropTarget, {
          files: [
            { name: "notes.md", size: 512, type: "text/markdown", text: async () => "# Notes", arrayBuffer: async () => new ArrayBuffer(0) },
          ],
        }),
      ).toBe(true)
      expect(files().map(f => f.name)).toEqual(["readme.md", "notes.md"])

      // Clear all
      latestState!.clear()
      app.flush()
      expect(files()).toEqual([])
    } finally {
      app.unmount()
    }
  })

  test("pure LLM press action invokes onPick without pointer coordinates", () => {
    const [files, setFiles] = createSignal<readonly FileInputItem[]>([])
    const { scene, flush, nodes } = createHeadlessA11yScene()

    try {
      scene.update(() => (
        <Col padding={12} width={300}>
          <Primitive.FileInput
            as={Row}
            ariaLabel="Upload config"
            value={files()}
            onChange={setFiles}
            onPick={() => [{ name: "sunglint.json", size: 128, type: "application/json" }]}
            width={240}
            height={36}
          />
        </Col>
      ))
      flush(0)

      const trigger = nodes().find(n => n.role === "button" && n.label === "Upload config")!
      expect(trigger).toBeDefined()
      expect(scene.performAccessibility({ id: trigger.id, action: "press" })).toBe(true)
      flush(16)
      expect(files().map(f => f.name)).toEqual(["sunglint.json"])
    } finally {
      scene.dispose()
    }
  })
})

describe("Primitive.DatePicker & built-in <DatePicker> LLM setValue", () => {
  test("supports click/keyboard calendar cell selection, disabled dates, and Escape focus restore", () => {
    const [date, setDate] = createSignal<string | undefined>("2026-06-15")

    const app = render(() => (
      <Col padding={16} width={320}>
        <Primitive.DatePicker
          value={date()}
          onChange={setDate}
          min="2026-06-10"
          max="2026-06-20"
          ariaLabel="Launch Date"
        >
          <Primitive.DatePicker.Trigger as={Row} width={220} height={32}>
            {state => <Text text={state.displayValue || "Pick a date"} accessibility={false} />}
          </Primitive.DatePicker.Trigger>
          <Primitive.DatePicker.Content as={Col} width={260}>
            {state => (
              <Row wrap gap={2}>
                <For each={state.cells}>
                  {cell => (
                    <Primitive.DatePicker.Cell as={Row} cell={cell} width={32} height={28}>
                      <Text text={String(cell.day)} accessibility={false} />
                    </Primitive.DatePicker.Cell>
                  )}
                </For>
              </Row>
            )}
          </Primitive.DatePicker.Content>
        </Primitive.DatePicker>
      </Col>
    ))

    try {
      const trigger = app.getByRole("combobox", { name: "Launch Date" })
      expect(trigger.expanded).toBe(false)
      expect(trigger.value).toBe("2026-06-15")

      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("combobox", { name: "Launch Date" }).expanded).toBe(true)

      // June 2026 has 30 days (no phantom 2026-06-31 cell)
      expect(app.queryByRole("button", { name: "2026-06-30" })).not.toBeNull()
      expect(app.queryByRole("button", { name: "2026-06-31" })).toBeNull()

      // Blocked date outside min/max is disabled and ignored
      const blocked = app.getByRole("button", { name: "2026-06-05" })
      expect(blocked.disabled).toBe(true)
      app.click(blocked)
      expect(date()).toBe("2026-06-15")

      // Valid day selects and closes
      const target = app.getByRole("button", { name: "2026-06-18" })
      expect(target.disabled).toBe(false)
      expect(app.click(target)).toBe(true)
      expect(date()).toBe("2026-06-18")
      expect(app.getByRole("combobox", { name: "Launch Date" }).expanded).toBe(false)

      // Open via keyboard ArrowDown, close via Escape -> focus restored to trigger
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("combobox", { name: "Launch Date" }).expanded).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      const afterEscape = app.getByRole("combobox", { name: "Launch Date" })
      expect(afterEscape.expanded).toBe(false)
      expect(afterEscape.focused).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("pure LLM expand/collapse and setValue work on Primitive.DatePicker (single + range) and built-in <DatePicker>", () => {
    const [singlePrim, setSinglePrim] = createSignal<string | undefined>(undefined)
    const [rangePrim, setRangePrim] = createSignal<DateRange | undefined>(undefined)
    const [builtinSingle, setBuiltinSingle] = createSignal<string | undefined>(undefined)
    const [builtinRange, setBuiltinRange] = createSignal<DateRange | undefined>(undefined)

    const { scene, flush, nodes } = createHeadlessA11yScene(460, 480)

    try {
      scene.update(() => (
        <Col padding={12} gap={10} width={380}>
          <Primitive.DatePicker value={singlePrim()} onChange={setSinglePrim} min="2026-01-01" ariaLabel="Primitive Single">
            <Primitive.DatePicker.Trigger as={Row} width={220} height={32} />
            <Primitive.DatePicker.Content as={Col} width={220} />
          </Primitive.DatePicker>

          <Primitive.DatePicker mode="range" value={rangePrim()} onChange={setRangePrim} ariaLabel="Primitive Range">
            <Primitive.DatePicker.Trigger as={Row} width={220} height={32} />
          </Primitive.DatePicker>

          <DatePicker ariaLabel="Built-in Single" min="2026-01-01" value={builtinSingle()} onChange={setBuiltinSingle} />
          <DatePicker mode="range" ariaLabel="Built-in Range" value={builtinRange()} onChange={setBuiltinRange} />
        </Col>
      ))
      flush(0)

      const findCombo = (label: string) => nodes().find(n => n.role === "combobox" && n.label === label)!

      // 1. Primitive.DatePicker single: expand -> collapse -> setValue -> invalid ignored -> clear
      const pSingle = findCombo("Primitive Single")
      expect(scene.performAccessibility({ id: pSingle.id, action: "expand" })).toBe(true)
      flush(16)
      expect(findCombo("Primitive Single").expanded).toBe(true)
      expect(scene.performAccessibility({ id: pSingle.id, action: "collapse" })).toBe(true)
      flush(32)
      expect(findCombo("Primitive Single").expanded).toBe(false)

      expect(scene.performAccessibility({ id: pSingle.id, action: "setValue", value: "2026-12-25" })).toBe(true)
      flush(48)
      expect(singlePrim()).toBe("2026-12-25")
      expect(findCombo("Primitive Single").value).toBe("2026-12-25")

      // Below min -> safely ignored
      scene.performAccessibility({ id: pSingle.id, action: "setValue", value: "2025-12-31" })
      flush(64)
      expect(singlePrim()).toBe("2026-12-25")

      // Empty string clears
      scene.performAccessibility({ id: pSingle.id, action: "setValue", value: "" })
      flush(80)
      expect(singlePrim()).toBeUndefined()

      // 2. Primitive.DatePicker range: "a..b"
      const pRange = findCombo("Primitive Range")
      scene.performAccessibility({ id: pRange.id, action: "setValue", value: "2026-12-20..2026-12-10" })
      flush(96)
      expect(rangePrim()).toEqual({ start: "2026-12-10", end: "2026-12-20" })

      // 3. Built-in <DatePicker> single + range: expand/collapse + setValue + clear
      const bSingle = findCombo("Built-in Single")
      expect(scene.performAccessibility({ id: bSingle.id, action: "expand" })).toBe(true)
      flush(112)
      expect(findCombo("Built-in Single").expanded).toBe(true)
      expect(scene.performAccessibility({ id: bSingle.id, action: "collapse" })).toBe(true)
      flush(128)
      expect(findCombo("Built-in Single").expanded).toBe(false)

      scene.performAccessibility({ id: bSingle.id, action: "setValue", value: "2026-08-14" })
      flush(144)
      expect(builtinSingle()).toBe("2026-08-14")
      scene.performAccessibility({ id: bSingle.id, action: "setValue", value: "not-a-date" })
      flush(160)
      expect(builtinSingle()).toBe("2026-08-14")
      scene.performAccessibility({ id: bSingle.id, action: "setValue", value: "" })
      flush(176)
      expect(builtinSingle()).toBeUndefined()

      const bRange = findCombo("Built-in Range")
      scene.performAccessibility({ id: bRange.id, action: "setValue", value: "2026-09-01 to 2026-09-07" })
      flush(192)
      expect(builtinRange()).toEqual({ start: "2026-09-01", end: "2026-09-07" })
    } finally {
      scene.dispose()
    }
  })
})

describe("Primitive.ColorPicker & built-in <ColorPicker> LLM setValue", () => {
  test("supports swatch click, closeOnSelect, Escape focus restore, and alpha hex formatting", () => {
    const [color, setColor] = createSignal("#2563eb")

    const app = render(() => (
      <Col padding={16} width={320}>
        <Primitive.ColorPicker value={color()} onChange={setColor} ariaLabel="Brand Color">
          <Primitive.ColorPicker.Trigger as={Row} width={180} height={32}>
            {state => <Text text={state.hex} accessibility={false} />}
          </Primitive.ColorPicker.Trigger>
          <Primitive.ColorPicker.Content as={Row} gap={6} width={180}>
            <Primitive.ColorPicker.Swatch as={Rect} color="#2563eb" ariaLabel="Blue" width={24} height={24} />
            <Primitive.ColorPicker.Swatch as={Rect} color="#10b981" ariaLabel="Emerald" closeOnSelect width={24} height={24} />
          </Primitive.ColorPicker.Content>
        </Primitive.ColorPicker>
      </Col>
    ))

    try {
      const trigger = app.getByRole("combobox", { name: "Brand Color" })
      expect(trigger.expanded).toBe(false)
      expect(trigger.value).toBe("#2563eb")

      expect(app.click(trigger)).toBe(true)
      expect(app.getByRole("combobox", { name: "Brand Color" }).expanded).toBe(true)

      const blue = app.getByRole("button", { name: "Blue" })
      const emerald = app.getByRole("button", { name: "Emerald" })
      expect(blue.selected).toBe(true)
      expect(emerald.selected).toBe(false)

      // Clicking closeOnSelect swatch updates value and closes + restores focus
      expect(app.click(emerald)).toBe(true)
      expect(color()).toBe("#10b981")
      const afterPick = app.getByRole("combobox", { name: "Brand Color" })
      expect(afterPick.expanded).toBe(false)
      expect(afterPick.value).toBe("#10b981")

      // Reopen via keyboard and dismiss with Escape -> focus restored
      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(app.getByRole("combobox", { name: "Brand Color" }).expanded).toBe(true)
      expect(app.pressKey("Escape")).toBe(true)
      const afterEscape = app.getByRole("combobox", { name: "Brand Color" })
      expect(afterEscape.expanded).toBe(false)
      expect(afterEscape.focused).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("pure LLM expand/collapse and setValue work on Primitive.ColorPicker and built-in <ColorPicker>", () => {
    const [primHex, setPrimHex] = createSignal("#2563eb80")
    const [builtinHex, setBuiltinHex] = createSignal("#2563eb")

    const { scene, flush, nodes } = createHeadlessA11yScene(460, 400)

    try {
      scene.update(() => (
        <Col padding={12} gap={10} width={360}>
          <Primitive.ColorPicker alpha value={primHex()} onChange={setPrimHex} ariaLabel="Primitive Accent">
            <Primitive.ColorPicker.Trigger as={Row} width={180} height={32} />
            <Primitive.ColorPicker.Content as={Col} width={180} />
          </Primitive.ColorPicker>

          <ColorPicker showAlpha ariaLabel="Built-in Accent" value={builtinHex()} onChange={setBuiltinHex} />
        </Col>
      ))
      flush(0)

      const findCombo = (label: string) => nodes().find(n => n.role === "combobox" && n.label === label)!

      // Primitive.ColorPicker
      const pTrigger = findCombo("Primitive Accent")
      expect(scene.performAccessibility({ id: pTrigger.id, action: "expand" })).toBe(true)
      flush(16)
      expect(findCombo("Primitive Accent").expanded).toBe(true)
      expect(scene.performAccessibility({ id: pTrigger.id, action: "collapse" })).toBe(true)
      flush(32)
      expect(findCombo("Primitive Accent").expanded).toBe(false)

      scene.performAccessibility({ id: pTrigger.id, action: "setValue", value: "#10b98180" })
      flush(48)
      expect(primHex()).toBe("#10b98180")
      expect(findCombo("Primitive Accent").value).toBe("#10b98180")

      // Invalid hex safely ignored
      scene.performAccessibility({ id: pTrigger.id, action: "setValue", value: "not-a-color" })
      flush(64)
      expect(primHex()).toBe("#10b98180")

      // Built-in <ColorPicker>
      const bTrigger = findCombo("Built-in Accent")
      expect(scene.performAccessibility({ id: bTrigger.id, action: "expand" })).toBe(true)
      flush(80)
      expect(findCombo("Built-in Accent").expanded).toBe(true)
      expect(scene.performAccessibility({ id: bTrigger.id, action: "collapse" })).toBe(true)
      flush(96)
      expect(findCombo("Built-in Accent").expanded).toBe(false)

      scene.performAccessibility({ id: bTrigger.id, action: "setValue", value: "#ef4444cc" })
      flush(112)
      expect(builtinHex()).toBe("#ef4444cc")
      scene.performAccessibility({ id: bTrigger.id, action: "setValue", value: "invalid" })
      flush(128)
      expect(builtinHex()).toBe("#ef4444cc")
    } finally {
      scene.dispose()
    }
  })
})
