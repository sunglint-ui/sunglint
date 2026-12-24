import { Col, Layers, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Skeleton } from "@sunglint/components"

export default function SkeletonCardDemo() {
  const [loading, setLoading] = createSignal(true)

  return (
    <Col minHeight={200} class="gap-3">
      <Row>
        <Button size="sm" variant="outline" onPress={() => setLoading(v => !v)}>{loading() ? "Show Loaded Content" : "Show Skeleton"}</Button>
      </Row>

      <Col maxWidth={380} class="p-4 gap-3 rounded-xl bg-surface border border-border">
        {loading() ? (
          <>
            <Row class="items-center gap-3">
              <Skeleton circle height={40} />
              <Col grow={1} class="gap-2">
                <Skeleton width={140} height={14} />
                <Skeleton width={100} height={12} />
              </Col>
            </Row>
            <Col class="gap-2">
              <Skeleton height={12} />
              <Skeleton width="80%" height={12} />
            </Col>
          </>
        ) : (
          <>
            <Row class="items-center gap-3">
              <Layers class="size-10">
                <Row sizing="matchParent" align="center" justify="center" class="rounded-full bg-panel border border-border">
                  <Text text="AL" class="text-xs font-semibold text-text" />
                </Row>
                <Rect alignSelf="end" justifySelf="end" class="size-2.5 rounded-full bg-success border border-surface" />
              </Layers>
              <Col class="gap-0.5">
                <Text text="Ada Lovelace" class="text-sm font-semibold text-text" />
                <Text text="Principal Graphics Architect" class="text-xs text-muted-text" />
              </Col>
            </Row>
            <Text
              text="GPU scene graph hydrated with zero layout shift."
              class="text-sm text-muted-text"
            />
          </>
        )}
      </Col>
    </Col>
  )
}
