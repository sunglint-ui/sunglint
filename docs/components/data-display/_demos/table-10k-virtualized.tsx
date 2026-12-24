import { Col, Row, Text, createScrollController } from "@sunglint/ui"
import { Button, Table, type TableColumn } from "@sunglint/components"

interface MetricRow {
  id: string
  service: string
  region: string
  p50: number
  p99: number
  rps: number
}

const REGIONS = ["us-east-1", "us-west-2", "eu-central-1", "ap-northeast-1"] as const
const SERVICES = ["api-gateway", "gpu-composer", "shader-cache", "auth-edge", "glyph-packer"] as const

const BIG_DATA: readonly MetricRow[] = Array.from({ length: 10_000 }, (_, i) => ({
  id: `row-${i + 1}`,
  service: `${SERVICES[i % SERVICES.length]}-${String((i % 97) + 1).padStart(2, "0")}`,
  region: REGIONS[i % REGIONS.length],
  p50: Number((1.2 + ((i * 7) % 40) * 0.1).toFixed(1)),
  p99: Number((4.5 + ((i * 13) % 90) * 0.2).toFixed(1)),
  rps: 420 + ((i * 37) % 1800),
}))

const WIDE_COLUMNS: readonly TableColumn<MetricRow>[] = [
  { key: "id", header: "ID", width: 100, sortable: true },
  { key: "service", header: "Service", width: 180, sortable: true },
  { key: "region", header: "Region", width: 140, sortable: true },
  { key: "p50", header: "p50 (ms)", width: 100, align: "right", sortable: true, accessor: r => r.p50 },
  { key: "p99", header: "p99 (ms)", width: 100, align: "right", sortable: true, accessor: r => r.p99 },
  { key: "rps", header: "Req / s", width: 110, align: "right", sortable: true, accessor: r => r.rps },
]

export default function TableVirtualizedDemo() {
  const controller = createScrollController()

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text text="10,000 rows · O(visible) mounted nodes · sticky synced header" class="text-xs text-muted-text" />
        <Row class="items-center gap-1.5">
          <Button size="sm" variant="outline" onPress={() => controller.scrollToStart()}>Top</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("row-5000", { align: "center" })}>Row #5,000</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollToEnd()}>Bottom</Button>
        </Row>
      </Row>
      <Table
        columns={WIDE_COLUMNS}
        data={BIG_DATA}
        rowKey={r => r.id}
        size="sm"
        height={280}
        striped
        resizable
        controller={controller}
      />
    </Col>
  )
}
