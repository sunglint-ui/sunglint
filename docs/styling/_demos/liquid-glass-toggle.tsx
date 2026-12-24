import { Layers, Rect, Row, createSignal, interact, onCleanup, rawColor, spring, type PointerInputEvent } from "@sunglint/ui"

const TRACK_W = 86
const TRACK_H = 44
const PAD = 4
const THUMB_W = 46
const THUMB_H = 36
const TRAVEL = TRACK_W - PAD * 2 - THUMB_W
const LIFT_SPRING = spring({ responseMs: 185, dampingRatio: 0.8 })

export default function LiquidGlassToggle() {
  const [checked, setChecked] = createSignal(false)
  const [pos, setPos] = createSignal(0)
  const [pressed, setPressed] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  const [lifted, setLifted] = createSignal(false)

  let downX = 0
  let moved = false
  let slideTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined

  const clearTimers = () => {
    if (slideTimer !== undefined) { clearTimeout(slideTimer); slideTimer = undefined }
    if (settleTimer !== undefined) { clearTimeout(settleTimer); settleTimer = undefined }
  }
  onCleanup(clearTimers)

  const visualOn = () => pos() >= 0.5

  const triggerToggle = (next: boolean) => {
    clearTimers()
    // Phase 1: Lift off the base layer and morph into Liquid Glass
    setLifted(true)
    slideTimer = setTimeout(() => {
      // Phase 2: Glide across the track while elevated
      setChecked(next)
      setPos(next ? 1 : 0)
      settleTimer = setTimeout(() => {
        // Phase 3: Descend back into the grounded solid layer
        setLifted(false)
      }, 240)
    }, 55)
  }

  return (
    <Row width="100%" padding={20} align="center" justify="center">
      <Layers
        width={TRACK_W}
        height={TRACK_H}
        alignment="centerStart"
        cursor="pointer"
        accessibility={() => ({
          role: "switch",
          label: "Liquid Glass Toggle",
          checked: checked(),
          onPress: () => triggerToggle(!checked()),
        })}
        onKeyDown={event => {
          if (event.key === " " || event.key === "Enter") {
            event.preventDefault()
            triggerToggle(!checked())
          }
        }}
        interact={interact(target => target.on("pointerdown", down => {
          if (down.button !== 0) return
          down.preventDefault()
          clearTimers()
          downX = down.position.x
          moved = false
          setPressed(true)
          setLifted(true)
          const offMove = target.on("pointermove", mv => {
            if (!pressed()) return
            if (!moved && Math.abs(mv.position.x - downX) > 3) {
              moved = true
              setDragging(true)
            }
            if (moved) {
              const nextPos = Math.max(0, Math.min(1, (mv.position.x - PAD - THUMB_W / 2) / TRAVEL))
              setPos(nextPos)
            }
          })
          const finish = (ev: PointerInputEvent) => {
            offMove()
            offUp()
            offCancel()
            const wasDragged = moved
            setPressed(false)
            setDragging(false)
            moved = false
            if (ev.type === "cancel") {
              setPos(checked() ? 1 : 0)
              setLifted(false)
              return
            }
            if (wasDragged) {
              const next = pos() >= 0.5
              setChecked(next)
              setPos(next ? 1 : 0)
              setLifted(false)
            } else {
              triggerToggle(!checked())
            }
          }
          const offUp = target.on("pointerup", finish)
          const offCancel = target.on("pointercancel", finish)
        }))}
      >
        <Rect
          sizing="matchParent"
          pointerEvents="none"
          transition={{ colors: { durationMs: 200, easing: "ease-out" } }}
          style={{
            fill: visualOn() ? rawColor("#34c759") : "track",
            radius: 999,
            border: { width: 1, color: visualOn() ? rawColor("#24a14855") : "border" },
            shadow: [{ inset: true, color: "shadow/12", offsetY: 1, blur: 4 }],
          }}
        />
        <Row sizing="matchParent" pointerEvents="none" paddingX={15} align="center" justify="between">
          <Rect width={2.5} height={13} style={{ fill: rawColor("#ffffffcc"), radius: 999 }} />
          <Rect width={11} height={11} style={{ fill: "transparent", border: { width: 2, color: rawColor("#64748b88") }, radius: 999 }} />
        </Row>

        {/* Elevated thumb: Glass sits beneath Solid so fading solid never enters the refraction buffer */}
        <Layers
          width={THUMB_W}
          height={THUMB_H}
          zIndex={lifted() ? 20 : 0}
          pointerEvents="none"
          transform={{
            translateX: PAD + pos() * TRAVEL,
            scaleX: lifted() ? 1.32 : 1,
            scaleY: lifted() ? 1.24 : 1,
          }}
          transition={{
            transform: dragging()
              ? { durationMs: 0 }
              : spring({ responseMs: 220, dampingRatio: 0.82 }),
          }}
        >
          <Rect
            sizing="matchParent"
            pointerEvents="none"
            accessibility={false}
            class="w-full h-full rounded-full backdrop-glass backdrop-blur-[1.5px] backdrop-refract-24 backdrop-vibrancy-140 backdrop-rim-100 backdrop-tint-[#ffffff1a]"
            opacity={lifted() ? 1 : 0}
            transition={{ opacity: LIFT_SPRING }}
            style={{
              shadow: [
                { color: "shadow/26", offsetY: 8, blur: 20 },
                { color: "shadow/12", offsetY: 1, blur: 4 },
              ],
            }}
          />
          <Rect
            class="w-full h-full rounded-full bg-thumb"
            opacity={lifted() ? 0 : 1}
            transition={{ opacity: LIFT_SPRING }}
            style={{
              shadow: [
                { color: "shadow/18", offsetY: 2, blur: 5 },
                { color: "shadow/8", offsetY: 0.5, blur: 1.5 },
              ],
            }}
          />
        </Layers>
      </Layers>
    </Row>
  )
}
