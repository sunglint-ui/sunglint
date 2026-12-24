import {
  createPressableState,
  createTrackState,
  createAnimatedNumber,
} from "@sunglint/components/fsm"
import {
  bindPressable,
  bindTrack,
} from "./lib/dom-interact"

export * from "@sunglint/components/fsm"
export * from "./lib/dom-interact"

export type ThemeAppearance = "light" | "dark"

const THEME_STORAGE_KEY = "starlight-theme"
const PRESS_SCALE = 0.975
const themeListeners = new Set<(mode: ThemeAppearance) => void>()

export function getThemeMode(): ThemeAppearance {
  const attr = document.documentElement.dataset.theme
  if (attr === "light" || attr === "dark") return attr
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"
}

export function setThemeMode(next: ThemeAppearance): void {
  if (document.documentElement.dataset.theme !== next) {
    document.documentElement.dataset.theme = next
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next)
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
  syncThemeDocument()
}

export function onThemeChange(listener: (mode: ThemeAppearance) => void): () => void {
  themeListeners.add(listener)
  return () => {
    themeListeners.delete(listener)
  }
}

export function syncThemeDocument(): void {
  const mode = getThemeMode()
  for (const listener of themeListeners) {
    listener(mode)
  }
}

function wireThemeSwitches(disposers: Array<() => void>): void {
  for (const host of document.querySelectorAll<HTMLElement>("sunglint-theme-toggle")) {
    if (host.dataset.designBound === "true") continue
    const btn = host.querySelector<HTMLButtonElement>(".sunglint-theme-toggle")
    if (!btn) continue
    host.dataset.designBound = "true"

    let syncingExternal = false
    const track = createTrackState({
      mode: "stops",
      stops: 2,
      value: getThemeMode() === "dark" ? 1 : 0,
      responseMs: 220,
      dampingRatio: 0.78,
      onChange: (_v, p) => {
        if (syncingExternal) return
        const next: ThemeAppearance = p >= 0.5 ? "dark" : "light"
        if (getThemeMode() !== next) setThemeMode(next)
      },
    })

    const updateSwitchCss = (): void => {
      const p = track.animatedProgress.value
      const press = track.pressProgress.value
      const scale = 1 - (1 - PRESS_SCALE) * press
      btn.style.setProperty("--switch-progress", p.toFixed(4))
      btn.style.setProperty("--dyn-scale", scale.toFixed(4))
    }

    const unbind = bindTrack(btn, track, {
      kind: "switch",
      accessibility: () => {
        const isDark = getThemeMode() === "dark"
        return {
          role: "switch",
          label: isDark ? "Switch to light mode" : "Switch to dark mode",
          checked: isDark,
          disabled: false,
        }
      },
      onRender: () => {
        updateSwitchCss()
      },
    })

    const unsubTheme = onThemeChange((mode) => {
      const wantStop = mode === "dark" ? 1 : 0
      if (track.activeStop !== wantStop) {
        syncingExternal = true
        track.setStop(wantStop, { notify: false })
        syncingExternal = false
      }
      updateSwitchCss()
    })

    updateSwitchCss()

    disposers.push(() => {
      unbind()
      unsubTheme()
      track.dispose()
      delete host.dataset.designBound
    })
  }
}

