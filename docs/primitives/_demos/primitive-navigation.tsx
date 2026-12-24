import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

const ROUTES = [
  { id: "overview", label: "Overview" },
  { id: "analytics", label: "Analytics" },
  { id: "deployments", label: "Deployments" },
  { id: "settings", label: "Settings" },
] as const

export default function PrimitiveNavigationDemo() {
  const [route, setRoute] = createSignal<(typeof ROUTES)[number]["id"]>("overview")

  return (
    <Col gap={10} width={360}>
      <Primitive.Navigation
        as={Row}
        ariaLabel="Workspace navigation"
        class="p-1 gap-1 rounded-lg bg-s2 border border-border"
      >
        {ROUTES.map(item => (
          <Primitive.Navigation.Link
            as={Row}
            ariaLabel={item.label}
            active={route() === item.id}
            onPress={() => setRoute(item.id)}
            class={cn(
              "px-2.5 py-1.5 rounded-md transition-colors duration-100",
              route() === item.id ? "bg-surface shadow-xs" : "hover:bg-s3",
            )}
          >
            <Text
              text={item.label}
              accessibility={false}
              class={cn(
                "text-xs",
                route() === item.id ? "font-medium text-text" : "text-muted-text",
              )}
            />
          </Primitive.Navigation.Link>
        ))}
      </Primitive.Navigation>

      <Text text={`Active route: ${route()}`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
