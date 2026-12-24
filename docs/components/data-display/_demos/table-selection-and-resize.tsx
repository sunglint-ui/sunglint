import { Col, Row, Text, createSignal, type Key } from "@sunglint/ui"
import { Button, Table, type TableColumn } from "@sunglint/components"

interface Member {
  id: string
  name: string
  email: string
  role: string
}

const MEMBERS: readonly Member[] = [
  { id: "m-1", name: "Ada Lovelace", email: "ada@sunglint.dev", role: "Owner" },
  { id: "m-2", name: "Alan Turing", email: "alan@sunglint.dev", role: "Admin" },
  { id: "m-3", name: "Grace Hopper", email: "grace@sunglint.dev", role: "Maintainer" },
  { id: "m-4", name: "Ken Thompson", email: "ken@sunglint.dev", role: "Engineer" },
]

const COLUMNS: readonly TableColumn<Member>[] = [
  { key: "name", header: "Name", width: 150, minWidth: 100, sortable: true },
  { key: "email", header: "Email", minWidth: 140, sortable: true },
  { key: "role", header: "Role", width: 110, minWidth: 80, sortable: true },
]

export default function TableSelectionResizeDemo() {
  const [selected, setSelected] = createSignal<readonly Key[]>(["m-1"])

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between">
        <Text
          text={`Selected: ${selected().length} of ${MEMBERS.length} members · Drag column edges to resize`}
          class="text-xs text-muted-text"
        />
        <Button size="sm" variant="ghost" disabled={selected().length === 0} onPress={() => setSelected([])}>Clear</Button>
      </Row>
      <Table
        columns={COLUMNS}
        data={MEMBERS}
        rowKey={r => r.id}
        selectionMode="multiple"
        selectedKeys={selected()}
        onSelectionChange={setSelected}
        resizable
      />
    </Col>
  )
}
