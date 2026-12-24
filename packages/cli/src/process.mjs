import { spawn } from "node:child_process"

export function start(command, args, options = {}) {
  const child = spawn(command, args, { stdio: "inherit", ...options })
  const exited = new Promise(resolve => {
    let error
    child.once("error", cause => { error = cause })
    child.once("close", (code, signal) => resolve({ code, signal, error }))
  })
  return { child, exited }
}

export async function run(command, args, options) {
  const { child, exited } = start(command, args, options)
  let output = ""
  child.stdout?.setEncoding("utf8").on("data", chunk => { output += chunk })
  const result = await exited
  if (result.error) throw new Error(`Could not start ${command}.`, { cause: result.error })
  if (result.code !== 0) throw new Error(`${command} failed with ${result.signal ?? `status ${result.code}`}.`)
  return output
}
