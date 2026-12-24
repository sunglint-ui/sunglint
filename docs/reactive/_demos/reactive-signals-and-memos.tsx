import { Col, Row, Text, batch, createMemo, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function SignalsMemoDemo() {
  const [price, setPrice] = createSignal(24)
  const [seats, setSeats] = createSignal(3)
  const total = createMemo(() => price() * seats())
  const tier = createMemo(() => (total() >= 150 ? "Enterprise" : total() >= 75 ? "Team" : "Starter"))

  const resetAll = () => {
    // batch() coalesces multiple signal writes into a single reactive flush
    batch(() => {
      setPrice(24)
      setSeats(3)
    })
  }

  return (
    <Col maxWidth={420} class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text={`$${price()} × ${seats()} seats = $${total()}/mo`} class="text-sm font-semibold font-mono tabular-nums text-text" />
        <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
          <Text text={tier()} class="text-xs font-medium leading-none text-text" />
        </Row>
      </Row>
      <Row class="items-center gap-2">
        <Button size="sm" variant="outline" onPress={() => setSeats(n => n + 1)}>+1 Seat</Button>
        <Button size="sm" variant="outline" disabled={seats() <= 1} onPress={() => setSeats(n => Math.max(1, n - 1))}>-1 Seat</Button>
        <Button size="sm" variant="outline" onPress={() => setPrice(p => p + 10)}>+$10 Price</Button>
        <Button size="sm" variant="ghost" onPress={resetAll}>Reset</Button>
      </Row>
    </Col>
  )
}
