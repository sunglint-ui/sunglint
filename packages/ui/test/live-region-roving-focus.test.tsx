/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { render } from "../../testing/src"
import {
  Col, For, LocaleContext, Rect, Row, Show, Text,
  createFocusHandle, createLocale, createRovingFocus, createSignal, useAnnouncer,
} from "@sunglint/ui"

test("useAnnouncer records polite and assertive announcements and trims blank strings", () => {
  let announce!: ReturnType<typeof useAnnouncer>
  const screen = render(() => {
    announce = useAnnouncer()
    return (
      <Rect
        width={120}
        height={32}
        accessibility={{ role: "button", label: "Notify", onPress: () => announce("Saved draft") }}
        onClick={() => announce("Saved draft")}
      />
    )
  })
  try {
    expect(screen.announcements).toEqual([])
    screen.click(screen.getByRole("button", { name: "Notify" }))
    announce("  Network disconnected  ", "assertive")
    announce("   ")
    expect(screen.announcements).toEqual([
      { message: "Saved draft", politeness: "polite" },
      { message: "Network disconnected", politeness: "assertive" },
    ])
    screen.clearAnnouncements()
    expect(screen.announcements).toEqual([])
  } finally {
    screen.unmount()
  }
})

test("declarative accessibility.liveRegion announces updates and newly mounted alerts without spamming initial mount", () => {
  const [status, setStatus] = createSignal("Ready")
  const [alertVisible, setAlertVisible] = createSignal(false)
  const [progress, setProgress] = createSignal(10)

  const screen = render(() => (
    <Col width={300} gap={8}>
      <Text
        text={status()}
        accessibility={() => ({ role: "text", label: status(), liveRegion: "polite" })}
      />
      <Rect
        width={200}
        height={24}
        accessibility={() => ({ role: "text", label: "Upload", value: `${progress()}%`, liveRegion: "polite" })}
      />
      <Show when={alertVisible()}>
        <Text
          text="Disk almost full"
          accessibility={{ role: "text", label: "Disk almost full", liveRegion: "assertive" }}
        />
      </Show>
    </Col>
  ))

  try {
    // Initial mount does not spam existing live region text
    expect(screen.announcements).toEqual([])

    // Changing label announces politely
    setStatus("3 files indexed")
    screen.flush()
    expect(screen.announcements).toEqual([
      { message: "3 files indexed", politeness: "polite" },
    ])

    // Unchanged refresh does not duplicate
    screen.flush()
    expect(screen.announcements.length).toBe(1)

    // Changing value announces label + value
    setProgress(50)
    screen.flush()
    expect(screen.announcements.at(-1)).toEqual({
      message: "Upload: 50%",
      politeness: "polite",
    })

    // Mounting a new live region after initial render announces assertively
    setAlertVisible(true)
    screen.flush()
    expect(screen.announcements.at(-1)).toEqual({
      message: "Disk almost full",
      politeness: "assertive",
    })

    // Unmounting and remounting announces again
    setAlertVisible(false)
    screen.flush()
    setAlertVisible(true)
    screen.flush()
    expect(screen.announcements.filter(a => a.message === "Disk almost full")).toHaveLength(2)
  } finally {
    screen.unmount()
  }
})

test("tabIndex={-1} excludes a view from Tab traversal while focusRef allows programmatic focus", () => {
  const middleFocus = createFocusHandle()
  const screen = render(() => (
    <Col width={240} gap={6}>
      <Rect width={120} height={28} tabIndex={0} accessibility={{ role: "button", label: "First" }} />
      <Rect width={120} height={28} tabIndex={-1} focusRef={middleFocus} accessibility={{ role: "button", label: "Programmatic" }} />
      <Rect width={120} height={28} tabIndex={0} accessibility={{ role: "button", label: "Last" }} />
    </Col>
  ))
  try {
    // Tab moves First -> Last, skipping Programmatic (tabIndex=-1)
    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "First" }).focused).toBe(true)

    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "Programmatic" }).focused).toBe(false)
    expect(screen.getByRole("button", { name: "Last" }).focused).toBe(true)

    // Programmatic focus works on tabIndex=-1
    expect(middleFocus.focus()).toBe(true)
    screen.flush()
    expect(middleFocus.focused).toBe(true)
    expect(screen.getByRole("button", { name: "Programmatic" }).focused).toBe(true)

    // Tab from a tabIndex=-1 element steps to the next tabbable element in logical order
    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "Last" }).focused).toBe(true)

    // Shift+Tab from middle steps back to First
    expect(middleFocus.focus()).toBe(true)
    screen.flush()
    screen.pressKey("Tab", { shiftKey: true })
    expect(screen.getByRole("button", { name: "First" }).focused).toBe(true)
  } finally {
    screen.unmount()
  }
})

