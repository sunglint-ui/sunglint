import { fileURLToPath } from "node:url"

if (process.versions.bun) {
  await import("./prepare-hal-shaders.ts")
} else {
  const { runnerImport } = await import("vite")
  const entry = fileURLToPath(new URL("./prepare-hal-shaders.ts", import.meta.url))
  // A source checkout contains TS modules and the user's shader manifest may import more of them.
  await runnerImport(entry, { environments: { inline: { resolve: { noExternal: [/^@sunglint\//] } } } })
}