function wireSegmentedTablists(disposers: Array<() => void>): void {
  const tablists = document.querySelectorAll<HTMLElement>("[data-sunglint-tabs], .sunglint-live-tabbar")
  for (const tablist of tablists) {
    if (tablist.dataset.designBound === "true") continue
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    if (tabs.length < 2) continue
    tablist.dataset.designBound = "true"

    let indicator = tablist.querySelector<HTMLElement>(".sunglint-track-indicator")
    if (!indicator) {
      indicator = document.createElement("span")
      indicator.className = "sunglint-track-indicator"
      indicator.setAttribute("aria-hidden", "true")
      tablist.prepend(indicator)
    }

    const initialIdx = Math.max(0, tabs.findIndex(t => t.getAttribute("aria-selected") === "true"))
    const maxIdx = Math.max(1, tabs.length - 1)
    let syncingExternal = false

    const track = createTrackState({
      mode: "stops",
      stops: tabs.length,
      value: initialIdx / maxIdx,
      responseMs: 220,
      dampingRatio: 0.84,
      onChange: (_v, progress) => {
        const stop = Math.max(0, Math.min(tabs.length - 1, Math.round(progress * maxIdx)))
        for (let i = 0; i < tabs.length; i++) {
          const active = i === stop
          tabs[i].setAttribute("aria-selected", active ? "true" : "false")
          tabs[i].tabIndex = active ? 0 : -1
        }
        if (syncingExternal) return
        tablist.dispatchEvent(new CustomEvent("sunglint:tab-change", {
          detail: { index: stop, tab: tabs[stop], value: tabs[stop]?.dataset.os ?? tabs[stop]?.dataset.tabIndex },
        }))
      },
    })

    const renderIndicator = (): void => {
      const pos = Math.max(0, Math.min(maxIdx, track.animatedProgress.value * maxIdx))
      const i0 = Math.floor(pos)
      const i1 = Math.min(maxIdx, i0 + 1)
      const t = pos - i0
      const el0 = tabs[i0]
      const el1 = tabs[i1]
      if (!el0 || !el1 || el0.offsetWidth === 0) return

      const x = el0.offsetLeft + (el1.offsetLeft - el0.offsetLeft) * t
      const w = el0.offsetWidth + (el1.offsetWidth - el0.offsetWidth) * t
      indicator!.style.setProperty("--pill-x", `${x.toFixed(2)}px`)
      indicator!.style.setProperty("--pill-w", `${w.toFixed(2)}px`)
    }

    const unbind = bindTrack(tablist, track, {
      kind: "tabs",
      tabIndex: -1,
      accessibility: () => ({
        role: "tablist",
        label: tablist.getAttribute("aria-label") ?? "",
        orientation: "horizontal",
      }),
      onRender: renderIndicator,
    })

    const tabClickHandlers: Array<() => void> = []
    tabs.forEach((btn, idx) => {
      btn.tabIndex = idx === track.activeStop ? 0 : -1
      const onBtnClick = (): void => {
        track.setStop(idx)
      }
      btn.addEventListener("click", onBtnClick)
      tabClickHandlers.push(() => btn.removeEventListener("click", onBtnClick))
    })

    const onSyncTab = (event: Event): void => {
      const detail = (event as CustomEvent<{ index?: number; value?: string }>).detail
      let targetIdx = typeof detail?.index === "number" ? detail.index : -1
      if (targetIdx < 0 && detail?.value) {
        targetIdx = tabs.findIndex(t => t.dataset.os === detail.value)
      }
      if (targetIdx >= 0 && targetIdx < tabs.length && track.activeStop !== targetIdx) {
        syncingExternal = true
        track.setStop(targetIdx)
        syncingExternal = false
      }
    }
    tablist.addEventListener("sunglint:tab-sync", onSyncTab)

    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(renderIndicator)
      ro.observe(tablist)
    }

    requestAnimationFrame(renderIndicator)

    disposers.push(() => {
      unbind()
      ro?.disconnect()
      tablist.removeEventListener("sunglint:tab-sync", onSyncTab)
      for (const off of tabClickHandlers) off()
      track.dispose()
      delete tablist.dataset.designBound
    })
  }
}

function syncStarlightSidebarStorage(details: HTMLDetailsElement, open: boolean): void {
  try {
    const persister = details.closest<HTMLElement>("sl-sidebar-state-persist")
    const restore = details.querySelector<HTMLElement>("sl-sidebar-restore")
    const idx = Number.parseInt(restore?.dataset.index ?? "", 10)
    if (!persister || Number.isNaN(idx)) return
    const hash = persister.dataset.hash ?? ""
    const raw = sessionStorage.getItem("sl-sidebar-state")
    const parsed = raw ? JSON.parse(raw) : null
    const state = parsed && parsed.hash === hash && Array.isArray(parsed.open)
      ? parsed
      : { hash, open: [] as Array<boolean | null>, scroll: 0 }
    state.open[idx] = open
    sessionStorage.setItem("sl-sidebar-state", JSON.stringify(state))
  } catch {
    // Ignore sessionStorage restrictions.
  }
}

