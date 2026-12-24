// Runs failing-window.ts, the way a built app does or, with "development" as an argument, the way `sunglint dev` does.
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { runDesktopApplication } from "../../src/app"
import { runDevelopmentApplication } from "../../src/development"
import { nativePlatform, resolveAddonPath } from "../../src/gpu/addon"
import applications from "./failing-window"

if (process.argv.includes("development")) {
  await runDevelopmentApplication(import.meta.url, {
    application: fileURLToPath(new URL("./failing-window.ts", import.meta.url)),
    native: dirname(resolveAddonPath(`${nativePlatform()}.node`)),
    control: process.env.SUNGLINT_QUIT_DIRECTORY!,
  })
} else await runDesktopApplication(applications, import.meta.url)
