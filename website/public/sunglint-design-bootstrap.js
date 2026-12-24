let teardownDesign = null

async function bootDesign() {
  const mod = await import("./sdk/sunglint-design.js")
  teardownDesign = mod.initWebsiteDesignShell()
}

document.addEventListener("astro:page-load", () => {
  void bootDesign()
})

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void bootDesign() }, { once: true })
} else {
  void bootDesign()
}
