import { Col, Show, createMemo, createSignal } from "@sunglint/ui"
import { Button, Input, InputGroup, Table, type TableColumn } from "@sunglint/components"

interface PackageRow {
  name: string
  version: string
  target: string
}

const PACKAGES: readonly PackageRow[] = [
  { name: "@sunglint/ui", version: "0.14.2", target: "Shared Runtime" },
  { name: "@sunglint/tailwind", version: "0.14.2", target: "Compiler & Tokens" },
  { name: "@sunglint/components", version: "0.14.2", target: "UI Primitives" },
  { name: "@sunglint/web", version: "0.14.2", target: "WebGPU / WebGL2" },
  { name: "@sunglint/native", version: "0.14.2", target: "macOS / Windows" },
]

const COLUMNS: readonly TableColumn<PackageRow>[] = [
  { key: "name", header: "Package", sortable: true },
  { key: "version", header: "Version", width: 100 },
  { key: "target", header: "Target", width: 160, sortable: true },
]

export default function TableFilterDemo() {
  const [query, setQuery] = createSignal("")
  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase()
    if (!q) return PACKAGES
    return PACKAGES.filter(pkg => pkg.name.toLowerCase().includes(q) || pkg.target.toLowerCase().includes(q))
  })

  return (
    <Col minHeight={270} class="gap-2.5">
      <InputGroup maxWidth={320}>
        <Input
          placeholder="Filter packages (try 'web' or 'xyz')..."
          value={query()}
          onChange={setQuery}
        />
        <Show when={query().length > 0}>
          <Button variant="ghost" size="icon-sm" ariaLabel="Clear filter" onPress={() => setQuery("")}>×</Button>
        </Show>
      </InputGroup>
      <Table
        columns={COLUMNS}
        data={filtered()}
        rowKey={r => r.name}
        emptyText="No matching packages found."
      />
    </Col>
  )
}
