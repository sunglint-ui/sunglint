import { Col, Row, Text, createContext, createStore, useContext, useStore } from "@sunglint/ui"
import { Button } from "@sunglint/components"

interface AppState {
  readonly role: "viewer" | "editor" | "admin"
  readonly notifications: number
}

const AppStoreContext = createContext(createStore<AppState>({ role: "editor", notifications: 2 }))

function StatusPill() {
  const store = useContext(AppStoreContext)
  const role = useStore(store, s => s.role)
  const unread = useStore(store, "notifications")

  return (
    <Row class="items-center gap-2">
      <Row class="h-6 px-2.5 items-center rounded-full bg-panel border border-border">
        <Text text={`Role: ${role()}`} class="text-xs font-medium text-text" />
      </Row>
      <Row
        class="h-6 px-2.5 items-center rounded-full"
        classList={{
          "bg-accent": unread() > 0,
          "border border-control-border": unread() === 0,
        }}
      >
        <Text
          text={`${unread()} unread`}
          class="text-xs font-medium"
          classList={{ "text-on-accent": unread() > 0, "text-text": unread() === 0 }}
        />
      </Row>
    </Row>
  )
}

export default function ContextStoreDemo() {
  const store = createStore<AppState>({ role: "editor", notifications: 2 })

  return (
    <AppStoreContext.Provider value={store}>
      <Col maxWidth={420} class="p-4 gap-3 rounded-xl bg-surface border border-border">
        <Text text="Deep children subscribe only to their selected slice:" class="text-xs text-muted-text" />
        <StatusPill />
        <Row class="items-center gap-2">
          <Button size="sm" variant="outline" onPress={() => store.setState(s => ({ role: s.role === "admin" ? "editor" : "admin" }))}>Toggle Role</Button>
          <Button size="sm" variant="outline" onPress={() => store.setState(s => ({ notifications: s.notifications + 1 }))}>+1 Notification</Button>
          <Button size="sm" variant="ghost" onPress={() => store.setState({ notifications: 0 })}>Clear</Button>
        </Row>
      </Col>
    </AppStoreContext.Provider>
  )
}
