import { Col, Row, Text } from "@sunglint/ui"
import { Table, type TableColumn } from "@sunglint/components"

interface Invoice {
  id: string
  customer: string
  method: string
  amount: number
  status: "Paid" | "Pending" | "Overdue"
}

const INVOICES: readonly Invoice[] = [
  { id: "INV-001", customer: "Acme Corp", method: "Credit Card", amount: 1250, status: "Paid" },
  { id: "INV-002", customer: "Globex Industries", method: "Wire Transfer", amount: 4820, status: "Pending" },
  { id: "INV-003", customer: "Initech LLC", method: "Credit Card", amount: 640, status: "Paid" },
  { id: "INV-004", customer: "Umbrella Labs", method: "ACH Debit", amount: 2150, status: "Overdue" },
  { id: "INV-005", customer: "Stark Systems", method: "Wire Transfer", amount: 9400, status: "Paid" },
]

const COLUMNS: readonly TableColumn<Invoice>[] = [
  { key: "id", header: "Invoice", width: 100, sortable: true },
  { key: "customer", header: "Customer", sortable: true },
  { key: "method", header: "Method", width: 120 },
  {
    key: "status",
    header: "Status",
    width: 96,
    sortable: true,
    render: row => (
      <Row
        class={
          row.status === "Paid"
            ? "px-2 py-0.5 rounded-full bg-success/12"
            : row.status === "Overdue"
              ? "px-2 py-0.5 rounded-full bg-danger/10"
              : "px-2 py-0.5 rounded-full bg-panel border border-border"
        }
      >
        <Text
          text={row.status}
          class={
            row.status === "Paid"
              ? "text-xs font-medium text-success"
              : row.status === "Overdue"
                ? "text-xs font-medium text-danger"
                : "text-xs font-medium text-muted-text"
          }
        />
      </Row>
    ),
  },
  {
    key: "amount",
    header: "Amount",
    width: 104,
    align: "right",
    sortable: true,
    accessor: row => row.amount,
    render: row => (
      <Text
        text={`$${row.amount.toLocaleString()}`}
        class="text-sm font-mono tabular-nums text-text"
      />
    ),
  },
]

export default function TableBasicDemo() {
  return (
    <Col class="gap-2">
      <Text text="Click any sortable header to cycle ascending, descending, or default order:" class="text-xs text-muted-text" />
      <Table columns={COLUMNS} data={INVOICES} rowKey={r => r.id} striped />
    </Col>
  )
}
