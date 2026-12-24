/**
 * Time that moves only when the camera asks for the next frame. Import it before anything that reads a clock, so that
 * animations, timers and waves are the same at every rendering, however long a frame takes to draw.
 */
interface Timer { at: number; every?: number; run: () => void }
const timers = new Map<number, Timer>()
let now = 0
let nextId = 1

export const realNow = performance.now.bind(performance)
const realTimeout = globalThis.setTimeout
/** Let work that really happens elsewhere, in workers and on the disk, make progress. */
export const breathe = (milliseconds = 0) => new Promise<void>(done => { realTimeout(done, milliseconds) })

function schedule(run: (...args: unknown[]) => void, delay = 0, every?: number, args: unknown[] = []) {
  const id = nextId++
  timers.set(id, { at: now + Math.max(0, delay), every, run: () => run(...args) })
  return Object.assign(Object(id), { unref() {}, ref() {}, [Symbol.toPrimitive]: () => id }) as unknown
}
const cancel = (handle: unknown) => { if (handle !== undefined && handle !== null) timers.delete(Number(handle)) }

performance.now = () => now
Object.assign(globalThis, {
  setTimeout: (run: () => void, delay?: number, ...args: unknown[]) => schedule(run, delay, undefined, args),
  setInterval: (run: () => void, delay = 0, ...args: unknown[]) => schedule(run, delay, Math.max(1, delay), args),
  clearTimeout: cancel,
  clearInterval: cancel,
})

export function advanceTo(time: number): void {
  for (;;) {
    let due: [number, Timer] | undefined
    for (const entry of timers) if (entry[1].at <= time && (!due || entry[1].at < due[1].at)) due = entry
    if (!due) break
    const [id, timer] = due
    now = Math.max(now, timer.at)
    if (timer.every === undefined) timers.delete(id)
    else timer.at += timer.every
    timer.run()
  }
  now = time
}
