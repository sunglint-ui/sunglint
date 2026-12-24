import { describe, expect, test } from "bun:test"
import { StateStorage } from "@sunglint/ui/host"
import { createMarkdownDocumentStore, deriveMarkdownTitle, normalizeMarkdownFilename } from "../src/store"

function createMemoryStateStorage(): StateStorage {
  const data = new Map<string, string>()
  return new StateStorage({
    read: key => data.get(key) ?? null,
    write: (key, value) => { data.set(key, value) },
  })
}

describe("Markdown document store", () => {
  test("derives titles and normalizes filenames cleanly", () => {
    expect(deriveMarkdownTitle("# Hello World\n\nBody", "notes.md")).toBe("Hello World")
    expect(deriveMarkdownTitle("Plain text without headings", "meeting-notes.md")).toBe("meeting-notes")
    expect(normalizeMarkdownFilename("  design-doc  ")).toBe("design-doc.md")
    expect(normalizeMarkdownFilename("notes.markdown")).toBe("notes.markdown")
    expect(normalizeMarkdownFilename("bad/name:file")).toBe("badnamefile.md")
    expect(normalizeMarkdownFilename("   ")).toBe("")
  })

  test("creates, edits, saves, reverts, deletes, and persists records via StateStorage", () => {
    const storage = createMemoryStateStorage()
    let clock = 1_700_000_000_000
    const store1 = createMarkdownDocumentStore({ storage, now: () => (clock += 1000) })

    // Initial samples seeded
    expect(store1.store.getState().records.length).toBeGreaterThanOrEqual(3)

    // Create a new document
    const created = store1.createDocument({ filename: "roadmap.md", source: "# Roadmap\n\nInitial draft." })
    expect(store1.getActiveRecord()?.id).toBe(created.id)
    expect(store1.getActiveRecord()?.title).toBe("Roadmap")
    expect(store1.getActiveRecord()?.dirty).toBe(false)

    // Edit and verify dirty state
    store1.updateActiveSource("# Roadmap v2\n\nUpdated milestones.")
    expect(store1.getActiveRecord()?.dirty).toBe(true)
    expect(store1.getActiveRecord()?.title).toBe("Roadmap v2")

    // Save commits baseline and updates persisted filename/path when saved to disk
    store1.saveActiveDocument({ filename: "q4-roadmap.md", path: "/tmp/q4-roadmap.md" })
    expect(store1.getActiveRecord()?.dirty).toBe(false)
    expect(store1.getActiveRecord()?.filename).toBe("q4-roadmap.md")
    expect(store1.getActiveRecord()?.path).toBe("/tmp/q4-roadmap.md")
    expect(store1.getActiveRecord()?.baselineSource).toBe("# Roadmap v2\n\nUpdated milestones.")

    // Rename updates filename and persists
    store1.renameDocument(created.id, "roadmap-final")
    expect(store1.getActiveRecord()?.filename).toBe("roadmap-final.md")

    // Duplicate filename collision is prevented cleanly
    expect(store1.hasFilenameCollision(created.id, "sunglint-markdown.md")).toBe(true)
    expect(store1.renameDocument(created.id, "sunglint-markdown.md")).toBeUndefined()
    expect(store1.getActiveRecord()?.filename).toBe("roadmap-final.md")

    // Edit again, then revert
    store1.updateActiveSource("# Temp scratch")
    expect(store1.getActiveRecord()?.dirty).toBe(true)
    store1.revertActiveDocument()
    expect(store1.getActiveRecord()?.source).toBe("# Roadmap v2\n\nUpdated milestones.")
    expect(store1.getActiveRecord()?.dirty).toBe(false)

    // Upsert a dropped file
    const dropped = store1.upsertFileRecord({
      filename: "changelog.md",
      source: "# Changelog\n\n- Added streaming parser",
      origin: "dropped",
    })
    expect(store1.getActiveRecord()?.id).toBe(dropped.id)
    store1.setSidebarWidth(280)
    store1.setMode("split")

    // Built-in samples can also be deleted from history and stay deleted across reloads
    store1.deleteRecord("sample:overview")
    expect(store1.store.getState().records.some(r => r.id === "sample:overview")).toBe(false)
    store1.dispose()

    // Re-hydrate in a fresh store instance backed by the same StateStorage
    const store2 = createMarkdownDocumentStore({ storage, now: () => (clock += 1000) })
    const state2 = store2.store.getState()
    expect(state2.activeId).toBe(dropped.id)
    expect(state2.sidebarWidth).toBe(280)
    expect(state2.mode).toBe("split")
    expect(state2.records.some(r => r.id === "sample:overview")).toBe(false)
    expect(state2.records.some(r => r.filename === "roadmap-final.md" && r.source.includes("Updated milestones"))).toBe(true)
    expect(state2.records.some(r => r.filename === "changelog.md" && r.origin === "dropped")).toBe(true)

    // Delete user record cleanly falls back to next record
    store2.deleteRecord(dropped.id)
    expect(store2.store.getState().records.some(r => r.id === dropped.id)).toBe(false)
    store2.dispose()
  })
})
