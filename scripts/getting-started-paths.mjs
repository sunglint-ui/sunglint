// The contract between `docs/getting-started/_examples/*.sh` and CI.
export const GETTING_STARTED_PATHS = {
  "dev-node": {},
  "dev-bun": {},
  "ship-desktop": { requires: "dev-bun", product: true },
}

const create = /^(?:npm create sunglint@latest|bun create sunglint) ([A-Za-z0-9._-]+)$/

export function parseScript(source) {
  return source.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#")).map(line => {
    const created = line.match(create)
    if (created) return { kind: "create", line, directory: created[1] }
    if (/\bcreate\b/.test(line)) throw new Error(`Unrecognized create command: "${line}".`)
    if (line.startsWith("cd ")) return { kind: "cd", line, directory: line.slice(3) }
    if (/^(npm|bun) run dev$/.test(line)) return { kind: "serve", line }
    return { kind: "exec", line }
  })
}
