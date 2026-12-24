import { Col, Row, Show, Text, createSignal } from "@sunglint/ui"
import { Button, Field, Icon, Input, InputGroup } from "@sunglint/components"
import { Search, X } from "lucide"

export default function InputAdornments() {
  const [query, setQuery] = createSignal("WebGPU shaders")
  const [password, setPassword] = createSignal("s3cur3-pass")
  const [reveal, setReveal] = createSignal(false)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Field label="Quick Search">
        <InputGroup>
          <Icon icon={Search} size="sm" class="text-muted-text" />
          <Input
            type="search"
            placeholder="Filter components…"
            value={query()}
            onChange={setQuery}
          />
          <Show when={query().length > 0}>
            <Button size="icon-sm" variant="ghost" ariaLabel="Clear search" onPress={() => setQuery("")}>
              <Icon icon={X} size="xs" />
            </Button>
          </Show>
          <Row class="px-1.5 py-0.5 rounded bg-panel border border-border">
            <Text text="⌘K" accessibility={false} class="text-xs font-mono text-muted-text" />
          </Row>
        </InputGroup>
      </Field>

      <Field label="API Token">
        <InputGroup>
          <Input
            type={reveal() ? "text" : "password"}
            value={password()}
            onChange={setPassword}
          />
          <Button size="sm" variant="ghost" onPress={() => setReveal(v => !v)}>{reveal() ? "Hide" : "Show"}</Button>
        </InputGroup>
      </Field>
    </Col>
  )
}
