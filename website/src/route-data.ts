import { defineRouteMiddleware } from "@astrojs/starlight/route-data"
import { dedupeTitleEntry, type TocEntry } from "./lib/toc.ts"

export const onRequest = defineRouteMiddleware(context => {
  // Starlight's `App.Locals` augmentation only resolves inside Astro's own type graph, not under plain `tsc`.
  const { toc } = (context.locals as unknown as { starlightRoute: { toc?: { items: TocEntry[] } } }).starlightRoute
  if (toc) toc.items = dedupeTitleEntry(toc.items)
})
