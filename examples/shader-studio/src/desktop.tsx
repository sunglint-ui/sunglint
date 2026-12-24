/** @jsxImportSource @sunglint/ui */
import { Window, type DesktopApplication } from "@sunglint/native/app"
import { darkTheme, lightTheme } from "@sunglint/tailwind"
import { ShaderStudioApp } from "./app"

export default {
  name: "Sunglint Shader Studio",
  storageId: "sunglint-shader-studio-example",
  mainWindow: "main",
  createView() {
    return (
      <Window
        id="main"
        title="Sunglint Shader Studio"
        size={{ width: 1080, height: 680 }}
        frameless
        titleBarHeight={44}
        themes={{ light: lightTheme, dark: darkTheme }}
      >
        <ShaderStudioApp defaultTab="compute" />
      </Window>
    )
  },
} satisfies DesktopApplication
