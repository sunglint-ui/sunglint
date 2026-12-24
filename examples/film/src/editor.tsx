import { Col, rawColor } from "@sunglint/ui"
import { EditorApp } from "../../editor/src/app"
import { createSampleRepository } from "../../editor/src/sample"
import type { Act } from "./performance"
import { editorAt, frame } from "./timeline"

/** The example editor, running. */
export function Editor() {
  return (
    <Col width={frame.width} height={frame.height} clip class="rounded-xl" transform={{ translateX: frame.x, translateY: frame.y }}
      style={{ fill: rawColor("#0a1820"), border: { width: 1, color: rawColor("#ffffff1c") } }}>
      <EditorApp repository={createSampleRepository()} initialPath="src/tide.ts" />
    </Col>
  )
}

const at = editorAt
/** Where the view buttons, the tool at the right end of the tabs, and the rows of the lists are. */
const history = [162, 46] as const, tool = [887, 46] as const
export const editorActs: readonly Act[] = [
  // Change a file.
  { at, move: [660, 330], takes: 0.01 },
  { at: at + 0.15, move: [560, 172], takes: 0.5 },
  { at: at + 0.75, press: true },
  { at: at + 0.95, type: "const tidesPerDay = 2" },
  // Read a document.
  { at: at + 2.05, move: [150, 163], takes: 0.45 },
  { at: at + 2.6, press: true },
  { at: at + 2.75, move: tool, takes: 0.55 },
  { at: at + 3.4, press: true },
  // Follow the history to a change.
  { at: at + 4.3, move: history, takes: 0.5 },
  { at: at + 4.9, press: true },
  { at: at + 5.05, move: [220, 229], takes: 0.35 },
  { at: at + 5.5, press: true },
  { at: at + 5.6, move: [200, 292], takes: 0.3 },
  { at: at + 6, press: true },
  { at: at + 6.15, move: tool, takes: 0.45 },
  { at: at + 6.7, press: true },
  { at: at + 6.9, move: [760, 330], takes: 0.6 },
  { at: at + 7.5, hide: true },
]
