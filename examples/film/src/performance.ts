import type { WindowEvent } from "../../../packages/native/src/gpu/addon"
import { during, mix } from "./time"

export type Act =
  | { at: number; move: readonly [number, number]; takes?: number }
  | { at: number; press: true; times?: number }
  | { at: number; type: string; every?: number }
  | { at: number; hide: true }

const hold = 0.09 // Seconds that a button stays down.

/** An actor who moves a pointer and types. The application gets the same events as from a person. */
export function perform(acts: readonly Act[], send: (event: WindowEvent) => void) {
  const queue: { at: number; run: (now: number) => void }[] = []
  const moves: { from: number; to: number; x: number; y: number }[] = []
  const presses: number[] = []
  /** When the pointer comes and goes. It comes with the first move after it was hidden. */
  const stays: { from: number; to: number }[] = []
  const place = (t: number) => {
    let x = moves[0]?.x ?? 0, y = moves[0]?.y ?? 0
    for (const move of moves) { const k = during(move.from, move.to, t); x = mix(x, move.x, k); y = mix(y, move.y, k) }
    return { x, y }
  }
  const holds = (t: number) => presses.some(at => t >= at && t < at + hold)
  const pointer = (type: "pointerdown" | "pointermove" | "pointerup", at: number, now: number) =>
    send({ type, ...place(at), button: 0, buttons: type === "pointerdown" || (type === "pointermove" && holds(at)) ? 1 : 0, timestamp: now })
  for (const act of acts) {
    if ("move" in act) {
      const takes = act.takes ?? 0.7
      moves.push({ from: act.at, to: act.at + takes, x: act.move[0], y: act.move[1] })
      // A distant end, because Infinity would make the fades NaN.
      if (!stays.length || stays[stays.length - 1].to < act.at) stays.push({ from: act.at, to: 1e6 })
    } else if ("press" in act) {
      for (let i = 0; i < (act.times ?? 1); i++) {
        const at = act.at + i * 0.14
        presses.push(at)
        queue.push({ at, run: now => pointer("pointerdown", at, now) }, { at: at + hold, run: now => pointer("pointerup", at, now) })
      }
    } else if ("type" in act) {
      [...act.type].forEach((text, index) => queue.push({ at: act.at + index * (act.every ?? 0.05), run: () => {
        send({ type: "textinput", phase: "commit", text })
      } }))
    } else if (stays.length) {
      stays[stays.length - 1].to = act.at
      queue.push({ at: act.at, run: now => send({ type: "pointerleave", ...place(act.at), button: 0, buttons: 0, timestamp: now }) })
    }
  }
  queue.sort((a, b) => a.at - b.at)
  return {
    /** Everything due by now, in seconds. */
    play(t: number) {
      if (stays.some(stay => t >= stay.from && t < stay.to)) pointer("pointermove", t, t * 1000)
      while (queue[0] && queue[0].at <= t) queue.shift()!.run(t * 1000)
    },
    pointer: (t: number) => ({
      ...place(t), shown: Math.max(0, ...stays.map(stay => during(stay.from, stay.from + 0.3, t) * (1 - during(stay.to, stay.to + 0.3, t)))),
      down: holds(t),
    }),
  }
}
export type Performance = ReturnType<typeof perform>
