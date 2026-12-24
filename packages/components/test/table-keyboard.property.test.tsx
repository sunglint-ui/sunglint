/** @jsxImportSource @sunglint/ui */
// CA-1 for `<Table>` body rows: one focus stop, an active row that survives virtualization,
// and click ≡ Enter ≡ assistive press.
import { describe, expect, test } from "bun:test"
import { Col, createSignal, type Key } from "@sunglint/ui"
import { render } from "../../testing/src"
import { Button, Table, type TableColumn, type TableSelectionMode } from "../src"

interface Item { id: number; name: string }
const ROWS: readonly Item[] = Array.from({ length: 200 }, (_, i) => ({ id: i, name: `item-${i}` }))
const COLUMNS: readonly TableColumn<Item>[] = [{ key: "name", header: "Name", sortable: true }]
const KEYS = ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "End"] as const
const SIZE = { width: 320, height: 300 }

function mount(options: { mode?: TableSelectionMode; clickable?: boolean; data?: readonly Item[] } = {}) {
  const activated: number[] = []
  const [selected, setSelected] = createSignal<readonly Key[]>([])
  const app = render(() => (
    <Col width={320} height={300}>
      <Table
        columns={COLUMNS}
        data={options.data ?? ROWS}
        rowKey={row => row.id}
        height={200}
        selectionMode={options.mode ?? "none"}
        selectedKeys={selected()}
        onSelectionChange={setSelected}
        onRowClick={options.clickable === false ? undefined : row => { activated.push(row.id) }}
      />
    </Col>
  ), { size: SIZE })
  const grid = () => app.getByRole("listbox", { name: "Table rows" })
  const press = (key: string) => { app.pressKey(key); app.advanceTime(50) }
  const focus = () => { expect(app.focus(grid())).toBe(true); app.advanceTime(50) }
  return { app, grid, press, focus, activated, selected }
}

/** Deterministic xorshift so failures replay from the printed seed. */
function random(seed: number) {
  let x = seed
  return (bound: number) => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5
    return (x >>> 0) % bound
  }
}

