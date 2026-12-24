import { expect, test } from "bun:test"
import { random } from "../../../packages/ui/test/harness"
import { isEdited, reduceDocument, serialize, type Document, type DocumentEvent } from "../src/document"

const open = (disk: string): Document => reduceDocument({ phase: "loading" }, { type: "read", content: { text: disk } })

test("an edit is only dropped when the user asks for the version on disk", () => {
  const texts = ["a", "b", "a\nb"]
  for (let seed = 1; seed <= 500; seed++) {
    const next = random(seed)
    const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]
    let document = open("a")
    for (let step = 0; step < 25; step++) {
      const event = pick<() => DocumentEvent>([
        () => ({ type: "edited", text: pick(texts) }),
        () => ({ type: "read", content: pick([{ text: pick(texts) }, { reason: "Not text." }, undefined]) }),
        () => ({ type: "written", disk: document.phase === "open" ? serialize(document) : "a" }),
        () => ({ type: "keep" }),
        () => ({ type: "reload" }),
      ])()
      const after = reduceDocument(document, event)
      if (document.phase === "open" && isEdited(document) && event.type !== "edited" && event.type !== "reload") {
        expect(after.phase === "open" && after.text).toBe(document.text)
      }
      // A conflict always has an edit to protect.
      if (after.phase === "open" && after.conflict !== undefined && event.type === "read") expect(isEdited(after)).toBe(true)
      if (event.type === "written") expect(isEdited(after)).toBe(false)
      document = after
    }
  }
})

test("line endings survive an edit, and a file that was not edited is written back as it was", () => {
  const edit = (disk: string, text: string) => {
    const document = reduceDocument(open(disk), { type: "edited", text })
    return document.phase === "open" ? serialize(document) : undefined
  }
  expect(edit("a\r\nb\r\n", "a\nb\nc\n")).toBe("a\r\nb\r\nc\r\n")
  expect(edit("a\nb", "a\nc")).toBe("a\nc")
  for (const disk of ["a\r\nb\nc", "\uFEFFa\r\n", "a\r\n", "", "\n"]) {
    const document = open(disk)
    expect(document.phase === "open" && serialize(document)).toBe(disk)
    expect(isEdited(document)).toBe(false)
  }
})
