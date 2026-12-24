import { expect, test } from "bun:test"
import { commandRuntime, packageManager } from "../src/command-runtime.mjs"

const agents = [undefined, "", "bun/1.4.4 npm/? node/v26.3.0 darwin arm64", "npm/11.19.1 node/v26.10.0 darwin arm64", "pnpm/10.0.0", "yarn/1.22.22"]
const targets = ["web", "macos", "windows", "linux", "desktop"]

test("every start resolves to a runtime that can run the command, and ends there", () => {
  for (const target of targets) for (const runsOnBun of [false, true]) for (const agent of agents) {
    const manager = packageManager(agent ?? "")
    const runtime = commandRuntime({ target, runsOnBun, manager })
    // The copy that Bun starts stays in Bun, so the CLI cannot start itself for ever.
    if (runsOnBun) expect(runtime).toBe("here")
    // A desktop command never runs on Node.js.
    else if (target !== "web") expect(runtime).toBe("bun")
    // Only a Web command that another package manager started prefers Node.js.
    else expect(runtime).toBe(["npm", "pnpm", "yarn"].includes(manager) ? "here" : "bun-if-installed")
  }
})

test("bun run and npm run start a script on Node.js, and the package manager tells them apart", () => {
  expect(packageManager("bun/1.4.4 npm/? node/v26.3.0 darwin arm64")).toBe("bun")
  expect(packageManager("npm/11.19.1 node/v26.10.0 darwin arm64 workspaces/false")).toBe("npm")
})
