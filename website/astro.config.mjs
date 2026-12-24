import { defineConfig } from "astro/config"
import starlight from "@astrojs/starlight"
import { remarkSunglintLive } from "./src/plugins/remark-sunglint-live.ts"
import { remarkApiDocs } from "./src/plugins/remark-api-docs.ts"
import { remarkBasePath } from "./src/plugins/remark-base-path.ts"
import { getStarlightSidebar } from "./src/lib/docs-tree.ts"
import { BASE, REPO_URL, SITE_URL } from "./src/lib/site-meta.ts"

export default defineConfig({
  site: new URL(SITE_URL).origin,
  base: BASE || "/",
  markdown: {
    remarkPlugins: [remarkSunglintLive, remarkApiDocs, remarkBasePath],
  },
  integrations: [
    starlight({
      title: "Sunglint",
      description: "GPU-rendered UI for Web and Desktop with Setup-once TSX and Tailwind CSS v4.",
      favicon: "/favicon.svg",
      routeMiddleware: "./src/route-data.ts",
      customCss: ["./src/styles/tokens.css", "./src/styles/custom.css"],
      components: {
        Header: "./src/components/Header.astro",
        ThemeSelect: "./src/components/ThemeToggle.astro",
        TableOfContents: "./src/components/TableOfContents.astro",
      },
      head: [
        {
          tag: "link",
          attrs: { rel: "icon", href: `${BASE}/favicon.ico`, sizes: "48x48" },
        },
        {
          tag: "link",
          attrs: { rel: "apple-touch-icon", href: `${BASE}/apple-touch-icon.png` },
        },
        {
          tag: "meta",
          attrs: { property: "og:image", content: `${SITE_URL}/social-card.png` },
        },
        {
          tag: "script",
          attrs: { type: "module", src: `${BASE}/sunglint-design-bootstrap.js` },
        },
        {
          tag: "script",
          attrs: { type: "module", src: `${BASE}/sunglint-live-bootstrap.js` },
        },
        {
          tag: "link",
          attrs: { rel: "alternate", type: "text/plain", title: "LLMs.txt", href: `${BASE}/llms.txt` },
        },
      ],
      social: [
        { icon: "github", label: "GitHub", href: REPO_URL },
      ],
      sidebar: getStarlightSidebar(),
    }),
  ],
})
