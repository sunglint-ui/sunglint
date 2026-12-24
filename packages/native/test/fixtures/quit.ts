// An app without windows that quits by itself. Each argument adds one thing that could stop the process from ending.
import { writeFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { isMainThread } from "node:worker_threads"
import { runNativeApp } from "../../src/app"

const has = (flag: string) => process.argv.includes(flag)
const file = (name: string) => `${process.env.SUNGLINT_QUIT_DIRECTORY}/${name}`

// The main thread imports this module too, so it holds its own timer.
if (has("module-timer")) setInterval(() => {}, 1000)

await runNativeApp(import.meta.url, {
  name: "sunglint quit test",
  storageId: process.env.SUNGLINT_QUIT_DIRECTORY,
  singleInstance: has("single-instance"),
  async onWillQuit() {
    // Longer than the grace period, which must not start before this ends.
    if (has("slow-quit")) await Bun.sleep(1500)
    writeFileSync(file("will-quit"), "")
  },
}, app => {
  if (has("timer")) setInterval(() => {}, 1000)
  if (has("socket")) createServer().listen(0, "127.0.0.1")
  if (has("exit-code")) process.exitCode = 5
  if (has("setup-error")) throw new Error("setup failed")
  void app.quit({ force: true }).then(() => {
    if (has("write")) void writeFile(file("large"), Buffer.alloc(64 * 1024 * 1024, 1))
    if (has("late-error")) setTimeout(() => { throw new Error("late failure") }, 100)
  })
})

if (isMainThread) writeFileSync(file("main-returned"), "")
