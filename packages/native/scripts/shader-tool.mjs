import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const workspaceRoot = fileURLToPath(new URL("../../..", import.meta.url))
export const shaderBuildDirectory = fileURLToPath(new URL("../../../dist/.native-build/", import.meta.url))

export function runShaderTool(input, args, label, build = shaderBuildDirectory) {
  const result = spawnSync("cargo", [
    "run", "--locked", "--quiet", "--manifest-path", join(workspaceRoot, "Cargo.toml"), "--package", "sunglint-metal-shader", "--", ...args,
  ], {
    cwd: workspaceRoot, env: { ...process.env, CARGO_TARGET_DIR: join(build, "rust-target") },
    input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
  })
  if (result.status !== 0) throw new Error(`Could not build shader "${label}".`, { cause: result.error })
  return result.stdout
}
