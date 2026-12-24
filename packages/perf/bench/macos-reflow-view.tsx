/** @jsxImportSource @sunglint/ui */
import { Col, Index, ScrollView, Text, rawColor, type Child } from "@sunglint/ui"

export const REFLOW_FONT = "13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif"

export interface ReflowViewProps {
  readonly paragraphs: readonly string[]
  readonly columnWidth: () => number
}

/**
 * Setup-once Sunglint view:
 * - Full white ScrollView pinned at top-left (offset 0)
 * - Column with reactive width derived from frame number, 12pt padding, 8pt gap
 * - 40 fixed plain-text paragraphs mounted via <Index>, 13pt black system font, 16pt lineHeight
 */
export function ReflowDocumentView(props: ReflowViewProps): Child {
  return (
    <ScrollView
      grow={1}
      width="100%"
      align="start"
      offset={0}
      style={{ fill: rawColor("#ffffff") }}
    >
      <Col width={props.columnWidth()} padding={12} gap={8} align="stretch">
        <Index each={props.paragraphs}>
          {text => (
            <Text
              text={text()}
              font={REFLOW_FONT}
              lineHeight={16}
              color={rawColor("#000000")}
            />
          )}
        </Index>
      </Col>
    </ScrollView>
  )
}