describe("Table row keyboard operation", () => {
  test("arrow/Home/End sequences match a reference index, and the active row stays mounted", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const t = mount()
      try {
        const next = random(seed)
        t.focus()
        let index = 0
        const trace: string[] = []
        for (let step = 0; step < 30; step++) {
          const key = KEYS[next(KEYS.length)]
          trace.push(key)
          if (key === "ArrowDown") index = Math.min(ROWS.length - 1, index + 1)
          else if (key === "ArrowUp") index = Math.max(0, index - 1)
          else index = key === "Home" ? 0 : ROWS.length - 1
          t.press(key)
          t.press("Enter")
          expect({ seed, trace, row: t.activated.at(-1) }).toEqual({ seed, trace, row: index })
          expect(t.app.queryByRole("button", { name: `item-${index}` })).not.toBeNull()
          expect(t.grid().value).toBe(`item-${index}`)
          const view = t.grid().bounds
          const row = t.app.getByRole("button", { name: `item-${index}` }).bounds
          expect({ seed, trace, visible: row.y >= view.y - 0.5 && row.y + row.height <= view.y + view.height + 0.5 })
            .toEqual({ seed, trace, visible: true })
        }
        expect(t.activated.length).toBe(30)
      } finally {
        t.app.unmount()
      }
    }
  })

  test("click, Enter, Space, and assistive press activate a row exactly once", () => {
    const t = mount()
    try {
      const row = () => t.app.getByRole("button", { name: "item-1" })
      t.app.click(row())
      // Clicking makes the row active and keeps the keyboard on the table.
      t.press("Enter")
      t.press(" ")
      t.app.press(row())
      expect(t.activated).toEqual([1, 1, 1, 1])
    } finally {
      t.app.unmount()
    }
  })

  test("single selection: Enter, Space, and press equal click", () => {
    const t = mount({ mode: "single" })
    try {
      t.focus()
      t.press("ArrowDown")
      t.press("Enter")
      expect(t.selected()).toEqual([1])
      t.press(" ")
      expect(t.selected()).toEqual([])
      t.app.press(t.app.getByRole("option", { name: "item-1" }))
      expect(t.selected()).toEqual([1])
      expect(t.activated).toEqual([1, 1, 1])
    } finally {
      t.app.unmount()
    }
  })

  test("multiple selection: Space toggles, Shift+Space extends, Enter only activates", () => {
    const t = mount({ mode: "multiple" })
    try {
      t.focus()
      t.press(" ")
      t.press("ArrowDown")
      t.press("ArrowDown")
      t.app.pressKey(" ", { shiftKey: true })
      expect(t.selected()).toEqual([0, 1, 2])
      expect(t.activated).toEqual([])
      t.press("Enter")
      expect(t.selected()).toEqual([0, 1, 2])
      expect(t.activated).toEqual([2])
    } finally {
      t.app.unmount()
    }
  })

  test("multiple selection without onRowClick is still operable by Space", () => {
    const t = mount({ mode: "multiple", clickable: false })
    try {
      t.focus()
      t.press("ArrowDown")
      t.press(" ")
      t.press("Enter")
      expect(t.selected()).toEqual([1])
    } finally {
      t.app.unmount()
    }
  })

  test("the active row follows its key through sorting and falls back when the key disappears", () => {
    const [data, setData] = createSignal<readonly Item[]>(ROWS.slice(0, 5))
    const activated: number[] = []
    const app = render(() => (
      <Col width={320} height={300}>
        <Table columns={COLUMNS} data={data()} rowKey={row => row.id} onRowClick={row => { activated.push(row.id) }} />
      </Col>
    ), { size: SIZE })
    const press = (key: string) => { app.pressKey(key); app.advanceTime(50) }
    try {
      app.focus(app.getByRole("listbox", { name: "Table rows" }))
      press("ArrowDown")
      app.click(app.getByRole("button", { name: "Name" }))
      app.click(app.getByRole("button", { name: "Name" })) // descending
      app.focus(app.getByRole("listbox", { name: "Table rows" }))
      press("Enter")
      press("ArrowDown")
      press("Enter")
      expect(activated).toEqual([1, 0])
      setData(ROWS.slice(2, 5))
      app.advanceTime(50)
      press("Enter")
      expect(activated).toEqual([1, 0, 4])
    } finally {
      app.unmount()
    }
  })

  test("a button inside a custom cell keeps the keyboard after it is clicked", () => {
    let inner = 0, row = 0
    const app = render(() => (
      <Col width={320} height={300}>
        <Table
          columns={[{ key: "name", header: "Name", render: () => <Button onPress={() => { inner++ }}>Edit</Button> }]}
          data={ROWS.slice(0, 1)}
          onRowClick={() => { row++ }}
        />
      </Col>
    ), { size: SIZE })
    try {
      app.click(app.getByRole("button", { name: "Edit" }))
      const before = row
      app.pressKey("Enter")
      expect({ inner, row: row - before }).toEqual({ inner: 2, row: 0 })
    } finally {
      app.unmount()
    }
  })

  test("a display-only table adds no focus stop", () => {
    const t = mount({ clickable: false })
    try {
      expect(t.app.queryByRole("listbox")).toBeNull()
    } finally {
      t.app.unmount()
    }
  })

  test("Tab enters the body from the control before it and leaves in both directions", () => {
    const activated: number[] = []
    const app = render(() => (
      <Col width={320} height={300}>
        <Button>Before</Button>
        <Table columns={[{ key: "name", header: "Name" }]} data={ROWS.slice(0, 3)} onRowClick={row => { activated.push(row.id) }} />
        <Button>After</Button>
      </Col>
    ), { size: SIZE })
    const press = (key: string, shiftKey = false) => { app.pressKey(key, { shiftKey }); app.advanceTime(50) }
    const focused = () => [
      app.getByRole("button", { name: "Before" }),
      app.getByRole("listbox", { name: "Table rows" }),
      app.getByRole("button", { name: "After" }),
    ].filter(node => node.focused).map(node => node.label).join()
    try {
      app.focus(app.getByRole("button", { name: "Before" }))
      press("Tab")
      expect(focused()).toBe("Table rows")
      press("ArrowDown")
      press("Enter")
      expect(activated).toEqual([1])
      press("Tab")
      expect(focused()).toBe("After")
      press("Tab", true)
      expect(focused()).toBe("Table rows")
      press("Tab", true)
      expect(focused()).toBe("Before")
    } finally {
      app.unmount()
    }
  })
})
