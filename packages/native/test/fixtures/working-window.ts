// The app in failing-window.ts, once its author has fixed it.
import { writeFileSync } from "node:fs"
import { Rect } from "@sunglint/ui"
import { createComponent } from "@sunglint/ui/host"
import { Window, type DesktopApplication } from "../../src/app"
import { definition } from "./failing-window"

const fixed: DesktopApplication = {
  ...definition,
  createView: () => createComponent(Window, {
    id: "main",
    onOpened: () => writeFileSync(`${process.env.SUNGLINT_QUIT_DIRECTORY}/opened-again`, ""),
    get children() { return createComponent(Rect, { width: 50, height: 50 }) },
  }),
}

export default { desktop: async () => ({ default: fixed }) }
