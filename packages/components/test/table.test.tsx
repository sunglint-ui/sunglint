/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createScrollController, createSignal, type Key } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import {
  Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow,
  resolveTableColumnTrack, type TableColumn,
} from "../src"

interface Invoice {
  id: string
  customer: string
  amount: number
  status: string
}

const INVOICES: readonly Invoice[] = [
  { id: "INV-001", customer: "Acme Corp", amount: 250, status: "Paid" },
  { id: "INV-002", customer: "Globex", amount: 1200, status: "Pending" },
  { id: "INV-003", customer: "Initech", amount: 480, status: "Paid" },
  { id: "INV-004", customer: "Umbrella", amount: 85, status: "Overdue" },
]

const COLUMNS: readonly TableColumn<Invoice>[] = [
  { key: "id", header: "Invoice", width: 110, sortable: true },
  { key: "customer", header: "Customer", sortable: true },
  { key: "amount", header: "Amount", width: 110, align: "right", sortable: true, accessor: r => r.amount },
  { key: "status", header: "Status", width: 100 },
]

describe("Table", () => {
  test("resolves flexible and fixed column tracks cleanly with overrides and clamping", () => {
    const track = resolveTableColumnTrack(COLUMNS, {}, false, 600)
    // Fixed: 110 + 110 + 100 = 320; flexible "customer" gets remaining 280
    expect(track.widths).toEqual([110, 280, 110, 100])
    expect(track.offsets).toEqual([0, 110, 390, 500])
    expect(track.totalWidth).toBe(600)

    const withOverride = resolveTableColumnTrack(COLUMNS, { id: 160 }, true, 600)
    // Checkbox (40) + id (160) + amount (110) + status (100) = 410; customer gets 190
    expect(withOverride.widths).toEqual([40, 160, 190, 110, 100])
    expect(withOverride.totalWidth).toBe(600)
  })

  test("sorts columns (asc -> desc -> none), aligns header and body columns, and supports multi-row selection", () => {
    const [selected, setSelected] = createSignal<readonly Key[]>([])

    const app = render(() => (
      <Col width={560} height={360} padding={16}>
        <Table
          columns={COLUMNS}
          data={INVOICES}
          rowKey={row => row.id}
          selectionMode="multiple"
          selectedKeys={selected()}
          onSelectionChange={setSelected}
        />
      </Col>
    ), { size: { width: 560, height: 360 } })
    try {
      // Check header and body alignment: "Acme Corp" cell starts right after checkbox + Invoice column
      const acme = app.getByLabel("Acme Corp")
      const inv1 = app.getByLabel("INV-001")
      expect(acme.bounds.x).toBeGreaterThan(inv1.bounds.x + 80)

      // Sort by Amount ascending -> 85 (Umbrella) moves above 1200 (Globex)
      const amountHeader = app.getByRole("button", { name: "Amount" })
      expect(amountHeader.value).toBe("none")
      expect(app.click(amountHeader)).toBe(true)
      expect(app.getByRole("button", { name: "Amount" }).value).toBe("asc")
      expect(app.getByLabel("Umbrella").bounds.y).toBeLessThan(app.getByLabel("Globex").bounds.y)

      // Click again -> descending -> Globex (1200) moves above Umbrella (85)
      expect(app.click(app.getByRole("button", { name: "Amount" }))).toBe(true)
      expect(app.getByRole("button", { name: "Amount" }).value).toBe("desc")
      expect(app.getByLabel("Globex").bounds.y).toBeLessThan(app.getByLabel("Umbrella").bounds.y)

      // Click third time -> unsorted (original order restored)
      expect(app.click(app.getByRole("button", { name: "Amount" }))).toBe(true)
      expect(app.getByRole("button", { name: "Amount" }).value).toBe("none")
      expect(app.getByLabel("Acme Corp").bounds.y).toBeLessThan(app.getByLabel("Umbrella").bounds.y)

      // Select one row -> header checkbox becomes mixed (indeterminate)
      expect(app.click(app.getByRole("checkbox", { name: "Select row INV-001" }))).toBe(true)
      expect(selected()).toEqual(["INV-001"])
      expect(app.getByRole("checkbox", { name: "Select all rows" }).checked).toBe("mixed")

      // Click Select all -> selects all 4 rows
      expect(app.click(app.getByRole("checkbox", { name: "Select all rows" }))).toBe(true)
      expect(selected()).toHaveLength(4)
      expect(app.getByRole("checkbox", { name: "Select all rows" }).checked).toBe(true)

      // Click Select all again -> clears all
      expect(app.click(app.getByRole("checkbox", { name: "Select all rows" }))).toBe(true)
      expect(selected()).toEqual([])
      expect(app.getByRole("checkbox", { name: "Select all rows" }).checked).toBe(false)
    } finally {
      app.unmount()
    }
  })

  test("virtualizes 10,000 rows via custom layout protocol, jumps with scrollTo, and syncs sticky header horizontally", () => {
    const controller = createScrollController()
    const bigData = Array.from({ length: 10_000 }, (_, i) => ({
      id: `row-${i}`,
      name: `Service #${i}`,
      region: `us-east-${i % 4}`,
      latency: `${(i % 50) + 1} ms`,
      notes: `Cluster node ${i}`,
    }))
    const wideColumns: readonly TableColumn<typeof bigData[number]>[] = [
      { key: "id", header: "ID", width: 120 },
      { key: "name", header: "Service", width: 200 },
      { key: "region", header: "Region", width: 180 },
      { key: "latency", header: "Latency", width: 140 },
      { key: "notes", header: "Notes", width: 220 },
    ]

    const app = render(() => (
      <Col width={420} height={260} padding={10}>
        <Table
          columns={wideColumns}
          data={bigData}
          rowKey={row => row.id}
          height={240}
          size="sm"
          controller={controller}
        />
      </Col>
    ), { size: { width: 420, height: 260 } })
    try {
      // Row 0 is mounted, far row 5000 is NOT mounted initially
      expect(app.queryByLabel("Service #0")).not.toBeNull()
      expect(app.queryByLabel("Service #5000")).toBeNull()

      // Jump directly to row-5000 via custom layout viewport request handling
      controller.scrollTo("row-5000", { align: "center" })
      app.flush()
      app.flush()
      expect(app.queryByLabel("Service #5000")).not.toBeNull()
      expect(app.queryByLabel("Service #0")).toBeNull()

      // Horizontal scroll shifts sticky header in lockstep with body columns
      const headerBefore = app.getByLabel("Service").bounds.x
      const cellBefore = app.getByLabel("Service #5000").bounds.x
      expect(headerBefore).toBeCloseTo(cellBefore, 0)
      controller.scrollToOffset({ x: 80 })
      app.flush()
      const headerAfter = app.getByLabel("Service").bounds.x
      const cellAfter = app.getByLabel("Service #5000").bounds.x
      expect(headerBefore - headerAfter).toBeCloseTo(80, 0)
      expect(cellBefore - cellAfter).toBeCloseTo(80, 0)
      expect(headerAfter).toBeCloseTo(cellAfter, 0)
    } finally {
      app.unmount()
    }
  })

  test("supports interactive column drag resizing and empty state", () => {
    const [rows, setRows] = createSignal<readonly Invoice[]>(INVOICES)

    const app = render(() => (
      <Col width={560} height={320} padding={16}>
        <Table
          columns={COLUMNS}
          data={rows()}
          rowKey={row => row.id}
          resizable
          emptyText="No invoices found."
        />
      </Col>
    ), { size: { width: 560, height: 320 } })
    try {
      const invHeader = app.getByRole("button", { name: "Invoice" })
      const customerBefore = app.getByLabel("Acme Corp").bounds.x

      // Drag right edge of Invoice header (+60px wider)
      const handleX = invHeader.bounds.x + invHeader.bounds.width - 2
      const handleY = invHeader.bounds.y + invHeader.bounds.height / 2
      expect(app.drag({ x: handleX, y: handleY }, { x: handleX + 60, y: handleY })).toBe(true)

      const customerAfter = app.getByLabel("Acme Corp").bounds.x
      expect(customerAfter - customerBefore).toBeCloseTo(60, 0)

      // Resizer seam also exposes keyboard width nudging (role="slider", step=10, Shift=40)
      const invSlider = app.getByRole("slider", { name: "Resize Invoice column" })
      expect(app.focus(invSlider)).toBe(true)
      app.pressKey("ArrowRight")
      expect(app.getByLabel("Acme Corp").bounds.x - customerAfter).toBeCloseTo(10, 0)
      app.pressKey("ArrowLeft", { shiftKey: true })
      expect(app.getByLabel("Acme Corp").bounds.x - customerAfter).toBeCloseTo(-30, 0)

      // Empty state
      setRows([])
      app.flush()
      expect(app.queryByLabel("No invoices found.")).not.toBeNull()
    } finally {
      app.unmount()
    }
  })

  test("supports modular Table subcomponents and compiled class/classList overrides", () => {
    const [accent, setAccent] = createSignal(false)

    const app = render(() => (
      <Col width={520} height={300} padding={16}>
        <Table class="rounded-2xl border border-accent/40">
          <TableHeader>
            <TableRow>
              <TableHead class="w-24">{"ID"}</TableHead>
              <TableHead>{"Service"}</TableHead>
              <TableHead align="right" class="w-28">{"Latency"}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow selected>
              <TableCell class="w-24 font-mono">{"S-01"}</TableCell>
              <TableCell>{"gpu-composer"}</TableCell>
              <TableCell align="right" class="w-28 font-mono">{"2.1 ms"}</TableCell>
            </TableRow>
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell>{"Total"}</TableCell>
              <TableCell align="right">{"1 service"}</TableCell>
            </TableRow>
          </TableFooter>
          <TableCaption>{"Realtime cluster latency"}</TableCaption>
        </Table>
      </Col>
    ), { size: { width: 520, height: 300 } })
    try {
      expect(app.queryByLabel("ID")).not.toBeNull()
      expect(app.queryByLabel("gpu-composer")).not.toBeNull()
      const latencyHeader = app.getByLabel("Latency")
      const latencyCell = app.getByLabel("2.1 ms")
      expect(latencyCell.bounds.x + latencyCell.bounds.width).toBeCloseTo(latencyHeader.bounds.x + latencyHeader.bounds.width, 0)
      expect(app.queryByLabel("Realtime cluster latency")).not.toBeNull()
    } finally {
      app.unmount()
    }

    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Table
          columns={COLUMNS}
          data={INVOICES}
          rowKey={r => r.id}
          class="rounded-2xl bg-surface/85 border border-accent/50"
          classList={{ "p-2": accent() }}
        />
        <Table
          class="rounded-none bg-panel p-2 border border-border"
        >
          <TableBody>
            <TableRow class="h-9 bg-surface px-2">
              <TableCell class="text-xs font-semibold text-text">{"Custom"}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Col>
    ))

    const rootCol = tree.root.children[0]
    const [styledDataTable, customTable] = rootCol.children
    const dataProps = styledDataTable.spec.props as Record<string, any>
    expect(dataProps.style.fill).toBe("surface/85")
    expect(dataProps.style.radius).toBe(16)
    expect(dataProps.style.border).toEqual({ width: 1, color: "accent/50" })

    setAccent(true)
    expect((styledDataTable.spec.props as Record<string, any>).padding).toBe(8)

    const customProps = customTable.spec.props as Record<string, any>
    expect(customProps.padding).toBe(8)
    expect(customProps.style.fill).toBe("panel")
    expect(customProps.style.radius).toBe(0)
    expect(customProps.style.border).toEqual({ width: 1, color: "border" })
  })
})
