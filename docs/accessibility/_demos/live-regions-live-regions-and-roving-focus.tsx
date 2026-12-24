import { Col, Row, Text, createRovingFocus, createSignal, useAnnouncer } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const TABS = [
  { id: "general", label: "General", summary: "Workspace theme, startup behavior, and language." },
  { id: "shortcuts", label: "Shortcuts", summary: "Keyboard bindings and global command palette." },
  { id: "privacy", label: "Privacy", summary: "Telemetry preferences and local storage controls." },
  { id: "beta", label: "Beta", disabled: true, summary: "Disabled tab — skipped automatically by Arrow keys." },
  { id: "about", label: "About", summary: "Version 0.1 · WebGPU + Native GPU runtime." },
]

export default function LiveRegionRovingFocusDemo() {
  const announce = useAnnouncer()
  const [selected, setSelected] = createSignal(TABS[0].id)
  const [log, setLog] = createSignal<readonly string[]>(["Ready — focus a tab and press ← / → / Home / End."])

  const pushAnnouncement = (message: string, politeness: "polite" | "assertive" = "polite") => {
    announce(message, politeness)
    setLog(prev => [`[${politeness}] ${message}`, ...prev].slice(0, 3))
  }

  const roving = createRovingFocus({
    orientation: "horizontal",
    loop: true,
    initialActiveId: TABS[0].id,
    onActiveChange(id) {
      setSelected(id)
      const tab = TABS.find(item => item.id === id)
      if (tab) pushAnnouncement(`Selected ${tab.label} tab`)
    },
  })

  const currentTab = () => TABS.find(tab => tab.id === selected()) ?? TABS[0]

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-2">
        <Text text="Composite Toolbar (Single Tab Stop)" class="text-sm font-semibold text-text" />
        <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
          <Text text="← → Home End" class="text-xs font-medium font-mono leading-none text-text" />
        </Row>
      </Row>

      <Row class="gap-1.5 flex-wrap">
        {TABS.map(tab => {
          const item = roving.item({
            id: tab.id,
            disabled: tab.disabled,
            onKeyDown(event) {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                setSelected(tab.id)
                pushAnnouncement(`Activated ${tab.label} tab`)
              }
            },
          })
          return (
            <Row
              {...item.props}
              onClick={() => {
                if (!tab.disabled) item.focus()
              }}
              accessibility={() => ({
                role: "tab",
                label: tab.label,
                selected: selected() === tab.id,
                disabled: tab.disabled,
                onPress: () => {
                  if (!tab.disabled) item.focus()
                },
              })}
              class="px-3 py-1.5 rounded-lg cursor-pointer focus-visible:ring-2 focus-visible:ring-focus-ring"
              classList={{
                "bg-panel/40 border border-border opacity-50 cursor-default": Boolean(tab.disabled),
                "bg-accent border border-accent": !tab.disabled && selected() === tab.id,
                "bg-panel border border-border": !tab.disabled && selected() !== tab.id,
              }}
            >
              <Text
                text={tab.label}
                accessibility={false}
                class="text-xs font-medium"
                classList={{
                  "text-white": selected() === tab.id,
                  "text-text": selected() !== tab.id,
                }}
              />
            </Row>
          )
        })}
      </Row>

      <Col
        accessibility={() => ({
          role: "text",
          label: `${currentTab().label}: ${currentTab().summary}`,
          liveRegion: "polite",
        })}
        class="p-3 gap-1 rounded-lg bg-panel border border-border"
      >
        <Text text={currentTab().label} accessibility={false} class="text-xs font-semibold text-text" />
        <Text text={currentTab().summary} accessibility={false} class="text-xs text-muted-text" />
      </Col>

      <Row class="items-center gap-2">
        <Button size="sm" variant="secondary" onPress={() => pushAnnouncement("Settings synced to disk", "polite")}>Announce Polite</Button>
        <Button size="sm" variant="outline" onPress={() => pushAnnouncement("Connection lost — retrying", "assertive")}>Announce Assertive</Button>
      </Row>

      <Col class="gap-0.5">
        {() => log().map(entry => (
          <Text text={entry} accessibility={false} class="text-xs font-mono text-muted-text" />
        ))}
      </Col>
    </Col>
  )
}
