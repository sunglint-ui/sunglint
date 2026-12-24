import { Col, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveBreadcrumbDemo() {
  const [expanded, setExpanded] = createSignal(false)
  const [lastClicked, setLastClicked] = createSignal("—")

  return (
    <Col gap={10} width={360}>
      <Primitive.Breadcrumb as={Row} ariaLabel="Project path" class="items-center gap-1">
        <Primitive.Breadcrumb.Link
          as={Row}
          ariaLabel="Workspace"
          onPress={() => setLastClicked("Workspace")}
          class="px-1.5 py-1 rounded hover:bg-s2"
        >
          <Text text="Workspace" accessibility={false} class="text-xs text-muted-text" />
        </Primitive.Breadcrumb.Link>

        <Primitive.Breadcrumb.Separator as={Row}>
          <Text text="/" accessibility={false} class="text-xs text-disabled-text" />
        </Primitive.Breadcrumb.Separator>

        <Show
          when={expanded()}
          fallback={
            <Primitive.Breadcrumb.Ellipsis
              as={Row}
              expanded={false}
              onExpand={() => setExpanded(true)}
              class="px-1.5 py-0.5 rounded hover:bg-s2"
            >
              <Text text="…" accessibility={false} class="text-xs text-muted-text" />
            </Primitive.Breadcrumb.Ellipsis>
          }
        >
          <Primitive.Breadcrumb.Link
            as={Row}
            ariaLabel="Packages"
            onPress={() => setLastClicked("Packages")}
            class="px-1.5 py-1 rounded hover:bg-s2"
          >
            <Text text="Packages" accessibility={false} class="text-xs text-muted-text" />
          </Primitive.Breadcrumb.Link>
        </Show>

        <Primitive.Breadcrumb.Separator as={Row}>
          <Text text="/" accessibility={false} class="text-xs text-disabled-text" />
        </Primitive.Breadcrumb.Separator>

        <Primitive.Breadcrumb.Page as={Row} ariaLabel="Navigation" class="px-1.5 py-1">
          <Text text="Navigation" accessibility={false} class="text-xs font-medium text-text" />
        </Primitive.Breadcrumb.Page>
      </Primitive.Breadcrumb>

      <Text text={`Last clicked: ${lastClicked()}`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
