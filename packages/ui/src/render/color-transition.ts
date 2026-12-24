import { advanceAnimation, sampleAnimation, settledTrack, type AnimationOptions, type AnimationTrack } from "./animation"
import { formatHexColor, readColorChannels, type Color } from "./color"

export interface ColorTransition {
  from: Color
  target: Color
  progress: AnimationTrack
}

export function sampleColorTransition(
  previous: ColorTransition | undefined, target: Color, now: number, options: AnimationOptions,
): ColorTransition {
  if (previous?.target === target) {
    return { from: previous.from, target: previous.target, progress: sampleAnimation(previous.progress, 1, now, options) }
  }
  const from = previous ? transitionColor({ from: previous.from, target: previous.target, progress: advanceAnimation(previous.progress, now) }) : target
  const seed = from === target ? undefined : settledTrack(0, now)
  return { from, target, progress: sampleAnimation(seed, 1, now, options) }
}

export function transitionColor({ from, target, progress }: ColorTransition): Color {
  const amount = progress.value
  if (from === target || amount <= 0) return from
  if (amount >= 1) return target
  const start = readColorChannels(from)
  const end = readColorChannels(target)
  const startAlpha = start[3]
  const endAlpha = end[3]
  const alpha = startAlpha + (endAlpha - startAlpha) * amount
  if (alpha <= 1e-6) return formatHexColor(0, 0, 0, 0)

  // Interpolate the alpha of transparent endpoints without fading through their hidden RGB.
  if (startAlpha === 0 || endAlpha === 0) {
    const rgb = startAlpha === 0 ? end : start
    return formatHexColor(rgb[0], rgb[1], rgb[2], alpha)
  }

  if (startAlpha === endAlpha) {
    return formatHexColor(
      start[0] + (end[0] - start[0]) * amount,
      start[1] + (end[1] - start[1]) * amount,
      start[2] + (end[2] - start[2]) * amount,
      alpha,
    )
  }

  // Blend differing opacities in premultiplied alpha space so semi-transparent targets do not flash darker mid-transition.
  const invAlpha = 1 / alpha
  return formatHexColor(
    (start[0] * startAlpha + (end[0] * endAlpha - start[0] * startAlpha) * amount) * invAlpha,
    (start[1] * startAlpha + (end[1] * endAlpha - start[1] * startAlpha) * amount) * invAlpha,
    (start[2] * startAlpha + (end[2] * endAlpha - start[2] * startAlpha) * amount) * invAlpha,
    alpha,
  )
}
