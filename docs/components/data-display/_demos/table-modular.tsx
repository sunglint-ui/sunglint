import { For, Row, Text } from "@sunglint/ui"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@sunglint/components"

const LEDGER = [
  { id: "INV-101", account: "Compute Cluster", tier: "Pro", total: 1480 },
  { id: "INV-102", account: "Vector Storage", tier: "Team", total: 620 },
  { id: "INV-103", account: "Edge Bandwidth", tier: "Enterprise", total: 2340 },
] as const

export default function TableModularDemo() {
  const grandTotal = LEDGER.reduce((sum, item) => sum + item.total, 0)

  return (
    <Table class="rounded-2xl border border-accent/40 bg-panel/70 overflow-hidden">
      <TableHeader class="bg-accent/10 border-b border-accent/30">
        <TableRow class="bg-transparent">
          <TableHead width={92}>{"Invoice"}</TableHead>
          <TableHead>{"Workspace"}</TableHead>
          <TableHead width={110}>{"Plan"}</TableHead>
          <TableHead width={104} align="right">{"Amount"}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <For each={LEDGER}>
          {(row, index) => (
            <TableRow striped={index() % 2 === 1} class="hover:bg-accent/10">
              <TableCell width={92} class="font-mono text-xs text-muted-text">{row.id}</TableCell>
              <TableCell class="font-medium">{row.account}</TableCell>
              <TableCell width={110}>
                <Row class="h-5 px-2 items-center rounded-full border border-control-border">
                  <Text text={row.tier} class="text-xs font-medium leading-none text-text" />
                </Row>
              </TableCell>
              <TableCell width={104} align="right" class="font-mono tabular-nums">
                {`$${row.total.toLocaleString()}`}
              </TableCell>
            </TableRow>
          )}
        </For>
      </TableBody>
      <TableFooter class="bg-accent/10 border-t border-accent/30">
        <TableRow class="bg-transparent">
          <TableCell class="font-semibold text-text">{"Monthly Total"}</TableCell>
          <TableCell width={104} align="right" class="font-mono font-semibold text-accent">
            {`$${grandTotal.toLocaleString()}`}
          </TableCell>
        </TableRow>
      </TableFooter>
      <TableCaption>{"Modular composition supports custom frames, badges, footers, and row styles."}</TableCaption>
    </Table>
  )
}
