import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { colorSource, tailwindThemeCss } from "../scripts/generate-colors"

test("the colour table in @sunglint/tailwind matches the installed tailwindcss", () => {
  const generated = readFileSync(new URL("../src/theme/colors.ts", import.meta.url), "utf8")
  // If this fails after a tailwindcss upgrade, run `bun packages/tailwind/scripts/generate-colors.ts`.
  expect(colorSource(tailwindThemeCss())).toBe(generated)
})