function wireSidebarSubtrees(disposers: Array<() => void>): void {
  const groups = document.querySelectorAll<HTMLDetailsElement>("nav.sidebar details")
  for (const details of groups) {
    if (details.dataset.designBound === "true") continue
    const summary = Array.from(details.children).find(
      (child): child is HTMLElement => child.tagName === "SUMMARY",
    )
    const listEl = Array.from(details.children).find(
      (child): child is HTMLElement => child.tagName === "UL",
    )
    if (!summary || !listEl) continue

    if (details.querySelector('a[aria-current="page"]') && !details.open) {
      details.open = true
      syncStarlightSidebarStorage(details, true)
    }

    details.dataset.designBound = "true"
    const summaryFsm = createPressableState({ coyoteTimeMs: 35 })
    const summaryScale = createAnimatedNumber(1, { responseMs: 140, dampingRatio: 0.88 })
    const unsubScale = summaryScale.subscribe((val) => {
      summary.style.setProperty("--dyn-scale", val.toFixed(4))
    })

    const unbindSummary = bindPressable(summary, summaryFsm, {
      onRender: (_el, snap) => {
        summaryScale.setTarget(snap.pressed ? 0.985 : 1)
      },
    })

    const track = createTrackState({
      mode: "stops",
      stops: 2,
      value: details.open ? 1 : 0,
      responseMs: 210,
      dampingRatio: 0.88,
    })

    let animPhase: "idle" | "opening" | "closing" = "idle"
    let targetHeight = 0

    const syncVisual = (): void => {
      const clamped = Math.max(0, Math.min(1, track.animatedProgress.value))
      summary.style.setProperty("--subtree-progress", clamped.toFixed(4))

      if (animPhase === "idle") {
        listEl.style.height = ""
        listEl.style.overflow = ""
        listEl.style.opacity = ""
        listEl.style.transform = ""
        return
      }

      const h = Math.max(0, targetHeight * clamped)
      listEl.style.overflow = "hidden"
      listEl.style.height = `${h.toFixed(2)}px`
      listEl.style.opacity = (0.15 + 0.85 * clamped).toFixed(3)
      listEl.style.transform = `translateY(${((clamped - 1) * 4).toFixed(2)}px)`

      if (!track.animatedProgress.animating) {
        const wasClosing = animPhase === "closing"
        animPhase = "idle"
        listEl.style.height = ""
        listEl.style.overflow = ""
        listEl.style.opacity = ""
        listEl.style.transform = ""
        if (wasClosing && details.open) {
          details.open = false
        }
      }
    }

    const unsubTrack = track.animatedProgress.subscribe(() => {
      syncVisual()
    })

    const onSummaryClick = (event: MouseEvent): void => {
      event.preventDefault()
      const currentlyOpen = animPhase === "closing" ? false : animPhase === "opening" ? true : details.open
      const wantOpen = !currentlyOpen

      if (wantOpen) {
        const currentH = details.open ? listEl.getBoundingClientRect().height : 0
        details.open = true
        listEl.style.height = "auto"
        listEl.style.overflow = "visible"
        targetHeight = listEl.scrollHeight || currentH || 1
        listEl.style.overflow = "hidden"
        listEl.style.height = `${currentH.toFixed(2)}px`
        animPhase = "opening"
        track.setStop(1)
      } else {
        targetHeight = listEl.getBoundingClientRect().height || listEl.scrollHeight || 0
        if (targetHeight <= 0) {
          animPhase = "idle"
          details.open = false
          track.setStop(0, { immediate: true })
          syncVisual()
          queueMicrotask(() => syncStarlightSidebarStorage(details, wantOpen))
          return
        }
        animPhase = "closing"
        track.setStop(0)
      }
      // Reconcile Starlight's click-bubble persistence after `summary` toggles `details.open`.
      queueMicrotask(() => syncStarlightSidebarStorage(details, wantOpen))
      syncVisual()
    }

    summary.addEventListener("click", onSummaryClick)
    syncVisual()

    disposers.push(() => {
      summary.removeEventListener("click", onSummaryClick)
      unsubTrack()
      track.dispose()
      unbindSummary()
      unsubScale()
      summaryScale.dispose()
      summaryFsm.dispose()
      listEl.style.height = ""
      listEl.style.overflow = ""
      listEl.style.opacity = ""
      listEl.style.transform = ""
      summary.style.removeProperty("--subtree-progress")
      summary.style.removeProperty("--dyn-scale")
      delete details.dataset.designBound
    })
  }
}

