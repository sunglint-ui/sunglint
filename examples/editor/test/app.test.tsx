/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { render } from "@sunglint/testing"
import { EditorApp, type EditorController } from "../src/app"
import { fileTree } from "../src/file-tree"
import { findMatches } from "../src/find"
import type { Repository } from "../src/repository"
import { createSampleRepository } from "../src/sample"

async function start(repository: Repository = createSampleRepository(), onController?: (controller: EditorController) => void, width = 1100) {
  let controller!: EditorController
  const view = render(() => <EditorApp repository={repository} onController={next => { controller = next; onController?.(next) }} />, { size: { width, height: 700 } })
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
      view.advanceTime(16)
    }
  }
  await settle()
  /** The open tabs, with a star before the one on screen. */
  const tabs = () => view.snapshot().filter(node => node.role === "tab" && !/^(?:Files|Changes|History)(?:, \d+)?$/.test(node.label ?? ""))
    .map(node => `${node.selected ? "*" : ""}${node.label}`)
  return { view, controller, settle, tabs, labels: () => view.snapshot().map(node => node.label ?? "") }
}

describe("the editor", () => {
  test("the README opens at the start, also when the window gets the focus while the folder is read", async () => {
    const sample = createSampleRepository()
    let reads = 0
    const repository: Repository = {
      ...sample,
      async files() {
        if (++reads > 1) await new Promise(resolve => setTimeout(resolve, 0))
        return sample.files()
      },
    }
    const { view } = await start(repository, controller => queueMicrotask(controller.refresh))
    expect(reads).toBe(2)
    expect(view.getByRole("textbox", { name: "README.md" })).toBeDefined()
    view.unmount()
  })

  test("a saved edit shows up in Changes, and undo survives the visit", async () => {
    const repository = createSampleRepository()
    const { view, controller, settle, tabs } = await start(repository)
    view.click(view.getByRole("textbox", { name: "README.md" }))
    view.pressKey("Home", { metaKey: true })
    view.typeText("Hello ")
    await settle()
    expect(tabs()).toEqual(["*README.md, not saved"])
    controller.save()
    await settle()
    expect(tabs()).toEqual(["*README.md"])
    const saved = await repository.read("README.md")
    expect("text" in saved && saved.text.includes("Hello ")).toBe(true)

    controller.show("changes")
    await settle()
    view.click(view.getByRole("option", { name: "README.md, modified" }))
    await settle()
    expect(tabs()).toEqual(["README.md", "*README.md, changes"])
    expect(view.queryByRole("textbox", { name: "README.md" })).toBeNull()
    // The editor behind the changes no longer gets the keys.
    view.typeText("lost")
    view.pressKey("Backspace")

    view.click(view.getByRole("tab", { name: "README.md" }))
    await settle()
    view.click(view.getByRole("textbox", { name: "README.md" }))
    view.pressKey("z", { metaKey: true })
    controller.save()
    await settle()
    const undone = await repository.read("README.md")
    expect("text" in undone && /Hello|lost/.test(undone.text)).toBe(false)
    view.unmount()
  })

  test("looking through files uses one tab, and pressing a file again keeps it", async () => {
    const { view, controller, settle, tabs } = await start()
    const press = async (name: string) => {
      view.click(view.getByRole("treeitem", { name }))
      await settle()
    }
    await press("package.json")
    expect(tabs()).toEqual(["*package.json"])
    await press("package.json")
    await press("styles.css")
    await press("README.md")
    expect(tabs()).toEqual(["package.json", "*README.md"])
    view.click(view.getByRole("button", { name: "Close package.json" }))
    await settle()
    expect(tabs()).toEqual(["*README.md"])
    expect(controller.closeTab()).toBe(true)
    await settle()
    expect(tabs()).toEqual([])
    expect(controller.closeTab()).toBe(false)
    view.unmount()
  })

  test("the tab on screen stays in view when a button takes room from the strip", async () => {
    const { view, settle } = await start(undefined, undefined, 640)
    for (const name of ["package.json", "styles.css", "README.md"]) {
      for (let press = 0; press < 2; press++) view.click(view.getByRole("treeitem", { name }))
      await settle()
    }
    view.click(view.getByRole("textbox", { name: "README.md" }))
    view.typeText("x")
    await settle()
    const close = view.getByRole("button", { name: "Close README.md" }).bounds
    expect(close.x + close.width).toBeLessThanOrEqual(view.getByRole("button", { name: "Save" }).bounds.x)
    expect(close.width).toBe(20)
    view.unmount()
  })

  test("the sidebar makes room for the tabs and comes back as it was", async () => {
    const { view, controller, settle, tabs } = await start()
    const left = () => view.getByRole("tab", { name: "README.md" }).bounds.x
    const files = () => view.snapshot().filter(node => node.role === "treeitem").map(node => node.label)
    view.click(view.getByRole("treeitem", { name: "src" }))
    await settle()
    const before = { left: left(), files: files(), tabs: tabs() }
    expect(before.files).toContain("tide.ts")

    view.click(view.getByRole("button", { name: "Hide sidebar" }))
    await settle()
    await settle()
    expect(left()).toBe(before.left - 280)
    expect(files()).toEqual([])
    expect(tabs()).toEqual(before.tabs)

    controller.toggleSidebar()
    await settle()
    await settle()
    expect({ left: left(), files: files(), tabs: tabs() }).toEqual(before)
    view.unmount()
  })

  test("a list that is asked for brings the sidebar back, also while it closes", async () => {
    const { view, controller, settle } = await start()
    controller.toggleSidebar()
    view.advanceTime(50)
    controller.show("history")
    await settle()
    await settle()
    expect(view.getByRole("listbox", { name: "Commits" }).bounds.width).toBe(280)
    expect(view.getByRole("button", { name: "Hide sidebar" })).toBeDefined()
    view.unmount()
  })

  test("a sidebar that closes stays in sight until it is gone, also when it was still opening", async () => {
    const { view, controller, settle } = await start()
    const listed = () => view.snapshot().some(node => node.role === "treeitem")
    controller.toggleSidebar()
    await settle()
    await settle()
    expect(listed()).toBe(false)
    controller.toggleSidebar()
    view.advanceTime(100)
    controller.toggleSidebar()
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
    view.advanceTime(16)
    expect(listed()).toBe(true)
    await settle()
    await settle()
    expect(listed()).toBe(false)
    view.unmount()
  })

  test("a hidden sidebar does not keep the keyboard", async () => {
    const { view, controller, settle, tabs } = await start()
    view.click(view.getByRole("treeitem", { name: "package.json" }))
    await settle()
    const before = tabs()
    controller.toggleSidebar()
    await settle()
    await settle()
    view.pressKey("ArrowDown")
    view.pressKey("Enter")
    await settle()
    expect(tabs()).toEqual(before)
    view.unmount()
  })

  test("the tabs and the buttons beside them share one middle line", async () => {
    const { view, settle } = await start()
    await settle()
    const middle = (role: "tab" | "button", name: string) => { const { y, height } = view.getByRole(role, { name }).bounds; return y + height / 2 }
    expect([middle("tab", "README.md"), middle("tab", "Files"), middle("button", "Hide sidebar"), middle("button", "Preview"), middle("button", "Close README.md")])
      .toEqual([22, 22, 22, 22, 22])
    view.unmount()
  })

  test("closing a tab asks about its edits", async () => {
    const { view, controller, settle, tabs } = await start()
    view.click(view.getByRole("textbox", { name: "README.md" }))
    view.typeText("x")
    await settle()
    for (const [button, left] of [["Cancel", 1], ["Discard", 0]] as const) {
      controller.closeTab()
      await settle()
      view.click(view.getByRole("button", { name: button }))
      await settle()
      expect(tabs().length).toBe(left)
    }
    expect(await controller.leave()).toBe(true)
    view.unmount()
  })

  test("a commit unfolds into its files, and the arrow keys move through both", async () => {
    const { view, controller, settle, tabs } = await start()
    controller.show("history")
    await settle()
    const commit = () => view.getByRole("option", { name: /^Explain how to try the project/ })
    view.click(commit())
    await settle()
    expect(commit().expanded).toBe(true)
    expect(tabs()).toEqual(["*README.md"])
    view.pressKey("ArrowDown")
    await settle()
    expect(view.getByRole("option", { name: "README.md, modified" }).selected).toBe(true)
    expect(tabs()).toEqual([expect.stringMatching(/^\*README.md, changes in \w{7}$/)])
    view.pressKey("ArrowDown")
    view.pressKey("ArrowDown")
    view.pressKey("Enter")
    await settle()
    expect(view.getByRole("option", { name: /^Merge branch 'dark-theme'/ }).selected).toBe(true)
    expect(view.getByRole("option", { name: "styles.css, modified" })).toBeDefined()
    view.click(commit())
    await settle()
    expect(commit().expanded).toBe(false)
    view.unmount()
  })

  test("an edit is kept when the file changes on disk, until the user chooses", async () => {
    const repository = createSampleRepository()
    const { view, controller, settle, tabs } = await start(repository)
    view.click(view.getByRole("textbox", { name: "README.md" }))
    view.typeText("mine")
    const before = await repository.read("README.md")
    if ("text" in before) await repository.write("README.md", "theirs\n", before.text)
    controller.save()
    await settle()
    expect(await repository.read("README.md")).toEqual({ text: "theirs\n" })
    expect(tabs()).toEqual(["*README.md, not saved"])
    view.click(view.getByRole("button", { name: "Keep my version" }))
    controller.save()
    await settle()
    const after = await repository.read("README.md")
    expect("text" in after && after.text.includes("mine")).toBe(true)
    view.unmount()
  })

  test("closing asks about edits, and Cancel stays", async () => {
    const { view, controller, settle } = await start()
    expect(await controller.leave()).toBe(true)
    view.click(view.getByRole("textbox", { name: "README.md" }))
    view.typeText("x")
    await settle()
    for (const [button, leaves] of [["Cancel", false], ["Save", true]] as const) {
      const answer = controller.leave()
      await settle()
      const dialog = view.getByRole("dialog")
      const choice = view.snapshot().filter(node => node.role === "button" && node.label === button && node.bounds.y > dialog.bounds.y)
      view.click(choice.at(-1)!)
      expect(await answer).toBe(leaves)
      await settle()
    }
    expect(await controller.leave()).toBe(true)
    view.unmount()
  })

  test("Find selects each match in turn", async () => {
    const { view, controller, settle, labels } = await start()
    controller.find()
    await settle()
    view.typeText("harbor")
    await settle()
    const total = labels().map(label => /^1 of (\d+)$/.exec(label)?.[1]).find(Boolean)
    expect(Number(total)).toBeGreaterThan(2)
    view.pressKey("Enter")
    await settle()
    expect(labels()).toContain(`2 of ${total}`)
    view.pressKey("Escape")
    await settle()
    expect(view.queryByRole("textbox", { name: "Find in file" })).toBeNull()
    view.unmount()
  })
})

test("matches are found literally, and capitals only count when typed", () => {
  expect(findMatches("a.b A.B axb", "a.b")).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }])
  expect(findMatches("a.b A.B", "A.B")).toEqual([{ start: 4, end: 7 }])
  expect(findMatches("aaaa", "aa")).toEqual([{ start: 0, end: 2 }, { start: 2, end: 4 }])
  expect(findMatches("a", "")).toEqual([])
})

test("the file tree puts folders first and marks edits", () => {
  expect(fileTree(["a.md", "src/x.ts", "src/deep/y.ts"], new Set(["src/x.ts"]))).toEqual([
    { id: "src/", label: "src", children: [
      { id: "src/deep/", label: "deep", children: [{ id: "src/deep/y.ts", label: "y.ts", meta: undefined }] },
      { id: "src/x.ts", label: "x.ts", meta: "●" },
    ] },
    { id: "a.md", label: "a.md", meta: undefined },
  ])
})
