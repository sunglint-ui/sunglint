import { Col, Text, signal } from "@sunglint/ui"
import { Button } from "@sunglint/components"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { mount } from "@sunglint/web"

function App(props: { onToggleTheme: () => void }) {
  return (
    <Col class="p-6 gap-3 bg-background">
      <Text text="Sunglint Web App" class="text-base font-semibold text-text" />
      <Button onPress={props.onToggleTheme}>Toggle Theme</Button>
    </Col>
  )
}

export async function mountFullPageApp(canvas: HTMLCanvasElement) {
  const theme = signal(darkTheme)

  const view = await mount(
    canvas,
    () => (
      <App
        onToggleTheme={() => {
          theme.set(theme.get() === darkTheme ? lightTheme : darkTheme)
        }}
      />
    ),
    {
      backend: "auto",
      webgl2: () => import("@sunglint/web/webgl2-shaders").then(module => module.default),
      overlayOutpaint: true,
      theme,
      onFrame(_stats) {
        // Optional per-frame GPU/layout telemetry
      },
    },
  )

  return view
}
