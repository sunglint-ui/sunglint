// Lets a screen reader find and use the elements of a window. Run it in a compositor of its own:
//
// packages/native/scripts/linux-dev.sh nested packages/native/test/fixtures/private-session.sh \
//   bun packages/native/test/fixtures/linux-accessibility.ts
import { Col, For, Rect, rawColor, signal, untracked, type AccessibilityProps, type Child } from "@sunglint/ui"
import { createComponent, type ViewHost } from "@sunglint/ui/host"
import { runNativeApp, type NativeApp } from "../../src/app"
import { Application, Window } from "../../src/platform/declarations"
import { expectEvents, startInput, tap, until } from "./linux-driver"

interface Described {
  role: string; name: string; states: string[]; attributes: Record<string, string>; bounds: number[] | null
  children: Described[]; actions?: string[]; text?: string; caret?: number; value?: number[]
}

const news: unknown[][] = []
const answers: ((answer: { answer: unknown; error?: string }) => void)[] = []
let reader: Bun.Subprocess<"pipe", "pipe", "inherit"> | undefined
let input: ReturnType<typeof startInput> | undefined

function startReader(): void {
  reader = Bun.spawn(["python3", "-W", "ignore", new URL("./screen_reader.py", import.meta.url).pathname, "sunglint-linux-accessibility"],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" })
  void (async () => {
    const decoder = new TextDecoder()
    let rest = ""
    for await (const chunk of reader.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n")
      rest = lines.pop()!
      for (const line of lines) {
        const message = JSON.parse(line)
        if (message.event) news.push(message.event)
        else answers.shift()!(message)
      }
    }
  })()
}

async function ask<T>(...command: unknown[]): Promise<T> {
  const answer = new Promise<{ answer: unknown; error?: string }>(resolve => answers.push(resolve))
  reader!.stdin.write(`${JSON.stringify(command)}\n`)
  reader!.stdin.flush()
  const { answer: value, error } = await answer
  if (error) throw new Error(`${JSON.stringify(command)}: ${error}`)
  return value as T
}

function find(object: Described, name: string): Described {
  const search = (object: Described): Described | undefined =>
    object.name === name ? object : object.children.map(search).find(Boolean)
  const found = search(object)
  if (!found) throw new Error(`The reader does not see "${name}": ${JSON.stringify(object)}`)
  return found
}

const heard = (type: string, name: string | undefined, ...rest: unknown[]) => news.some(([kind, source, ...data]) =>
  kind === type && (name === undefined || source === name) && rest.every((value, index) => value === undefined || data[index] === value))

/** Without a name when the object may be gone by the time the reader asks for it. */
async function expectNews(type: string, name: string | undefined, ...rest: unknown[]): Promise<void> {
  await until(`${type} from ${name} ${JSON.stringify(rest)}`, () => heard(type, name, ...rest))
}

const count = signal(0), open = signal(false), volume = signal(5), items = signal(["one", "two", "three"])
const name = signal("Ann"), secret = signal("")

function Element(props: { describe: () => AccessibilityProps; focus?: boolean }): Child {
  return createComponent(Rect, {
    width: 200, height: 20, style: { fill: rawColor("#406080") }, accessibility: props.describe,
    ...(props.focus ? { tabIndex: 0, onClick() {} } : {}),
  })
}

function Field(props: { label: string; value: ReturnType<typeof signal<string>>; shown: () => string }): Child {
  return createComponent(Rect, {
    width: 200, height: 20, style: { fill: rawColor("#608040") },
    accessibility: () => ({
      role: "textbox" as const, label: props.label, value: props.shown(),
      onSetValue: (value: string | number) => props.value.set(String(value)),
    }),
    connect(host: ViewHost) {
      const connection = host.textInput!.connect({
        label: props.label, mode: "editor", isComposing: () => false, characterBounds() {}, reposition() {},
        compositionStart() {}, compositionEnd() {}, textUpdate: () => props.value.set(connection.text),
      })!
      const value = untracked(() => props.value.get())
      connection.updateText(0, 0, value)
      connection.updateSelection(value.length, value.length)
      return connection
    },
  })
}

const key = { tab: 15, a: 30, b: 48 }

async function script(app: NativeApp): Promise<void> {
  input = startInput()
  await Bun.sleep(300)
  // The window is there first, so the reader has to find what it did not hear of.
  startReader()
  let tree: Described | undefined
  const deadline = performance.now() + 8000
  do {
    await Bun.sleep(100)
    tree = news.length ? await ask<Described | undefined>("tree") : undefined
  } while (!tree?.children[0]?.children.length && performance.now() < deadline)
  if (!tree) throw new Error("The reader does not see the application.")
  const window = tree.children[0]!
  expectEvents("the reader sees the window", [tree.role, window.role, window.name, String(window.states.includes("active"))],
    ["application", "frame", "accessible", "true"])

  const heading = find(tree, "Title"), folder = find(tree, "Folder"), slider = find(tree, "Volume"), mixed = find(tree, "Mixed")
  expectEvents("roles, levels and states arrive", [
    heading.role, heading.attributes.level!, folder.role, String(folder.states.includes("collapsed")), folder.actions!.join(),
    slider.role, slider.value!.join(), slider.actions!.join(), mixed.role, String(mixed.states.includes("indeterminate")),
    find(tree, "Pages").role, find(tree, "Second page").attributes.current!,
  ], ["heading", "2", "tree-item", "true", "expand", "slider", "0,5,10", "increment,decrement", "check-box", "true", "landmark", "page"])
  expectEvents("a list holds its items", find(tree, "Items").children.map(child => child.name), ["one", "two", "three"])

  const { bounds } = find(tree, "Add")
  expectEvents("the point in an element leads to it", [await ask<string>("at", bounds![0]! + 5, bounds![1]! + 5)], ["Add"])

  if (!await ask("do", "Add", 0)) throw new Error("The button cannot be pressed.")
  await until("the press", () => count.get() === 1)
  await expectNews("object:property-change:accessible-name", "Count 1")
  await expectNews("object:announcement", "accessible", 1, undefined, "Count 1")
  await ask("do", "Folder", 0)
  await expectNews("object:state-changed:expanded", "Folder", 1)
  await ask("value", "Volume", 9)
  await expectNews("object:property-change:accessible-value", "Volume")
  tree = await ask<Described>("tree")
  expectEvents("the reader hears what became of it", [
    find(tree, "Folder").actions!.join(), String(find(tree, "Folder").states.includes("expanded")), find(tree, "Volume").value!.join(),
  ], ["collapse", "true", "0,6,10"])

  items.set(["zero", "two", "one", "four"])
  await expectNews("object:children-changed:add", "Items", undefined, undefined, "four")
  expectEvents("the reader follows a list", find(await ask<Described>("tree"), "Items").children.map(child => child.name),
    ["zero", "two", "one", "four"])

  // The list has just changed, and other changes would now wait for a second.
  const asked = performance.now()
  if (!await ask("focus", "Name")) throw new Error("The field cannot have the focus.")
  await expectNews("object:state-changed:focused", "Name", 1)
  const waited = Math.round(performance.now() - asked)
  if (waited > 500) throw new Error(`The reader heard of the focus after ${waited} ms.`)
  console.log(JSON.stringify({ passed: "the focus is prompt", waited }))
  await input.drive(...tap(key.b))
  await expectNews("object:text-changed:insert", "Name", 3, 1, "b")
  await expectNews("object:text-caret-moved", "Name", 4)
  expectEvents("the reader knows the word at the caret", [JSON.stringify(await ask("word", "Name", 4))], ['["Annb",0,4]'])
  await ask("write", "Name", "Bob Dylan")
  await until("the new text", () => name.get() === "Bob Dylan")

  await ask("focus", "Secret")
  await expectNews("object:state-changed:focused", "Secret", 1)
  await input.drive(...tap(key.a), ...tap(key.b))
  await expectNews("object:text-changed:insert", "Secret")
  await Bun.sleep(1100)
  const { text, caret } = find(await ask<Described>("tree"), "Secret")
  expectEvents("a password stays one", [secret.get(), text!, String(caret), String(JSON.stringify(news).includes('"ab"'))],
    ["ab", "••", "0", "false"])

  const second = await app.openWindow("second")
  await expectNews("window:create", "second")
  await expectNews("object:children-changed:add", "second", 0, undefined, "Inside")
  await expectNews("object:state-changed:focused", "Secret", 0)
  await second.close()
  await expectNews("window:destroy", undefined, undefined, undefined, "second")
  await until("the focus to return", () => news.filter(([type, source, on]) =>
    type === "object:state-changed:focused" && source === "Secret" && on === 1).length === 2)
  expectEvents("the reader forgets a closed window", (await ask<Described>("tree")).children.map(child => child.name), ["accessible"])
  console.log(JSON.stringify({ event: "done" }))
}

// With --early, something turned accessibility on before the application started.
if (Bun.isMainThread && process.argv.includes("--early")) {
  await Bun.spawn(["dbus-send", "--session", "--print-reply", "--dest=org.a11y.Bus", "/org/a11y/bus",
    "org.freedesktop.DBus.Properties.Set", "string:org.a11y.Status", "string:IsEnabled", "variant:boolean:true"], { stdout: "ignore" }).exited
}
await runNativeApp(import.meta.url, { name: "sunglint-linux-accessibility" }, app => {
  script(app).catch(error => console.log(JSON.stringify({ event: "failed", message: String(error?.stack ?? error), news: news.slice(-15) })))
    .finally(() => {
      input?.stop()
      reader?.kill()
      return app.quit({ force: true })
    })
  return () => createComponent(Application, {
    mainWindow: "main",
    get children() {
      return [
        createComponent(Window, {
          id: "main", title: "accessible", size: { width: 640, height: 480 },
          get children() {
            return createComponent(Col, {
              gap: 4,
              get children() {
                return [
                  createComponent(Element, { describe: () => ({ role: "heading", label: "Title", level: 2 }) }),
                  createComponent(Element, { describe: () => ({ role: "button", label: "Add", onPress: () => count.set(untracked(() => count.get()) + 1) }) }),
                  createComponent(Element, { describe: () => ({ role: "text", label: `Count ${count.get()}`, liveRegion: "polite" }) }),
                  createComponent(Element, { describe: () => ({ role: "treeitem", label: "Folder", expanded: open.get(), onExpand: (expanded: boolean) => open.set(expanded) }) }),
                  createComponent(Element, { describe: () => ({ role: "slider", label: "Volume", value: volume.get(), min: 0, max: 10, onAdjust: (by: number) => volume.set(untracked(() => volume.get()) + by) }) }),
                  createComponent(Element, { describe: () => ({ role: "checkbox", label: "Mixed", checked: "mixed" }) }),
                  createComponent(Element, { describe: () => ({ role: "navigation", label: "Pages" }) }),
                  createComponent(Element, { describe: () => ({ role: "link", label: "Second page", current: "page" }) }),
                  createComponent(Col, {
                    accessibility: () => ({ role: "listbox" as const, label: "Items" }),
                    get children() {
                      return createComponent(For<string>, {
                        get each() { return items.get() },
                        children: item => createComponent(Element, { describe: () => ({ role: "option", label: item, selected: false }) }),
                      })
                    },
                  }),
                  createComponent(Field, { label: "Name", value: name, shown: () => name.get() }),
                  createComponent(Field, { label: "Secret", value: secret, shown: () => "•".repeat(secret.get().length) }),
                ]
              },
            })
          },
        }),
        createComponent(Window, {
          id: "second", title: "second", size: { width: 200, height: 100 },
          get children() { return createComponent(Element, { describe: () => ({ role: "text", label: "Inside" }) }) },
        }),
      ]
    },
  })
})
