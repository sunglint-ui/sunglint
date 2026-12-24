import { Col, LazyList, Row, Text, createScrollController } from "@sunglint/ui"
import { Button } from "@sunglint/components"

interface LogEntry {
  readonly id: string
  readonly index: number
  readonly level: "INFO" | "WARN" | "PERF"
  readonly message: string
}

const LOGS: readonly LogEntry[] = Array.from({ length: 10_000 }, (_, i) => ({
  id: `log-${i + 1}`,
  index: i + 1,
  level: i % 11 === 0 ? "WARN" : i % 4 === 0 ? "PERF" : "INFO",
  message:
    i % 3 === 0
      ? "Frame committed via instanced SDF batch with zero virtual DOM allocation."
      : `Shader pipeline pass #${i + 1} completed in ${(0.18 + (i % 9) * 0.04).toFixed(2)} ms`,
}))

export default function LazyListDemo() {
  const controller = createScrollController()
  const metrics = () => controller.metrics.get()

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Row class="gap-1.5">
          <Button size="sm" variant="outline" onPress={() => controller.scrollToStart()}>Top</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("log-5000", { align: "center" })}>Jump #5,000</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollToEnd()}>Bottom</Button>
        </Row>
        <Text
          text={`y=${Math.round(metrics().offset).toLocaleString()} / ${Math.round(metrics().maxOffset).toLocaleString()} px`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
      </Row>

      <LazyList
        controller={controller}
        height={210}
        items={LOGS}
        itemKey={item => item.id}
        estimatedItemHeight={42}
        overscan={160}
        gap={6}
        padding={8}
        style={{ fill: "surface", radius: 12, border: { width: 1, color: "border" } }}
        renderItem={item => (
          <Row
            id={item.id}
            class="px-3 py-2 items-center justify-between gap-3 rounded-lg bg-panel"
          >
            <Row class="items-center gap-2">
              <Text text={`#${item.index}`} class="w-14 text-xs font-mono tabular-nums text-muted-text" />
              <Row
                class="h-5 px-2 items-center rounded-full"
                classList={{
                  "bg-warning/15 border border-warning/35": item.level === "WARN",
                  "bg-surface border border-border": item.level === "PERF",
                  "border border-control-border": item.level === "INFO",
                }}
              >
                <Text
                  text={item.level}
                  class="text-xs font-medium leading-none"
                  classList={{
                    "text-warning": item.level === "WARN",
                    "text-text": item.level !== "WARN",
                  }}
                />
              </Row>
            </Row>
            <Text text={item.message} grow={1} class="text-xs text-text truncate" />
          </Row>
        )}
      />
    </Col>
  )
}
