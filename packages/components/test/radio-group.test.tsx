/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Text, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Label, Radio, RadioGroup, radioIndicatorVariants } from "../src"

describe("RadioGroup & Radio", () => {
  test("selects via click and navigates with arrow keys, Home, and End while skipping disabled options", () => {
    const [plan, setPlan] = createSignal<"free" | "pro" | "enterprise" | "team">("free")

    const app = render(() => (
      <RadioGroup value={plan()} onChange={setPlan}>
        <Label text="Free"><Radio value="free" /><Text text="Free" accessibility={false} /></Label>
        <Label text="Pro"><Radio value="pro" /><Text text="Pro" accessibility={false} /></Label>
        <Label text="Team" disabled><Radio value="team" disabled /><Text text="Team" accessibility={false} /></Label>
        <Label text="Enterprise"><Radio value="enterprise" /><Text text="Enterprise" accessibility={false} /></Label>
      </RadioGroup>
    ))
    try {
      const free = app.getByRole("radio", { name: "Free" })
      const pro = app.getByRole("radio", { name: "Pro" })
      const team = app.getByRole("radio", { name: "Team" })
      const enterprise = app.getByRole("radio", { name: "Enterprise" })

      expect(free.checked).toBe(true)
      expect(pro.checked).toBe(false)
      expect(team.disabled).toBe(true)

      expect(app.click(pro)).toBe(true)
      expect(plan()).toBe("pro")
      expect(app.getByRole("radio", { name: "Pro" }).checked).toBe(true)
      expect(app.getByRole("radio", { name: "Free" }).checked).toBe(false)

      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(plan()).toBe("enterprise")
      expect(app.getByRole("radio", { name: "Enterprise" }).focused).toBe(true)

      expect(app.pressKey("ArrowDown")).toBe(true)
      expect(plan()).toBe("free")
      expect(app.getByRole("radio", { name: "Free" }).focused).toBe(true)

      expect(app.pressKey("ArrowUp")).toBe(true)
      expect(plan()).toBe("enterprise")

      expect(app.pressKey("Home")).toBe(true)
      expect(plan()).toBe("free")
      expect(app.pressKey("End")).toBe(true)
      expect(plan()).toBe("enterprise")

      app.click(team)
      expect(plan()).toBe("enterprise")
    } finally {
      app.unmount()
    }
  })

  test("supports horizontal layout, composable children (card), and group-level disabled state", () => {
    const [density, setDensity] = createSignal("comfortable")
    const [disabled, setDisabled] = createSignal(false)

    const app = render(() => (
      <RadioGroup orientation="horizontal" value={density()} onChange={setDensity} disabled={disabled()}>
        <Radio value="compact" ariaLabel="Compact" class="surface-card p-3 gap-2.5 items-center">
          <Text text="Compact" accessibility={false} />
        </Radio>
        <Radio value="comfortable" ariaLabel="Comfortable" class="surface-card p-3 gap-2.5 items-center">
          <Text text="Comfortable" accessibility={false} />
        </Radio>
      </RadioGroup>
    ))
    try {
      const compact = app.getByRole("radio", { name: "Compact" })
      const comfortable = app.getByRole("radio", { name: "Comfortable" })
      expect(compact.bounds.y).toBe(comfortable.bounds.y)
      expect(comfortable.bounds.x).toBeGreaterThan(compact.bounds.x)

      app.click(compact)
      expect(density()).toBe("compact")

      setDisabled(true)
      app.flush()
      expect(app.getByRole("radio", { name: "Comfortable" }).disabled).toBe(true)
      app.click(app.getByRole("radio", { name: "Comfortable" }))
      expect(density()).toBe("compact")
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides on indicator and composable child cards", () => {
    const [val, setVal] = createSignal("a")
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <RadioGroup value={val()} onChange={setVal} class="p-2 rounded-lg bg-panel">
        <Radio
          value="a"
          ariaLabel="Custom dot"
          class="size-5 rounded-full bg-panel border border-emerald-500"
          classList={{ "bg-emerald-500": val() === "a" }}
        />
        <Radio value="b" ariaLabel="Card B" class="surface-card p-3 rounded-2xl border border-accent gap-2">
          <Text text="Card B" accessibility={false} />
        </Radio>
      </RadioGroup>
    ))

    const group = tree.root.children[0] as HostNode
    expect((group.spec.props as Record<string, any>).style.fill).toBe("panel")

    const [dotNode, cardNode] = group.children
    expect(dotNode.spec.kind).toBe("rect")
    const dotProps = () => dotNode.spec.props as Record<string, any>
    expect(dotProps().width).toBe(20)
    expect(dotProps().style.fill).toBe("emerald-500")
    setVal("b")
    expect(dotProps().style.fill).toBe("panel")

    expect((cardNode.spec.props as Record<string, any>).style.radius).toBe(16)
    expect(radioIndicatorVariants({ selected: true })).toBeDefined()
  })
})
