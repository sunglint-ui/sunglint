import { describe, expect, test } from "bun:test"
import { dedupeTitleEntry, type TocEntry } from "../src/lib/toc"

const entry = (slug: string, text: string, children: TocEntry[] = []): TocEntry => ({ slug, text, children })

describe("table of contents title entry", () => {
  test("gives way to a written Overview heading, keeping its sub-headings", () => {
    const sub = entry("intro", "Intro")
    const items = [entry("_top", "Overview", [sub]), entry("overview", "Overview"), entry("api", "API")]
    expect(dedupeTitleEntry(items).map(item => item.slug)).toEqual(["intro", "overview", "api"])
  })

  test("stays when no section repeats it", () => {
    const items = [entry("_top", "Overview"), entry("api", "API")]
    expect(dedupeTitleEntry(items)).toEqual(items)
  })

  test("stays on a page without sections", () => {
    const items = [entry("_top", "Overview")]
    expect(dedupeTitleEntry(items)).toEqual(items)
  })
})
