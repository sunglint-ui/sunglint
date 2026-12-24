/** @jsxImportSource @sunglint/ui */
// Activation equivalence (CA-1): pointer click ≡ Enter ≡ Space ≡ assistive press, exactly once each.
import { describe, expect, test } from "bun:test"
import { Col, Row, Text, createSignal, type Child } from "@sunglint/ui"
import { render } from "../../testing/src"
import {
  Button, Dialog, DialogClose, Drawer, DrawerClose, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuTrigger, TableHead, TableRow,
} from "../src"

type Mode = "click" | "Enter" | " " | "press"
const MODES: readonly Mode[] = ["click", "Enter", " ", "press"]
type App = ReturnType<typeof render>

function activate(app: App, name: string, mode: Mode): void {
  const node = app.getByRole("button", { name })
  if (mode === "click") app.click(node)
  else if (mode === "press") app.press(node)
  else {
    expect(app.focus(node)).toBe(true)
    app.pressKey(mode)
  }
  app.advanceTime(400)
}

/** Deterministic xorshift so failures replay from the printed seed. */
function sequence(seed: number, length: number): Mode[] {
  let x = seed
  return Array.from({ length }, () => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5
    return MODES[(x >>> 0) % MODES.length]
  })
}

const closers = [
  ["DialogClose", (open: () => boolean, set: (v: boolean) => void, close: () => Child) => (
    <Dialog open={open()} onOpenChange={set} showCloseButton={false}>{close()}</Dialog>
  ), DialogClose],
  ["DrawerClose", (open: () => boolean, set: (v: boolean) => void, close: () => Child) => (
    <Drawer open={open()} onOpenChange={set} showCloseButton={false}>{close()}</Drawer>
  ), DrawerClose],
] as const

