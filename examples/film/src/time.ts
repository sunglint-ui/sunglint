import { createSignal } from "@sunglint/ui"

/** Seconds since the film began. Everything on screen is a function of it. */
export const [time, setTime] = createSignal(0)

export const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x))
export const mix = (a: number, b: number, t: number) => a + (b - a) * t
/** 0 before `from`, 1 after `to`, and a soft start and stop between them. */
export const during = (from: number, to: number, t = time()) => { const x = clamp((t - from) / (to - from)); return clamp(x * x * x * (x * (x * 6 - 15) + 10)) }
/** Up at `from` and down at `to`, each within `fade` seconds. */
export const visible = (from: number, to: number, fade = 0.5, t = time()) => during(from, from + fade, t) * (1 - during(to - fade, to, t))
