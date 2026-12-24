import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Code } from "@sunglint/components"

const SNIPPET = `import { defineCustomPass } from "@sunglint/ui"

export const pulsePass = defineCustomPass({
  name: "pulse-field",
  topology: "triangle-list",
  wgsl: "@vertex fn vs() ... @fragment fn fs() ...",
})`

export default function CodeBlockDemo() {
  const [copyCount, setCopyCount] = createSignal(0)

  return (
    <Col class="p-4 gap-2.5 rounded-xl bg-surface border border-border">
      <Code
        code={SNIPPET}
        language="typescript"
        filename="src/pulse-pass.ts"
        lineNumbers
        copyable
        highlightLines={[3, 4, 5]}
        onCopy={() => setCopyCount(n => n + 1)}
      />
      <Row class="justify-end">
        <Text
          text={copyCount() > 0 ? `Copied ${copyCount()} time(s)` : "Click Copy in the code header"}
          class="text-xs text-muted-text"
        />
      </Row>
    </Col>
  )
}