describe("CA-1 activation equivalence", () => {
  for (const [title, host, Close] of closers) {
    for (const wrapped of ["button", "text"] as const) {
      test(`${title} around ${wrapped} closes exactly once per activation`, () => {
        for (const mode of MODES) {
          const [open, setOpen] = createSignal(true)
          const changes: boolean[] = []
          let presses = 0
          const app = render(() => (
            <Col width={600} height={400}>
              {host(open, v => { changes.push(v); setOpen(v) }, () => (
                <Close ariaLabel="Cancel">
                  {wrapped === "button" ? <Button onPress={() => { presses++ }}>Cancel</Button> : <Text text="Cancel" />}
                </Close>
              ))}
            </Col>
          ))
          try {
            app.advanceTime(400)
            activate(app, "Cancel", mode)
            expect({ mode, open: open(), changes, presses }).toEqual({
              mode, open: false, changes: [false], presses: wrapped === "button" ? 1 : 0,
            })
          } finally {
            app.unmount()
          }
        }
      })
    }
  }

  test("a disabled child button never activates its wrapper", () => {
    for (const mode of MODES) {
      const [open, setOpen] = createSignal(true)
      const app = render(() => (
        <Col width={600} height={400}>
          <Dialog open={open()} onOpenChange={setOpen} showCloseButton={false}>
            <DialogClose><Button disabled>Cancel</Button></DialogClose>
          </Dialog>
        </Col>
      ))
      try {
        app.advanceTime(400)
        const node = app.getByRole("button", { name: "Cancel" })
        if (mode === "click") app.click(node)
        else if (mode === "press") app.press(node)
        else if (app.focus(node)) app.pressKey(mode)
        app.advanceTime(400)
        expect({ mode, open: open() }).toEqual({ mode, open: true })
      } finally {
        app.unmount()
      }
    }
  })

  for (const wrapped of ["button", "text"] as const) {
    test(`DropdownMenuTrigger around ${wrapped}: random activation sequences open, close, and restore focus`, () => {
      for (let seed = 1; seed <= 12; seed++) {
        const picked: string[] = []
        const app = render(() => (
          <Col width={600} height={400}>
            <DropdownMenu>
              <DropdownMenuTrigger ariaLabel="Actions">
                {wrapped === "button" ? <Button>Actions</Button> : <Text text="Actions" />}
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem onSelect={() => picked.push("one")}>One</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </Col>
        ))
        const isOpen = () => app.queryByRole("menuitem", { name: "One" }) !== null
        try {
          for (const mode of sequence(seed, 4)) {
            activate(app, "Actions", mode)
            expect({ seed, mode, open: isOpen() }).toEqual({ seed, mode, open: true })
            app.pressKey("Escape")
            app.advanceTime(400)
            expect(isOpen()).toBe(false)
            // Escape restores focus to the trigger, so a bare key reopens it.
            app.pressKey("Enter")
            app.advanceTime(400)
            expect({ seed, mode, reopened: isOpen() }).toEqual({ seed, mode, reopened: true })
            app.pressKey("Enter")
            app.advanceTime(400)
            expect(isOpen()).toBe(false)
          }
          expect(picked.length).toBe(4)
        } finally {
          app.unmount()
        }
      }
    })
  }

  test("DropdownMenuTrigger keeps ArrowDown/ArrowUp opening and reports expanded", () => {
    for (const key of ["ArrowDown", "ArrowUp"]) {
      const app = render(() => (
        <Col width={600} height={400}>
          <DropdownMenu>
            <DropdownMenuTrigger><Button>Actions</Button></DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem>One</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </Col>
      ))
      try {
        const trigger = app.getByRole("button", { name: "Actions" })
        expect(trigger.expanded).toBe(false)
        app.focus(trigger)
        app.pressKey(key)
        app.advanceTime(400)
        expect(app.queryByRole("menuitem", { name: "One" })).not.toBeNull()
        expect(app.getByRole("button", { name: "Actions" }).expanded).toBe(true)
      } finally {
        app.unmount()
      }
    }
  })

  test("interactive TableRow and TableHead activate exactly once per mode, and a nested button does not reach the row", () => {
    for (const mode of MODES) {
      let row = 0, head = 0, inner = 0
      const app = render(() => (
        <Col width={400} height={200}>
          <TableRow onClick={() => { row++ }} ariaLabel="Row">
            <Button onPress={() => { inner++ }}>Inner</Button>
          </TableRow>
          <TableHead onClick={() => { head++ }}>Name</TableHead>
        </Col>
      ))
      try {
        activate(app, "Name", mode)
        expect({ mode, row, head }).toEqual({ mode, row: 0, head: 1 })
        if (mode === "Enter" || mode === " ") {
          activate(app, "Inner", mode)
          expect({ mode, row, inner }).toEqual({ mode, row: 0, inner: 1 })
        }
        const target = app.getByRole("button", { name: "Row" })
        if (mode === "click") app.click({ x: target.bounds.x + target.bounds.width - 4, y: target.bounds.y + target.bounds.height / 2 })
        else activate(app, "Row", mode)
        expect({ mode, row }).toEqual({ mode, row: 1 })
      } finally {
        app.unmount()
      }
    }
  })

  test("content beside a wrapped button still activates the wrapper, and each click activates once", () => {
    let presses = 0
    const [open, setOpen] = createSignal(true)
    const changes: boolean[] = []
    const app = render(() => (
      <Col width={600} height={400}>
        <Dialog open={open()} onOpenChange={v => { changes.push(v); setOpen(v) }} showCloseButton={false}>
          <DialogClose>
            <Row gap={24}>
              <Text text="Beside" />
              <Button onPress={() => { presses++ }}>Cancel</Button>
            </Row>
          </DialogClose>
        </Dialog>
      </Col>
    ))
    try {
      app.advanceTime(400)
      for (const [index, target] of ["Beside", "Cancel", "Beside"].entries()) {
        setOpen(true)
        app.advanceTime(400)
        app.click(app.getByLabel(target))
        app.advanceTime(400)
        expect({ target, open: open(), closes: changes.length }).toEqual({ target, open: false, closes: index + 1 })
      }
      expect(presses).toBe(1)
    } finally {
      app.unmount()
    }
  })

  test("TableRow and TableHead follow a handler that appears and disappears", () => {
    let calls = 0
    const [handler, setHandler] = createSignal<(() => void) | undefined>(undefined)
    const app = render(() => (
      <Col width={400} height={200}>
        <TableRow ariaLabel="Row" onClick={handler()}><Text text="cell" /></TableRow>
        <TableHead ariaLabel="Head" onClick={handler()}>Name</TableHead>
      </Col>
    ))
    try {
      for (const enabled of [false, true, false, true]) {
        setHandler(() => enabled ? () => { calls++ } : undefined)
        app.advanceTime(50)
        for (const name of ["Row", "Head"]) {
          expect({ name, enabled, button: app.queryByRole("button", { name }) !== null }).toEqual({ name, enabled, button: enabled })
          if (!enabled) continue
          for (const mode of MODES) {
            const before = calls
            activate(app, name, mode)
            expect({ name, mode, calls: calls - before }).toEqual({ name, mode, calls: 1 })
          }
        }
      }
    } finally {
      app.unmount()
    }
  })
})