test("createRovingFocus exposes a single Tab stop and handles horizontal Arrow/Home/End navigation and disabled items", () => {
  const changes: string[] = []
  const items = [
    { id: "cut", label: "Cut", disabled: false },
    { id: "copy", label: "Copy", disabled: true },
    { id: "paste", label: "Paste", disabled: false },
    { id: "undo", label: "Undo", disabled: false },
  ]
  const roving = createRovingFocus({
    orientation: "horizontal",
    loop: true,
    onActiveChange: id => changes.push(id),
  })

  const screen = render(() => (
    <Col width={420} gap={8}>
      <Rect width={100} height={28} tabIndex={0} accessibility={{ role: "button", label: "Before" }} />
      <Row gap={6}>
        {items.map(entry => {
          const item = roving.item({ id: entry.id, disabled: entry.disabled })
          return (
            <Rect
              width={70}
              height={28}
              {...item.props}
              accessibility={() => ({
                role: "button",
                label: entry.label,
                disabled: entry.disabled,
              })}
            />
          )
        })}
      </Row>
      <Rect width={100} height={28} tabIndex={0} accessibility={{ role: "button", label: "After" }} />
    </Col>
  ))

  try {
    expect(roving.activeId()).toBe("cut")

    // Tab enters Before -> Cut (active roving item) -> After (single Tab stop for the entire toolbar!)
    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "Before" }).focused).toBe(true)

    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "Cut" }).focused).toBe(true)

    // ArrowRight skips disabled Copy and moves focus to Paste
    screen.pressKey("ArrowRight")
    expect(roving.activeId()).toBe("paste")
    expect(screen.getByRole("button", { name: "Paste" }).focused).toBe(true)

    // Tab exits the toolbar directly to After (not Undo!)
    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "After" }).focused).toBe(true)

    // Shift+Tab re-enters at the remembered active item (Paste)
    screen.pressKey("Tab", { shiftKey: true })
    expect(screen.getByRole("button", { name: "Paste" }).focused).toBe(true)

    // End jumps to Undo, ArrowRight loops back to Cut
    screen.pressKey("End")
    expect(screen.getByRole("button", { name: "Undo" }).focused).toBe(true)

    screen.pressKey("ArrowRight")
    expect(screen.getByRole("button", { name: "Cut" }).focused).toBe(true)

    // ArrowLeft loops backward to Undo, Home jumps to Cut
    screen.pressKey("ArrowLeft")
    expect(screen.getByRole("button", { name: "Undo" }).focused).toBe(true)

    screen.pressKey("Home")
    expect(screen.getByRole("button", { name: "Cut" }).focused).toBe(true)

    expect(changes).toEqual(["paste", "undo", "cut", "undo", "cut"])
  } finally {
    screen.unmount()
  }
})

test("createRovingFocus respects RTL locale direction and loop=false clamping", () => {
  const [locale, setLocale] = createSignal(createLocale("ar-SA"))
  let roving!: ReturnType<typeof createRovingFocus>
  const screen = render(() => (
    <LocaleContext.Provider {...{ get value() { return locale() } }}>
      {(() => {
        roving = createRovingFocus({ orientation: "horizontal", loop: false })
        return (
          <Row width={300} gap={4}>
            {["First", "Second", "Third"].map(label => {
              const item = roving.item({ id: label.toLowerCase() })
              return (
                <Rect
                  width={80}
                  height={28}
                  {...item.props}
                  accessibility={{ role: "tab", label }}
                />
              )
            })}
          </Row>
        )
      })()}
    </LocaleContext.Provider>
  ))

  try {
    screen.pressKey("Tab")
    expect(screen.getByRole("tab", { name: "First" }).focused).toBe(true)

    // In RTL, ArrowLeft advances forward (First -> Second -> Third)
    screen.pressKey("ArrowLeft")
    expect(screen.getByRole("tab", { name: "Second" }).focused).toBe(true)

    screen.pressKey("ArrowLeft")
    expect(screen.getByRole("tab", { name: "Third" }).focused).toBe(true)

    // loop=false clamps at Third
    screen.pressKey("ArrowLeft")
    expect(screen.getByRole("tab", { name: "Third" }).focused).toBe(true)

    // ArrowRight moves backward in RTL (Third -> Second)
    screen.pressKey("ArrowRight")
    expect(screen.getByRole("tab", { name: "Second" }).focused).toBe(true)

    const controller = roving
    setLocale(createLocale("en-US"))
    screen.pressKey("ArrowRight")
    expect(roving).toBe(controller)
    expect(screen.getByRole("tab", { name: "Third" }).focused).toBe(true)
  } finally {
    screen.unmount()
  }
})

