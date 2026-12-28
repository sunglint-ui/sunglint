import { afterEach, expect, spyOn, test } from "bun:test"
import { announceWarning, createLiveReport } from "../src/report"

const warn = spyOn(console, "warn").mockImplementation(() => {})
afterEach(() => { warn.mockClear() })

const report = createLiveReport("<Col x />", [{ stage: "check", severity: "warning", message: "<Col> has no prop named x, so it is ignored.", line: 1, column: 5 }])

// Counterexample: a page with misspelt props drew blocks on top of each other, and nothing said why.
test("GC-9: a warning that no listener handles reaches the console", () => {
  const element = new EventTarget()
  let detail: unknown
  element.addEventListener("sunglint-warning", event => { detail = (event as CustomEvent).detail })
  announceWarning(element, report)
  expect(detail).toBe(report)
  expect(warn.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining(report.feedback)])
})

test("GC-9: a listener that handles the warning keeps it out of the console", () => {
  const element = new EventTarget()
  element.addEventListener("sunglint-warning", event => event.preventDefault())
  announceWarning(element, report)
  expect(warn).not.toHaveBeenCalled()
})
