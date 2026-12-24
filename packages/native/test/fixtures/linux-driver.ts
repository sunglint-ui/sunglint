// Helper programs that drive a window, and what its views heard.
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const examples = process.env.SUNGLINT_LINUX_EXAMPLES ??
  fileURLToPath(new URL("../../../../dist/.native-build/rust-target/debug/examples", import.meta.url))

export const left = 0x110, right = 0x111
export const heard: string[] = []
export const hear = (event: string) => { heard.push(event) }

export async function until(what: string, done: () => boolean, timeout = 3000): Promise<void> {
  const deadline = performance.now() + timeout
  while (!done()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}. Heard: ${JSON.stringify(heard)}.`)
    await Bun.sleep(5)
  }
}

export function expectEvents(what: string, actual: readonly string[], expected: readonly string[]): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, heard ${JSON.stringify(actual)}.`)
  }
  console.log(JSON.stringify({ passed: what }))
}

function splitLines(onLine: (line: string) => void): (chunk: Uint8Array) => void {
  const decoder = new TextDecoder()
  let rest = ""
  return chunk => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n")
    rest = lines.pop()!
    lines.forEach(onLine)
  }
}

const desktopSocket = `${process.env.XDG_RUNTIME_DIR}/sunglint-desktop-${process.pid}`

/**
 * Starts the services of a fake desktop, which end when the worker disconnects. Call it before the application, which
 * asks for the color scheme right away.
 */
export async function startDesktop(): Promise<void> {
  const child = Bun.spawn([`${examples}/fake_desktop`, desktopSocket], { stdout: "inherit", stderr: "inherit" })
  // It waits for us to end, so do not wait for it.
  child.unref()
  while (!existsSync(desktopSocket) && child.exitCode === null) await Bun.sleep(5)
}

/** Controls it from the UI worker, and hears what it is asked. */
export async function connectDesktop(): Promise<(command: string) => void> {
  const read = splitLines(hear)
  const socket = await Bun.connect({ unix: desktopSocket, socket: { data: (_, chunk) => read(chunk) } })
  return command => {
    socket.write(`${command}\n`)
    socket.flush()
  }
}

/** A virtual mouse, keyboard and input method. */
export function startInput() {
  let answers = 0
  let commands = 0
  const child = Bun.spawn([`${examples}/virtual_input`], { stdin: "pipe", stdout: "pipe", stderr: "inherit" })
  const read = splitLines(line => {
    if (line === "ok") answers++
    else hear(line)
  })
  void (async () => { for await (const chunk of child.stdout) read(chunk) })()
  const input = {
    stop: () => child.kill(),
    idle: () => answers === commands,
    post(...lines: string[]) {
      commands += lines.length
      child.stdin.write(lines.map(line => `${line}\n`).join(""))
      child.stdin.flush()
    },
    /** Runs the commands, then waits until input stops arriving. */
    async drive(...lines: string[]): Promise<string[]> {
      heard.length = 0
      input.post(...lines)
      await until("the virtual devices", input.idle)
      await Bun.sleep(60)
      return heard.slice()
    },
  }
  return input
}

export const tap = (code: number) => [`down ${code}`, `up ${code}`]
export const chord = (modifiers: readonly number[], code: number) =>
  [...modifiers.map(key => `down ${key}`), ...tap(code), ...modifiers.map(key => `up ${key}`)]
export const click = (x: number, y: number) => [`move ${x} ${y}`, `press ${left}`, `release ${left}`]

interface HyprlandWindow { title: string; class: string; at: [number, number]; size: [number, number]; floating: boolean; fullscreen: number }

export async function hyprctl(...args: string[]): Promise<string> {
  const child = Bun.spawn(["hyprctl", ...args], { stdout: "pipe", stderr: "inherit" })
  return (await child.stdout.text()).trim()
}

export const windows = async () => JSON.parse(await hyprctl("-j", "clients")) as HyprlandWindow[]

export async function screenSize(): Promise<{ width: number; height: number }> {
  return (JSON.parse(await hyprctl("-j", "monitors")) as { width: number; height: number }[])[0]!
}

export async function eventually<T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> {
  const deadline = performance.now() + 3000
  for (;;) {
    const value = await read()
    if (value) return value
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}. Heard: ${JSON.stringify(heard)}.`)
    await Bun.sleep(20)
  }
}

/** A window of another program, from which files can be dragged. It says what becomes of each drag. */
export function startDragSource() {
  const child = Bun.spawn([`${examples}/drag_source`], { stdin: "pipe", stdout: "pipe", stderr: "inherit" })
  const read = splitLines(line => hear(`source ${line}`))
  void (async () => { for await (const chunk of child.stdout) read(chunk) })()
  return {
    stop: () => child.kill(),
    /** What the next drag holds, and how long the source takes to tell. */
    offer(kind: string, delay: number, actions: "copy" | "move", ...lines: string[]) {
      child.stdin.write(`${[kind, delay, actions, ...lines].join(" ")}\n`)
      child.stdin.flush()
    },
  }
}