test("createRovingFocus supports vertical orientation and 2D grid navigation across disabled cells", () => {
  let verticalKeysPassed = 0
  const vertical = createRovingFocus({ orientation: "vertical", loop: false })
  const grid = createRovingFocus({ orientation: "grid", columns: 3, loop: true })

  // 3x3 grid where center cell (4) is disabled
  const cells = Array.from({ length: 9 }, (_, i) => ({
    id: `c${i}`,
    label: `Cell ${i}`,
    disabled: i === 4,
  }))

  const screen = render(() => (
    <Col width={400} gap={12}>
      <Col gap={4}>
        {["Menu A", "Menu B"].map(label => {
          const item = vertical.item({
            id: label,
            onKeyDown: e => {
              if (e.key === "ArrowRight") verticalKeysPassed++
            },
          })
          return <Rect width={100} height={24} {...item.props} accessibility={{ role: "menuitem", label }} />
        })}
      </Col>
      <Row width={210} wrap gap={4}>
        {cells.map(cell => {
          const item = grid.item({ id: cell.id, disabled: cell.disabled })
          return (
            <Rect
              width={64}
              height={24}
              {...item.props}
              accessibility={{ role: "button", label: cell.label, disabled: cell.disabled }}
            />
          )
        })}
      </Row>
    </Col>
  ))

  try {
    // Focus vertical menu
    screen.pressKey("Tab")
    expect(screen.getByRole("menuitem", { name: "Menu A" }).focused).toBe(true)

    // Horizontal arrows pass through to item's onKeyDown in vertical mode
    screen.pressKey("ArrowRight")
    expect(verticalKeysPassed).toBe(1)

    screen.pressKey("ArrowDown")
    expect(screen.getByRole("menuitem", { name: "Menu B" }).focused).toBe(true)

    // Tab moves to the 2D grid (Cell 0)
    screen.pressKey("Tab")
    expect(screen.getByRole("button", { name: "Cell 0" }).focused).toBe(true)

    // Move to Cell 1 (col 1, row 0), then ArrowDown skips disabled Cell 4 and lands on Cell 7 (col 1, row 2)!
    screen.pressKey("ArrowRight")
    expect(screen.getByRole("button", { name: "Cell 1" }).focused).toBe(true)

    screen.pressKey("ArrowDown")
    expect(screen.getByRole("button", { name: "Cell 7" }).focused).toBe(true)

    // ArrowDown from bottom row wraps to top of the same column (Cell 1)
    screen.pressKey("ArrowDown")
    expect(screen.getByRole("button", { name: "Cell 1" }).focused).toBe(true)

    // ArrowUp wraps to bottom of same column (Cell 7)
    screen.pressKey("ArrowUp")
    expect(screen.getByRole("button", { name: "Cell 7" }).focused).toBe(true)

    // End jumps to Cell 8, Home jumps to Cell 0
    screen.pressKey("End")
    expect(screen.getByRole("button", { name: "Cell 8" }).focused).toBe(true)
    screen.pressKey("Home")
    expect(screen.getByRole("button", { name: "Cell 0" }).focused).toBe(true)
  } finally {
    screen.unmount()
  }
})

test("createRovingFocus heals activeId when active item unmounts or becomes disabled", () => {
  const [tabs, setTabs] = createSignal(["alpha", "beta", "gamma"])
  const [betaDisabled, setBetaDisabled] = createSignal(false)
  const roving = createRovingFocus({ orientation: "horizontal", initialActiveId: "alpha" })

  const screen = render(() => (
    <Row width={320} gap={4}>
      <For each={tabs()}>
        {id => {
          const item = roving.item({
            id,
            disabled: () => id === "beta" && betaDisabled(),
          })
          return (
            <Rect
              width={80}
              height={28}
              {...item.props}
              accessibility={() => ({ role: "tab", label: id, disabled: id === "beta" && betaDisabled() })}
            />
          )
        }}
      </For>
    </Row>
  ))

  try {
    expect(roving.activeId()).toBe("alpha")

    // Unmount active item "alpha" -> heals to "beta"
    setTabs(["beta", "gamma"])
    screen.flush()
    expect(roving.activeId()).toBe("beta")

    // Dynamically disable active item "beta" -> heals to "gamma" and Tab still enters the group!
    setBetaDisabled(true)
    screen.flush()
    expect(roving.activeId()).toBe("gamma")

    screen.pressKey("Tab")
    expect(screen.getByRole("tab", { name: "gamma" }).focused).toBe(true)
  } finally {
    screen.unmount()
  }
})

test("the methods of a focus handle work without the handle", () => {
  const handle = createFocusHandle()
  const { focus, blur } = handle
  const copy = { ...handle }
  expect(focus()).toBe(false)
  const screen = render(() => <Rect width={20} height={20} focusRef={handle} accessibility={{ role: "button", label: "Target", onPress() {} }} />)
  expect(focus()).toBe(true)
  expect(handle.focused).toBe(true)
  blur()
  expect(handle.focused).toBe(false)
  expect(copy.focus()).toBe(true)
  expect(handle.focused).toBe(true)
  screen.unmount()
  expect(focus()).toBe(false)
})
