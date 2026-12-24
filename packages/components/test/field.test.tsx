/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import { Checkbox, Field, FieldSet, Input, NumberInput, Switch, fieldVariants } from "../src"

describe("Field & FieldSet", () => {
  test("propagates accessible label, error/invalid state, and disabled state to child form controls", () => {
    const [email, setEmail] = createSignal("")
    const [seats, setSeats] = createSignal<number | undefined>(3)
    const [agree, setAgree] = createSignal(false)
    const [disabled, setDisabled] = createSignal(false)

    const error = () => (email().includes("@") ? undefined : "Enter a valid email address.")

    const app = render(() => (
      <Col width={360} padding={16}>
        <FieldSet
          legend="Team Workspace"
          description="Configure billing and seat limits."
          disabled={disabled()}
        >
          <Field label="Work Email" required error={error()} description="Used for invoices.">
            <Input value={email()} onChange={setEmail} placeholder="you@company.com" />
          </Field>
          <Field label="Seats" description="Billable seats." orientation="horizontal" labelWidth={110}>
            <NumberInput value={seats()} min={1} max={100} onChange={setSeats} />
          </Field>
          <Field label="Terms">
            <Checkbox checked={agree()} onChange={setAgree} ariaLabel="Accept terms" />
          </Field>
        </FieldSet>
      </Col>
    ))
    try {
      // Child Input inherits label from Field via FieldContext
      const emailBox = app.getByRole("textbox", { name: "Work Email" })
      expect(emailBox.disabled).toBe(false)

      // Error message is rendered in place of description
      expect(app.getByLabel("Enter a valid email address.")).toBeTruthy()

      // Typing a valid email clears the error
      expect(app.click(emailBox)).toBe(true)
      expect(app.typeText("alice@sunglint.dev")).toBe(true)
      expect(email()).toBe("alice@sunglint.dev")
      expect(app.queryByLabel("Enter a valid email address.")).toBeNull()

      // Horizontal Field places NumberInput beside the label column (x >= 16 + 110 + 12 = 138)
      const seatsBox = app.getByRole("spinbutton", { name: "Seats" })
      expect(seatsBox.bounds.x).toBeGreaterThanOrEqual(130)

      // FieldSet disabled cascades to every nested Field and control
      setDisabled(true)
      app.flush()
      expect(app.getByRole("textbox", { name: "Work Email" }).disabled).toBe(true)
      expect(app.getByRole("spinbutton", { name: "Seats" }).disabled).toBe(true)
      expect(app.getByRole("checkbox", { name: "Accept terms" }).disabled).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("propagates readOnly and label to Switch and Input independently", () => {
    const [token, setToken] = createSignal("sk_live_demo")
    const [enabled, setEnabled] = createSignal(true)

    const app = render(() => (
      <Col width={320} padding={16} gap={12}>
        <Field label="API Token" readOnly hint="Read-only">
          <Input value={token()} onChange={setToken} />
        </Field>
        <Field label="Public Access" disabled>
          <Switch checked={enabled()} onChange={setEnabled} />
        </Field>
      </Col>
    ))
    try {
      const tokenBox = app.getByRole("textbox", { name: "API Token" })
      expect(app.click(tokenBox)).toBe(true)
      expect(app.typeText("xyz")).toBe(true)
      expect(token()).toBe("sk_live_demo")

      const sw = app.getByRole("switch", { name: "Public Access" })
      expect(sw.disabled).toBe(true)
      app.click(sw)
      expect(enabled()).toBe(true)
    } finally {
      app.unmount()
    }
  })

  test("horizontally centers shorter controls like Switch on the 32px control track to align with Field labels", () => {
    const [retries, setRetries] = createSignal(true)

    const app = render(() => (
      <Col width={460} padding={16}>
        <Field label="Auto-Retry" orientation="horizontal" labelWidth={120}>
          <Switch checked={retries()} onChange={setRetries} ariaLabel="Enable retries" />
        </Field>
      </Col>
    ))
    try {
      const sw = app.getByRole("switch", { name: "Enable retries" })
      // Field starts at y = 16; 32px control track center is y = 16 + 16 = 32
      const swCenterY = sw.bounds.y + sw.bounds.height / 2
      expect(Math.abs(swCenterY - 32)).toBeLessThanOrEqual(0.5)
    } finally {
      app.unmount()
    }
  })

  test("supports compiled class/classList overrides on Field and FieldSet", () => {
    const [warn, setWarn] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})

    tree.mount(() => (
      <FieldSet legend="Auth" class="p-4 rounded-xl bg-panel border border-border">
        <Field
          label="Token"
          class="p-2 rounded-lg bg-surface border border-border"
          classList={{ "border border-danger": warn() }}
        >
          <Input ariaLabel="Token" value="abc" />
        </Field>
      </FieldSet>
    ))

    const fieldset = tree.root.children[0] as HostNode
    const fsProps = fieldset.spec.props as Record<string, any>
    expect(fsProps.padding).toBe(16)
    expect(fsProps.style.fill).toBe("panel")

    const [, styledField] = fieldset.children
    const fieldProps = () => styledField.spec.props as Record<string, any>
    expect(fieldProps().padding).toBe(8)
    expect(fieldProps().style.border).toEqual({ width: 1, color: "border" })
    setWarn(true)
    expect(fieldProps().style.border).toEqual({ width: 1, color: "danger" })
    expect(fieldVariants({ orientation: "horizontal" })).toBeDefined()
  })

  test("clicking Field label activates bound Checkbox and Switch controls via Primitive.Label", () => {
    const [checked, setChecked] = createSignal(false)
    const [enabled, setEnabled] = createSignal(false)

    const app = render(() => (
      <Col width={320} padding={16} gap={12}>
        <Field label="Newsletter">
          <Checkbox checked={checked()} onChange={setChecked} />
        </Field>
        <Field label="Beta Features" orientation="horizontal" labelWidth={120}>
          <Switch checked={enabled()} onChange={setEnabled} />
        </Field>
      </Col>
    ))
    try {
      const box = app.getByRole("checkbox", { name: "Newsletter" })
      expect(app.click({ x: box.bounds.x + 12, y: box.bounds.y - 12 })).toBe(true)
      expect(checked()).toBe(true)

      const sw = app.getByRole("switch", { name: "Beta Features" })
      expect(app.click({ x: 30, y: sw.bounds.y + sw.bounds.height / 2 })).toBe(true)
      expect(enabled()).toBe(true)
    } finally {
      app.unmount()
    }
  })
})
