import { expect, test } from "bun:test"
import { createRoot } from "@sunglint/ui"
import { random } from "../../../packages/ui/test/harness"
import { createSampleRepository } from "../src/sample"
import { changeTab, fileTab, noTabs, reduceTabs, type Tab, type TabsEvent } from "../src/tabs"
import { createWorkspace } from "../src/workspace"

const pickFrom = (next: () => number) => <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]

test("one tab is active while any is open, and only the passing one makes room for another", () => {
  const all: Tab[] = ["a", "b", "c"].flatMap(path => [
    fileTab(path), changeTab({ path, kind: "modified" }), changeTab({ path, kind: "modified" }, { hash: "1", parent: undefined }),
  ])
  for (let seed = 1; seed <= 500; seed++) {
    const next = random(seed)
    const pick = pickFrom(next)
    let tabs = noTabs
    for (let step = 0; step < 40; step++) {
      const tab = pick(all)
      const event = pick<TabsEvent>([
        { type: "open", tab }, { type: "open", tab }, { type: "keep", id: tab.id }, { type: "activate", id: tab.id },
        { type: "close", id: tab.id }, { type: "format", id: tab.id, formatted: next() < 0.5 },
      ])
      const after = reduceTabs(tabs, event)
      const ids = after.list.map(item => item.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(after.active === undefined ? ids.length === 0 : ids.includes(after.active)).toBe(true)
      if (after.passing !== undefined) expect(ids).toContain(after.passing)
      for (const id of after.formatted) expect(ids).toContain(id)
      if (event.type === "open") expect(after.active).toBe(tab.id)
      if (event.type === "open" && tabs.active === tab.id) expect(after.passing).not.toBe(tab.id)
      // Tabs leave in two ways: the user closes one, or a new one takes the place of the passing one.
      for (const { id } of tabs.list) {
        if (!ids.includes(id)) expect(event.type === "close" ? id === event.id : event.type === "open" && id === tabs.passing).toBe(true)
      }
      const stayed = tabs.list.filter(item => ids.includes(item.id)).map(item => item.id)
      expect(ids.filter(id => stayed.includes(id))).toEqual(stayed)
      tabs = after
    }
  }
})

test("a file with edits keeps its tab until it is saved or the user drops the edit", async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed)
    const pick = pickFrom(next)
    await createRoot(async dispose => {
      const workspace = createWorkspace(createSampleRepository())
      await workspace.refresh()
      const paths = workspace.files().slice(0, 4)
      const typed = new Map<string, string>()
      for (let step = 0; step < 30; step++) {
        const path = pick(paths)
        const action = pick(["open", "open", "edit", "close", "discard", "save", "refresh", "change"] as const)
        if (action === "open") await workspace.open(path)
        else if (action === "change") workspace.openChange({ path, kind: "modified" })
        else if (action === "edit" && workspace.documents().get(path)?.phase === "open") {
          typed.set(path, `${seed} ${step}`)
          workspace.edit(path, typed.get(path)!)
        } else if (action === "close" || action === "discard") {
          const closed = workspace.close(fileTab(path).id, action === "discard")
          expect(closed).toBe(action === "discard" || !typed.has(path))
          if (closed) typed.delete(path)
        } else if (action === "save" && await workspace.save(path)) typed.delete(path)
        else if (action === "refresh") await workspace.refresh()

        const tabs = workspace.tabs()
        expect([...workspace.documents().keys()].sort()).toEqual(tabs.list.filter(tab => tab.kind === "file").map(tab => tab.path).sort())
        for (const [name, text] of typed) {
          const document = workspace.documents().get(name)
          expect(document?.phase === "open" && document.text).toBe(text)
          expect(tabs.passing).not.toBe(fileTab(name).id)
        }
      }
      dispose()
    })
  }
})
