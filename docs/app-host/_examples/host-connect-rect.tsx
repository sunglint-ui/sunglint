import { Rect, type ViewConnection, type ViewHost } from "@sunglint/ui"

export function CustomHostRect() {
  return (
    <Rect
      width={180}
      height={36}
      connect={(host: ViewHost): ViewConnection => {
        const focusConn = host.registerFocus({
          setFocused() {},
          onKeyDown(event) {
            if (event.key === "Escape") focusConn.blur()
          },
        })
        return {
          dispose() {
            focusConn.dispose()
          },
        }
      }}
      class="rounded-lg bg-panel border border-border"
    />
  )
}
