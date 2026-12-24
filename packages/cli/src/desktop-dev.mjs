import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { prepareMacOSDevHost } from "./macos-bundle.mjs"
import { ensureLlvmMingw, nativePlan, pluginToolchainKey, prepareBindings, prepareNative } from "./native-build.mjs"
import { pluginPlan, preparePlugins } from "./plugins.mjs"
import { applicationIdentifier, buildApplication, copyDesktopBundle, desktopBundle, desktopViteOptions } from "./project.mjs"
import { start } from "./process.mjs"

function send(process, action, application) {
  const file = join(process.control, "request.json")
  const revision = ++process.revision
  writeFileSync(file + ".tmp", JSON.stringify({ revision, action, application }))
  renameSync(file + ".tmp", file)
  return revision
}

async function reply(process, revision) {
  const deadline = Date.now() + 10_000
  const file = join(process.control, "reply.json")
  while (!process.result && !process.stopping && Date.now() < deadline) {
    try {
      const message = JSON.parse(readFileSync(file, "utf8"))
      if (message.revision === revision) return message
    } catch (error) {
      if (error.code !== "ENOENT") throw error
    }
    await delay(75)
  }
  if (!process.result && !process.stopping) throw new Error("The desktop UI Worker did not acknowledge the update.")
}

async function stop(process) {
  if (process.result) return
  if (!process.stopping) {
    process.stopping = true
    try { send(process, "quit") } catch (error) { console.error(error.message) }
  }
  await Promise.race([process.exited, delay(3000, undefined, { ref: false })])
  if (process.result) return
  process.child.kill()
  await Promise.race([process.exited, delay(1000, undefined, { ref: false })])
  if (!process.result) process.child.kill("SIGKILL")
  await process.exited
}

export async function developDesktop(project, platform, arch, appArgs) {
  const devRoot = join(project.root, ".sunglint")
  mkdirSync(devRoot, { recursive: true })
  const session = mkdtempSync(join(devRoot, "dev-"))
  const output = join(session, "vite")
  const abort = new AbortController()
  let finish
  const finished = new Promise(resolve => { finish = resolve })
  let closing = false
  let current
  let watcher
  let initialBundle
  const publicAssets = new Set()
  const vite = desktopViteOptions(project, "native-dev", output, file => publicAssets.add(file))

  function shutdown(status = 0) {
    if (closing) return
    closing = true
    abort.abort()
    finish(status)
  }

  async function launch(runtime, builtPlugins, application, content) {
    const control = join(session, "control")
    const native = join(session, "native")
    mkdirSync(control, { recursive: true })
    rmSync(native, { recursive: true, force: true })
    cpSync(join(runtime, "native"), native, { recursive: true })
    for (const plugin of builtPlugins) cpSync(plugin.path, join(native, plugin.filename))
    const launcher = pathToFileURL(join(project.native, "src", "development.ts")).href
    const entry = join(session, "main.js")
    const appInfo = {
      name: project.name,
      executable: project.executable,
      version: project.version,
      platform,
      arch,
      plugins: builtPlugins.map(plugin => plugin.name),
      ...(project.updater ? { updater: project.updater } : {}),
      ...(platform === "linux" ? { identifier: applicationIdentifier(project, true), icon: project.icon?.linux } : {}),
    }
    writeFileSync(entry,
      `import { runDevelopmentApplication } from ${JSON.stringify(launcher)}\n` +
      `await runDevelopmentApplication(import.meta.url, ${JSON.stringify({ application, native, control, appInfo })})\n`)
    const executable = platform === "macos"
      ? await prepareMacOSDevHost(session, project, process.execPath) : "bun"
    const host = start(executable, [entry, ...appArgs], { cwd: project.root, detached: platform === "macos" })
    const launched = { ...host, control, content, revision: 0 }
    current = launched
    void launched.exited.then(result => {
      launched.result = result
      if (launched.stopping || closing) return
      if (result.code !== 0) console.error(`[sunglint] Desktop exited with ${result.error?.message ?? result.signal ?? result.code}.`)
      shutdown(result.code ?? 1)
    })
    try {
      const ready = await reply(launched, 0)
      if (ready?.status === "ready") console.log(`[sunglint] Desktop ready (PID ${launched.child.pid}).`)
    } catch (error) {
      if (current === launched) current = undefined
      await stop(launched)
      throw error
    }
  }

  const onInterrupt = () => shutdown(130)
  const onTerminate = () => shutdown(143)
  process.once("SIGINT", onInterrupt)
  process.once("SIGTERM", onTerminate)
  try {
    const plan = nativePlan(project, platform, arch)
    const plugins = pluginPlan(project, platform, arch, pluginToolchainKey(platform))
    await prepareBindings(project, plan)
    if (closing) return await finished
    watcher = await buildApplication({
      ...vite,
      plugins: [{
        name: "sunglint-desktop-dev",
        buildStart() { publicAssets.clear() },
        async writeBundle(_, outputBundle) {
          if (closing) return
          const bundle = desktopBundle(output, outputBundle, publicAssets)
          const process = current
          if (process?.content === bundle.content) return
          const generation = mkdtempSync(join(session, "app-"))
          let keepGeneration = false
          try {
            copyDesktopBundle(bundle, generation, initialBundle)
            const application = join(generation, "main.js")
            if (process) {
              const revision = send(process, "reload", application)
              const result = await reply(process, revision)
              if (result?.status === "error") throw new Error(result.message)
              if (result?.status === "updated") {
                keepGeneration = true
                process.content = bundle.content
                console.log(`[sunglint] Reloaded desktop JavaScript (PID ${process.child.pid}).`)
              }
              return
            }
            const runtime = await prepareNative(project, plan, abort.signal)
            const builtPlugins = await preparePlugins(project, plugins, {
              signal: abort.signal,
              ensureLlvmMingw: () => ensureLlvmMingw(project, abort.signal),
            })
            if (closing) return
            initialBundle = { root: generation, assets: bundle.assets }
            await launch(runtime, builtPlugins, application, bundle.content)
            keepGeneration = true
          } finally {
            if (!keepGeneration) {
              if (initialBundle?.root === generation) initialBundle = undefined
              rmSync(generation, { recursive: true, force: true })
            }
          }
        },
      }],
      build: { ...vite.build, watch: { buildDelay: 60 } },
    })
    watcher.on("event", event => {
      if (event.code === "BUNDLE_END") void event.result.close()
      if (event.code === "ERROR" && !closing) {
        console.error(event.error)
        if (current) console.error("[sunglint] Keeping the running desktop application.")
      }
    })
    return await finished
  } finally {
    closing = true
    abort.abort()
    if (current) await stop(current)
    await watcher?.close()
    process.removeListener("SIGINT", onInterrupt)
    process.removeListener("SIGTERM", onTerminate)
    rmSync(session, { recursive: true, force: true })
  }
}
