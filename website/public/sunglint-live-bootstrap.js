let loaded = false

function currentTheme() {
  const attr = document.documentElement.dataset.theme
  if (attr === "light" || attr === "dark") return attr
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark"
}

function syncThemes() {
  const theme = currentTheme()
  for (const el of document.querySelectorAll("sunglint-live")) {
    if (el.getAttribute("theme") !== theme) el.setAttribute("theme", theme)
    if (!el.hasAttribute("surface")) el.setAttribute("surface", "minimal")
  }
}

function wireTabGroups() {
  for (const container of document.querySelectorAll(".sunglint-live-tabs")) {
    if (container.dataset.wired === "true") continue
    container.dataset.wired = "true"
    const live = container.querySelector("sunglint-live")
    if (!live) continue

    const tabs = Array.from(container.querySelectorAll(".sunglint-live-tab"))
    const sourceBadge = container.querySelector(".sunglint-live-source")
    const initialScript = live.querySelector('script[type="text/sunglint-tsx"]')
    const entries = [
      {
        code: initialScript?.textContent?.trim() ?? "",
        title: live.getAttribute("title") ?? tabs[0]?.textContent?.trim() ?? "Live Preview",
        padding: live.getAttribute("padding"),
        height: live.getAttribute("height"),
        sourceUrl: sourceBadge?.getAttribute("href") ?? null,
        sourceName: sourceBadge?.textContent?.trim() ?? null,
      },
    ]

    for (const tpl of container.querySelectorAll("template[data-live-tab]")) {
      const idx = Number(tpl.getAttribute("data-live-tab"))
      const script = tpl.content.querySelector('script[type="text/sunglint-tsx"]')
      entries[idx] = {
        code: script?.textContent?.trim() ?? "",
        title: tpl.getAttribute("data-title") ?? tabs[idx]?.textContent?.trim() ?? "Live Preview",
        padding: tpl.getAttribute("data-padding"),
        height: tpl.getAttribute("data-height"),
        sourceUrl: tpl.getAttribute("data-source-url"),
        sourceName: tpl.getAttribute("data-source-name"),
      }
    }

    const selectTab = idx => {
      if (!Number.isInteger(idx) || idx === activeIndex || !entries[idx]) return
      if (typeof live.code === "string") entries[activeIndex].code = live.code
      activeIndex = idx
      for (let i = 0; i < tabs.length; i++) {
        tabs[i].setAttribute("aria-selected", i === idx ? "true" : "false")
      }
      const target = entries[idx]
      if (target.title) live.setAttribute("title", target.title)
      if (target.padding !== null && target.padding !== undefined) live.setAttribute("padding", target.padding)
      if (target.height) live.setAttribute("height", target.height)
      if (sourceBadge && target.sourceUrl) {
        sourceBadge.setAttribute("href", target.sourceUrl)
        sourceBadge.textContent = `${target.sourceName ?? "Source"} ↗`
        sourceBadge.hidden = false
      } else if (sourceBadge && !target.sourceUrl) {
        sourceBadge.hidden = true
      }
      live.code = target.code
    }

    let activeIndex = 0
    for (const btn of tabs) {
      btn.addEventListener("click", () => {
        selectTab(Number(btn.getAttribute("data-tab-index")))
      })
    }

    const tabbar = container.querySelector(".sunglint-live-tabbar")
    tabbar?.addEventListener("sunglint:tab-change", event => {
      const idx = Number(event?.detail?.index)
      if (Number.isInteger(idx)) selectTab(idx)
    })
  }
}

async function boot() {
  const elements = document.querySelectorAll("sunglint-live")
  if (elements.length === 0) return
  syncThemes()
  if (!loaded) {
    loaded = true
    const mod = await import("./sdk/sunglint-live.js")
    mod.registerSunglintLiveElement()
  }
  wireTabGroups()
}

const themeObserver = new MutationObserver(syncThemes)
themeObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
})

document.addEventListener("astro:page-load", () => {
  void boot()
})

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void boot() }, { once: true })
} else {
  void boot()
}