function wireSearchMorph(disposers: Array<() => void>): void {
  const hosts = document.querySelectorAll<HTMLElement>("site-search")
  for (const host of hosts) {
    if (host.dataset.designBound === "true") continue
    const openBtn = host.querySelector<HTMLButtonElement>("button[data-open-modal]")
    const dialog = host.querySelector<HTMLDialogElement>("dialog")
    if (!openBtn || !dialog) continue
    host.dataset.designBound = "true"

    const btnFsm = createPressableState({ coyoteTimeMs: 40 })
    const btnScale = createAnimatedNumber(1, { responseMs: 150, dampingRatio: 0.86 })
    const unsubBtnScale = btnScale.subscribe((val) => {
      openBtn.style.setProperty("--dyn-scale", val.toFixed(4))
    })

    const unbindBtn = bindPressable(openBtn, btnFsm, {
      onRender: (_el, snap) => {
        btnScale.setTarget(snap.pressed ? PRESS_SCALE : 1)
      },
    })

    const morph = createAnimatedNumber(dialog.open ? 1 : 0, { responseMs: 245, dampingRatio: 0.86 })
    let morphState: "closed" | "opening" | "open" | "closing" = dialog.open ? "open" : "closed"
    let fromRect: DOMRect | null = null
    let toRect: DOMRect | null = null

    const nativeShowModal = HTMLDialogElement.prototype.showModal.bind(dialog)
    const nativeClose = HTMLDialogElement.prototype.close.bind(dialog)

    const clearDialogMotionStyles = (): void => {
      dialog.style.transform = ""
      dialog.style.transformOrigin = ""
      dialog.style.clipPath = ""
      dialog.style.removeProperty("--search-backdrop-opacity")
      dialog.style.removeProperty("--search-content-opacity")
    }

    const renderMorph = (): void => {
      if (morphState === "closed" || morphState === "open") return
      const p = Math.max(0, Math.min(1, morph.value))
      dialog.style.setProperty("--search-backdrop-opacity", p.toFixed(4))
      const contentOpacity = Math.max(0, Math.min(1, (p - 0.14) / 0.72))
      dialog.style.setProperty("--search-content-opacity", contentOpacity.toFixed(4))

      if (fromRect && toRect && fromRect.width > 0 && fromRect.height > 0 && toRect.width > 0 && toRect.height > 0) {
        const minScale = Math.max(0.28, Math.min(1, fromRect.width / toRect.width))
        const s = minScale + (1 - minScale) * p
        const tx = (fromRect.left - toRect.left) * (1 - p)
        const ty = (fromRect.top - toRect.top) * (1 - p)
        const desiredH = fromRect.height + (toRect.height - fromRect.height) * p
        const clipBottom = Math.max(0, toRect.height - desiredH / s)
        const radius = 8
        dialog.style.transformOrigin = "top left"
        dialog.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(4)})`
        dialog.style.clipPath = clipBottom > 0.5
          ? `inset(0px 0px ${clipBottom.toFixed(2)}px 0px round ${(radius / s).toFixed(2)}px)`
          : ""
      } else {
        const s = 0.94 + 0.06 * p
        dialog.style.transformOrigin = "top center"
        dialog.style.transform = `translate3d(0px, ${((1 - p) * -12).toFixed(2)}px, 0) scale(${s.toFixed(4)})`
        dialog.style.clipPath = ""
      }

      if (!morph.animating) {
        if (morphState === "opening" && morph.target >= 0.5) {
          morphState = "open"
          clearDialogMotionStyles()
          const input = dialog.querySelector<HTMLInputElement>("input")
          if (input && document.activeElement !== input) {
            input.focus({ preventScroll: true })
          }
        } else if (morphState === "closing" && morph.target <= 0.5) {
          morphState = "closed"
          delete openBtn.dataset.morphHidden
          dialog.removeAttribute("data-closing")
          clearDialogMotionStyles()
          if (dialog.open) nativeClose()
        }
      }
    }

    const openWithMorph = (): void => {
      fromRect = openBtn.getBoundingClientRect()
      if (!dialog.open) nativeShowModal()
      dialog.style.transform = ""
      dialog.style.clipPath = ""
      toRect = dialog.getBoundingClientRect()
      dialog.removeAttribute("data-closing")
      openBtn.dataset.morphHidden = "true"
      morphState = "opening"
      morph.setTarget(1)
      renderMorph()
    }

    const closeWithMorph = (): void => {
      if (!dialog.open || morphState === "closing") return
      fromRect = openBtn.getBoundingClientRect()
      const prevTransform = dialog.style.transform
      const prevClip = dialog.style.clipPath
      dialog.style.transform = ""
      dialog.style.clipPath = ""
      toRect = dialog.getBoundingClientRect()
      dialog.style.transform = prevTransform
      dialog.style.clipPath = prevClip

      morphState = "closing"
      dialog.setAttribute("data-closing", "true")
      morph.setTarget(0)
      renderMorph()
    }

    const unsubMorph = morph.subscribe(() => {
      renderMorph()
    })

    ;(dialog as HTMLDialogElement & { showModal: () => void }).showModal = openWithMorph
    ;(dialog as HTMLDialogElement & { close: () => void }).close = closeWithMorph

    const onCancel = (e: Event): void => {
      e.preventDefault()
      closeWithMorph()
    }
    const onNativeClose = (): void => {
      morphState = "closed"
      delete openBtn.dataset.morphHidden
      dialog.removeAttribute("data-closing")
      clearDialogMotionStyles()
      morph.setTarget(0, { immediate: true })
    }
    const onCaptureKeyDown = (e: KeyboardEvent): void => {
      if (morphState === "closing" && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        e.stopImmediatePropagation()
        openWithMorph()
      }
    }

    dialog.addEventListener("cancel", onCancel)
    dialog.addEventListener("close", onNativeClose)
    window.addEventListener("keydown", onCaptureKeyDown, true)

    disposers.push(() => {
      dialog.removeEventListener("cancel", onCancel)
      dialog.removeEventListener("close", onNativeClose)
      window.removeEventListener("keydown", onCaptureKeyDown, true)
      delete (dialog as Partial<HTMLDialogElement>).showModal
      delete (dialog as Partial<HTMLDialogElement>).close
      delete openBtn.dataset.morphHidden
      dialog.removeAttribute("data-closing")
      clearDialogMotionStyles()
      unsubMorph()
      morph.dispose()
      unbindBtn()
      unsubBtnScale()
      btnScale.dispose()
      btnFsm.dispose()
      openBtn.style.removeProperty("--dyn-scale")
      delete host.dataset.designBound
    })
  }
}

function wirePressables(disposers: Array<() => void>): void {
  const targets = document.querySelectorAll<HTMLElement>("[data-sunglint-pressable], .sunglint-toc-pager-link:not(.disabled)")
  for (const el of targets) {
    if (el.dataset.designBound === "true") continue
    el.dataset.designBound = "true"

    const scaleSpring = createAnimatedNumber(1, { responseMs: 160, dampingRatio: 0.85 })
    const fsm = createPressableState({ coyoteTimeMs: 45 })

    const unsubSpring = scaleSpring.subscribe((val) => {
      el.style.setProperty("--dyn-scale", val.toFixed(4))
    })

    const unbind = bindPressable(el, fsm, {
      role: el.getAttribute("role") ?? (el.tagName === "A" ? "link" : "button"),
      label: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "",
      onRender: (_target, snap) => {
        scaleSpring.setTarget(snap.pressed ? PRESS_SCALE : 1)
      },
    })

    disposers.push(() => {
      unbind()
      unsubSpring()
      scaleSpring.dispose()
      fsm.dispose()
      delete el.dataset.designBound
    })
  }
}

let activeTeardown: (() => void) | undefined

export function initWebsiteDesignShell(): () => void {
  activeTeardown?.()

  const disposers: Array<() => void> = []
  syncThemeDocument()
  wireThemeSwitches(disposers)
  wireSegmentedTablists(disposers)
  wireSidebarSubtrees(disposers)
  wireSearchMorph(disposers)
  wirePressables(disposers)

  const observer = new MutationObserver(() => {
    syncThemeDocument()
  })
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  })
  disposers.push(() => observer.disconnect())

  const teardown = (): void => {
    for (let i = disposers.length - 1; i >= 0; i--) {
      disposers[i]()
    }
    if (activeTeardown === teardown) activeTeardown = undefined
  }
  activeTeardown = teardown
  return teardown
}
