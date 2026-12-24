import { Col, Paragraph, Row, Text, createSignal } from "@sunglint/ui"

export default function ParagraphShowcase() {
  const [clickedLink, setClickedLink] = createSignal("Click any inline link above")

  return (
    <Col maxWidth={460} selectionScope class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Paragraph
        lineHeight={22}
        onLink={href => setClickedLink(`Activated link: ${href}`)}
        class="text-sm text-text"
      >
        {"Drag across this paragraph to select text across runs, including "}
        <Text font="500 13px monospace" color="accent">monospace tokens</Text>
        {", "}<Text href="https://sunglint-ui.github.io/sunglint/docs/rendering/">highlighted docs</Text>
        {", and "}<Text strikethrough color="mutedText">deprecated flags</Text>.
      </Paragraph>

      <Row class="px-3 py-1.5 rounded-lg bg-panel border border-border">
        <Paragraph class="text-xs font-mono text-muted-text">{clickedLink()}</Paragraph>
      </Row>
    </Col>
  )
}
