/** The package manager that started this process, or "" if none did. `npx` reports "npm", and `bunx` reports "bun". */
export function packageManager(userAgent = process.env.npm_config_user_agent) {
  return userAgent?.split("/")[0] ?? ""
}

/**
 * Where a `dev` or `build` command runs. Bun is the default, although the shebang starts the CLI with Node.js even
 * under `bun run`. A desktop command needs Bun. A Web command stays on Node.js if npm, pnpm or yarn started it, or if
 * Bun is not installed.
 *
 * @returns {"here" | "bun" | "bun-if-installed"}
 */
export function commandRuntime({ target, runsOnBun, manager }) {
  if (runsOnBun) return "here"
  if (target !== "web") return "bun"
  return manager && manager !== "bun" ? "here" : "bun-if-installed"
}
