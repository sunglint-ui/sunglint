async function bootShowcase() {
  const stage = document.getElementById("sunglint-desktop-stage")
  if (!(stage instanceof HTMLElement)) return

  const osTablist = document.querySelector('[data-sunglint-tabs="os"]')
  const osTabs = Array.from(document.querySelectorAll('[data-sunglint-tabs="os"] [role="tab"]'))
  const backendEl = document.getElementById("perf-backend")
  const fpsEl = document.getElementById("perf-fps")
  const fullscreenBtn = document.getElementById("fullscreen-toggle")
  const fullscreenLabel = document.getElementById("fullscreen-label")

  function formatBackend(raw) {
    const lower = String(raw || "").toLowerCase()
    if (lower.includes("webgpu")) return "WebGPU"
    if (lower.includes("webgl")) return "WebGL2"
    return raw || "WebGPU"
  }

  function syncTabs(active) {
    for (const tab of osTabs) {
      tab.setAttribute("aria-selected", tab.dataset.os === active ? "true" : "false")
    }
    osTablist?.dispatchEvent(new CustomEvent("sunglint:tab-sync", { detail: { value: active } }))
  }

  function syncFullscreen(active) {
    if (!fullscreenBtn) return
    fullscreenBtn.setAttribute("aria-pressed", active ? "true" : "false")
    fullscreenBtn.title = active ? "Exit fullscreen (Esc)" : "Enter fullscreen"
    if (fullscreenLabel) fullscreenLabel.textContent = active ? "Exit" : "Fullscreen"
  }

  const { mountDesktopShowcase } = await import("./sdk/desktop-showcase.js")
  const handle = mountDesktopShowcase(stage, {
    onPlatformChange: syncTabs,
    onFullscreenChange: syncFullscreen,
    onTelemetry: ({ backend, fps }) => {
      if (backendEl) backendEl.textContent = formatBackend(backend)
      if (fpsEl) fpsEl.textContent = fps > 0 ? `${Math.round(fps)} fps` : "Idle"
    },
  })
  syncTabs(handle.getPlatform())
  syncFullscreen(handle.isFullscreen())

  fullscreenBtn?.addEventListener("click", () => {
    void handle.toggleFullscreen()
  })

  osTablist?.addEventListener("sunglint:tab-change", event => {
    const next = event?.detail?.value
    if (next === "macos" || next === "windows" || next === "linux") {
      handle.setPlatform(next)
    }
  })

  for (const tab of osTabs) {
    tab.addEventListener("click", () => {
      const next = tab.dataset.os
      if (next === "macos" || next === "windows" || next === "linux") {
        handle.setPlatform(next)
        syncTabs(next)
      }
    })
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void bootShowcase() }, { once: true })
} else {
  void bootShowcase()
}
