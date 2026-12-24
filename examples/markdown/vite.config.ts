import { defineConfig } from "vite"
import { sunglintApplications } from "@sunglint/ui/vite"
import { sunglintTailwind } from "@sunglint/tailwind/vite"

export default defineConfig({
  plugins: [sunglintTailwind(), sunglintApplications()],
})
