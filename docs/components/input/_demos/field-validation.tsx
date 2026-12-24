import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Field, Input, InputGroup, NumberInput, Textarea } from "@sunglint/components"

export default function FieldValidation() {
  const [email, setEmail] = createSignal("invalid-email")
  const [budget, setBudget] = createSignal<number | undefined>(50)
  const [summary, setSummary] = createSignal("Short")
  const [submitted, setSubmitted] = createSignal(false)

  const emailError = () => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email()) ? undefined : "Enter a valid email address.")
  const budgetError = () => ((budget() ?? 0) >= 100 ? undefined : "Minimum monthly budget is $100.")
  const summaryError = () => (summary().trim().length >= 12 ? undefined : "Provide at least 12 characters.")
  const hasErrors = () => Boolean(emailError() || budgetError() || summaryError())

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field label="Contact Email" required error={emailError()} description="Receipts are sent here.">
        <Input value={email()} onChange={v => { setEmail(v); setSubmitted(false) }} placeholder="you@company.com" />
      </Field>
      <Field label="Monthly Budget" required error={budgetError()} description="Billed on the 1st of each month.">
        <InputGroup width={180}>
          <Text text="$" accessibility={false} class="text-sm text-muted-text" />
          <NumberInput value={budget()} step={25} clampOnBlur={false} onChange={v => { setBudget(v); setSubmitted(false) }} />
        </InputGroup>
      </Field>
      <Field label="Project Summary" required hint={`${summary().length} chars`} error={summaryError()}>
        <Textarea rows={2} value={summary()} onChange={v => { setSummary(v); setSubmitted(false) }} />
      </Field>
      <Row class="items-center justify-between pt-1">
        <Text
          text={submitted() ? "Form saved!" : hasErrors() ? "Resolve highlighted fields." : "All fields valid."}
          class={submitted() ? "text-xs text-accent" : hasErrors() ? "text-xs text-danger" : "text-xs text-muted-text"}
        />
        <Button size="sm" disabled={hasErrors()} onPress={() => setSubmitted(true)}>Submit</Button>
      </Row>
    </Col>
  )
}
