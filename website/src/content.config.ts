import { defineCollection } from "astro:content"
import { glob } from "astro/loaders"
import { docsSchema } from "@astrojs/starlight/schema"

export const collections = {
  docs: defineCollection({
    loader: glob({
      base: "../docs",
      pattern: "**/[^_]*.{md,mdx}",
      generateId: ({ entry }) => {
        const slug = entry
          .replace(/(?:^|\/)index\.(md|mdx)$/, "")
          .replace(/\.(md|mdx)$/, "")
        return slug ? `docs/${slug}` : "docs"
      },
    }),
    schema: docsSchema(),
  }),
}
