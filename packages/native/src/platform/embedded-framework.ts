import * as ui from "@sunglint/ui"
import * as application from "@sunglint/ui/application"
import * as compilerRuntime from "@sunglint/ui/compiler-runtime"
import * as uiHost from "@sunglint/ui/host"
import * as vectorMesh from "@sunglint/ui/host/vector-mesh"
import * as tailwind from "@sunglint/tailwind"
import * as themeColors from "@sunglint/tailwind/colors"
import * as themeRoles from "@sunglint/tailwind/roles"
import * as tailwindRuntime from "@sunglint/tailwind/runtime"
import * as nativeApp from "../app"
import * as audio from "../audio"
import * as d3d12 from "../d3d12"
import * as metal from "../metal"
import * as nativePlugin from "../plugin"
import * as updater from "../updater"
import * as vulkan from "../vulkan"

export { runDesktopApplication } from "../app"

declare const Bun: {
  plugin(options: {
    name: string
    setup(builder: {
      module(id: string, load: () => { loader: "object"; exports: Record<string, unknown> }): void
    }): void
  }): void
}

export function registerEmbeddedFramework(): void {
  // The packaged main thread and UI Worker each install their own module registry.
  Bun.plugin({
    name: "sunglint embedded framework",
    setup(builder) {
      for (const [id, exports] of Object.entries({
        "@sunglint/ui": ui,
        "@sunglint/ui/application": application,
        "@sunglint/ui/compiler-runtime": compilerRuntime,
        "@sunglint/ui/host": uiHost,
        "@sunglint/ui/host/vector-mesh": vectorMesh,
        "@sunglint/tailwind": tailwind,
        "@sunglint/tailwind/colors": themeColors,
        "@sunglint/tailwind/roles": themeRoles,
        "@sunglint/tailwind/runtime": tailwindRuntime,
        "@sunglint/native/app": nativeApp,
        "@sunglint/native/audio": audio,
        "@sunglint/native/d3d12": d3d12,
        "@sunglint/native/metal": metal,
        "@sunglint/native/plugin": nativePlugin,
        "@sunglint/native/updater": updater,
        "@sunglint/native/vulkan": vulkan,
      })) builder.module(id, () => ({ loader: "object", exports }))
    },
  })
}
