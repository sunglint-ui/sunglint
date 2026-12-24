import { afterAll, beforeAll, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { setDevelopmentAddonDirectory } from "../src/gpu/addon"
import {
  hasNativePlugin,
  loadNativePlugin,
  SUNGLINT_PLUGIN_ABI_VERSION,
  pluginFilename,
  validatePluginExports,
  type PluginBudgetViolation,
} from "../src/plugin"
// @ts-expect-error CLI internals are plain ESM .mjs modules.
import { nativePlan, pluginToolchainKey } from "../../cli/src/native-build.mjs"
// @ts-expect-error CLI internals are plain ESM .mjs modules.
import { pluginPlan, preparePlugins } from "../../cli/src/plugins.mjs"
// @ts-expect-error CLI internals are plain ESM .mjs modules.
import { projectAt, withNative } from "../../cli/src/project.mjs"

interface EchoPlugin extends Record<string, unknown> {
  __sunglintPluginAbi: number
  __sunglintPluginAffinity: string
  add(a: number, b: number): number
  echoBytes(input: Uint8Array): Uint8Array
  streamAsync(onEvent: (event: { kind: string; seq: number; data: Uint8Array }) => void): void
  streamRaiiDrop(onEvent: (event: { kind: string; seq: number; data: Uint8Array }) => void): void
  streamBurstCoalesce(onEvent: (event: { kind: string; seq: number; data: Uint8Array }) => void): number
  slowSync(): number
}

const nativePkgDir = realpathSync(fileURLToPath(new URL("..", import.meta.url)))
const uiPkgDir = realpathSync(join(nativePkgDir, "..", "ui"))
const pluginSdkDir = join(nativePkgDir, "crates", "plugin-sdk")
const rootCargoLock = join(nativePkgDir, "..", "..", "Cargo.lock")

let rootDir: string
let projectDir: string
let pluginSrcPath: string

beforeAll(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), "sunglint-plugin-test-")))
  projectDir = join(rootDir, "sample-app")
  const pluginDir = join(projectDir, "native", "echo")
  mkdirSync(join(pluginDir, "src"), { recursive: true })
  mkdirSync(join(projectDir, "node_modules", "@sunglint"), { recursive: true })
  mkdirSync(join(projectDir, "node_modules", "dep-plugin", "native", "win-only", "src"), { recursive: true })
  symlinkSync(nativePkgDir, join(projectDir, "node_modules", "@sunglint", "native"), "dir")
  symlinkSync(uiPkgDir, join(projectDir, "node_modules", "@sunglint", "ui"), "dir")

  // Share the workspace Cargo.lock so offline/sandboxed builds need zero network access.
  cpSync(rootCargoLock, join(pluginDir, "Cargo.lock"))

  writeFileSync(join(pluginDir, "Cargo.toml"), `
[package]
name = "sample-echo-plugin"
version = "0.1.0"
edition = "2024"

[lib]
crate-type = ["cdylib"]

[dependencies]
sunglint-plugin-sdk = { path = ${JSON.stringify(pluginSdkDir)} }
`)

  pluginSrcPath = join(pluginDir, "src", "lib.rs")
  writeFileSync(pluginSrcPath, `
use std::thread;
use std::time::Duration;
use sunglint_plugin_sdk::{Call, OverflowPolicy, Result, ThreadsafeCallback, bytes, export_plugin, i32 as js_i32, js::Object, u32 as js_u32, undefined};
use sunglint_plugin_sdk::napi_sys::{napi_callback_info, napi_env, napi_value};

unsafe extern "C" fn add(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<2>::dispatch(env, info, |call| {
        let a = call.i32(0)?;
        let b = call.i32(1)?;
        js_i32(call.env, a + b)
    })
}

unsafe extern "C" fn echo_bytes(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let data = call.bytes(0)?;
        let reversed: Vec<u8> = data.iter().copied().rev().collect();
        bytes(call.env, &reversed)
    })
}

struct StreamChunk {
    seq: u32,
    bytes: Vec<u8>,
}

fn marshal_chunk(env: napi_env, chunk: StreamChunk) -> Result<napi_value> {
    let obj = Object::new(env)?;
    obj.string(c"kind", "data")?;
    obj.u32(c"seq", chunk.seq)?;
    obj.bytes(c"data", &chunk.bytes)?;
    Ok(obj.handle)
}

unsafe extern "C" fn stream_async(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let tsfn = ThreadsafeCallback::new(call.env, call.args[0], c"echo-stream", marshal_chunk)?;
        thread::spawn(move || {
            for seq in 1..=3u32 {
                let _ = tsfn.send(StreamChunk {
                    seq,
                    bytes: format!("chunk-{seq}").into_bytes(),
                });
            }
            tsfn.close();
        });
        undefined(call.env)
    })
}

unsafe extern "C" fn stream_raii_drop(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let tsfn = ThreadsafeCallback::new(call.env, call.args[0], c"echo-raii", marshal_chunk)?;
        thread::spawn(move || {
            for seq in 1..=3u32 {
                let _ = tsfn.send(StreamChunk {
                    seq,
                    bytes: format!("raii-{seq}").into_bytes(),
                });
            }
            // Deliberately do NOT call tsfn.close(): Drop on CallbackHandle must close & release TSFN!
        });
        undefined(call.env)
    })
}

unsafe extern "C" fn stream_burst_coalesce(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<1>::dispatch(env, info, |call| {
        let tsfn = ThreadsafeCallback::new_bounded(
            call.env,
            call.args[0],
            c"echo-coalesce",
            4,
            OverflowPolicy::Coalesce,
            marshal_chunk,
        )?;
        for seq in 1..=64u32 {
            let _ = tsfn.send(StreamChunk {
                seq,
                bytes: format!("b-{seq}").into_bytes(),
            });
        }
        let dropped = tsfn.dropped_count() as u32;
        // Let Drop release the TSFN while preserving the 4 queued items for delivery.
        drop(tsfn);
        js_u32(call.env, dropped)
    })
}

unsafe extern "C" fn slow_sync(env: napi_env, info: napi_callback_info) -> napi_value {
    Call::<0>::dispatch(env, info, |call| {
        thread::sleep(Duration::from_millis(6));
        js_i32(call.env, 1)
    })
}

export_plugin! {
    "add" => add,
    "echoBytes" => echo_bytes,
    "streamAsync" => stream_async,
    "streamRaiiDrop" => stream_raii_drop,
    "streamBurstCoalesce" => stream_burst_coalesce,
    "slowSync" => slow_sync,
}
`)

  // Dependency package declaring a Windows-only plugin (tests auto-discovery + platform filtering).
  writeFileSync(join(projectDir, "node_modules", "dep-plugin", "package.json"), JSON.stringify({
    name: "dep-plugin",
    version: "0.1.0",
    sunglint: {
      plugin: {
        name: "win-pty-stub",
        manifest: "./native/win-only/Cargo.toml",
        platforms: ["windows"],
      },
    },
  }))
  writeFileSync(join(projectDir, "node_modules", "dep-plugin", "native", "win-only", "Cargo.toml"), `
[package]
name = "win-pty-stub"
version = "0.1.0"
edition = "2024"

[lib]
crate-type = ["cdylib"]
`)
  writeFileSync(join(projectDir, "node_modules", "dep-plugin", "native", "win-only", "src", "lib.rs"), "")

  writeFileSync(join(projectDir, "package.json"), JSON.stringify({
    name: "sample-app",
    version: "0.1.0",
    dependencies: {
      "dep-plugin": "0.1.0",
    },
    sunglint: {
      name: "sample-app",
      executable: "SampleApp",
      plugins: [
        {
          name: "echo",
          manifest: "./native/echo/Cargo.toml",
          exports: ["add", "echoBytes", "streamAsync"],
          locked: false,
        },
      ],
    },
  }))
})

afterAll(() => {
  setDevelopmentAddonDirectory("")
  delete process.env.SUNGLINT_PLUGIN_DIR
  if (rootDir) rmSync(rootDir, { recursive: true, force: true })
})

test("plugin discovery filters platforms and keeps upstream nativePlan cache key isolated", () => {
  const project = withNative(projectAt(projectDir))
  expect(project.plugins.map((p: { name: string }) => p.name).sort()).toEqual(["echo", "win-pty-stub"])

  const macPlugins = pluginPlan(project, "macos", process.arch, pluginToolchainKey("macos"))
  const winPlugins = pluginPlan(project, "windows", "x64", pluginToolchainKey("windows"))
  expect(macPlugins.entries.map((e: { name: string }) => e.name)).toEqual(["echo"])
  expect(winPlugins.entries.map((e: { name: string }) => e.name).sort()).toEqual(["echo", "win-pty-stub"])

  // Editing plugin Rust source must change pluginPlan.key WITHOUT changing upstream nativePlan.key.
  const baseBefore = nativePlan(project, "macos", process.arch).key
  const pluginBefore = macPlugins.key
  const originalSrc = readFileSync(pluginSrcPath, "utf8")
  try {
    writeFileSync(pluginSrcPath, originalSrc + "\n// touch\n")
    const baseAfter = nativePlan(project, "macos", process.arch).key
    const pluginAfter = pluginPlan(project, "macos", process.arch, pluginToolchainKey("macos")).key
    expect(baseAfter).toBe(baseBefore)
    expect(pluginAfter).not.toBe(pluginBefore)
  } finally {
    writeFileSync(pluginSrcPath, originalSrc)
  }
})

test("custom Rust plugin builds with sunglint-plugin-sdk, caches, and loads via loadNativePlugin", async () => {
  const platform = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : undefined
  if (!platform) return

  const project = withNative(projectAt(projectDir))
  const plan = pluginPlan(project, platform, process.arch, pluginToolchainKey(platform))
  const previousOffline = process.env.CARGO_NET_OFFLINE
  process.env.CARGO_NET_OFFLINE = "true"
  let built
  try {
    built = await preparePlugins(project, plan)
  } finally {
    if (previousOffline === undefined) delete process.env.CARGO_NET_OFFLINE
    else process.env.CARGO_NET_OFFLINE = previousOffline
  }
  expect(built).toHaveLength(1)
  expect(built[0].filename).toBe(pluginFilename("echo"))

  // Second preparePlugins call hits the cache immediately.
  const cached = await preparePlugins(project, plan)
  expect(cached[0].path).toBe(built[0].path)

  const addonDir = dirname(built[0].path)
  expect(hasNativePlugin("echo", { directory: addonDir })).toBe(true)
  expect(hasNativePlugin("nonexistent", { directory: addonDir })).toBe(false)

  // Verify SUNGLINT_PLUGIN_DIR and developmentAddonDirectory lookup paths too.
  process.env.SUNGLINT_PLUGIN_DIR = addonDir
  expect(hasNativePlugin("echo")).toBe(true)
  delete process.env.SUNGLINT_PLUGIN_DIR
  setDevelopmentAddonDirectory(addonDir)
  expect(hasNativePlugin("echo")).toBe(true)

  const violations: PluginBudgetViolation[] = []
  const addon = loadNativePlugin<EchoPlugin>("echo", {
    syncBudgetMs: 3,
    onBudgetExceeded: v => violations.push(v),
  })
  expect(addon.__sunglintPluginAbi).toBe(SUNGLINT_PLUGIN_ABI_VERSION)
  expect(addon.__sunglintPluginAffinity).toBe("any")
  expect(addon.add(19, 23)).toBe(42)
  expect([...addon.echoBytes(Uint8Array.of(1, 2, 3, 4))]).toEqual([4, 3, 2, 1])

  // Verify ABI mismatch fails fast on load.
  expect(() => loadNativePlugin<EchoPlugin>("echo", { expectedAbi: 99 })).toThrow(/ABI mismatch/)

  // Verify synchronous FFI budget monitor catches slow calls.
  expect(addon.slowSync()).toBe(1)
  expect(violations.length).toBe(1)
  expect(violations[0]?.plugin).toBe("echo")
  expect(violations[0]?.method).toBe("slowSync")
  expect(violations[0]?.durationMs).toBeGreaterThan(3)

  // Verify background OS thread streaming back to JS via ThreadsafeCallback.
  const events: { kind: string; seq: number; text: string }[] = []
  await new Promise<void>(resolve => {
    addon.streamAsync(event => {
      events.push({ kind: event.kind, seq: event.seq, text: Buffer.from(event.data).toString("utf8") })
      if (events.length === 3) resolve()
    })
  })
  expect(events).toEqual([
    { kind: "data", seq: 1, text: "chunk-1" },
    { kind: "data", seq: 2, text: "chunk-2" },
    { kind: "data", seq: 3, text: "chunk-3" },
  ])

  // Verify RAII Drop delivers queued items and releases TSFN even when close() is never called.
  const raiiEvents: number[] = []
  await new Promise<void>(resolve => {
    addon.streamRaiiDrop(event => {
      raiiEvents.push(event.seq)
      if (raiiEvents.length === 3) resolve()
    })
  })
  expect(raiiEvents).toEqual([1, 2, 3])

  // Verify bounded Coalesce backpressure caps queue to 4, preserves latest tail (seq 64), and reports dropped count.
  const coalescedSeqs: number[] = []
  let dropped = 0
  await new Promise<void>(resolve => {
    dropped = addon.streamBurstCoalesce(event => {
      coalescedSeqs.push(event.seq)
      if (coalescedSeqs.length === 4) resolve()
    })
  })
  expect(dropped).toBe(60)
  expect(coalescedSeqs).toEqual([1, 2, 3, 64])
}, 60_000)

test("validatePluginExports enforces ABI protocol version and thread affinity", () => {
  expect(validatePluginExports("ok", { __sunglintPluginAbi: 1, __sunglintPluginAffinity: "any" }, { threadContext: "main" })).toEqual({
    abi: 1,
    affinity: "any",
  })
  expect(() => validatePluginExports("legacy", {}, { threadContext: "worker" })).toThrow(/missing required __sunglintPluginAbi/)
  expect(validatePluginExports("legacy", {}, { allowLegacyUnversioned: true, threadContext: "worker" })).toEqual({
    abi: undefined,
    affinity: "any",
  })
  expect(() => validatePluginExports("bad-abi", { __sunglintPluginAbi: 2 })).toThrow(/ABI mismatch/)
  expect(() => validatePluginExports("worker-p", { __sunglintPluginAbi: 1, __sunglintPluginAffinity: "worker-only" }, { threadContext: "main" }))
    .toThrow(/worker-only/)
  expect(validatePluginExports("worker-p", { __sunglintPluginAbi: 1, __sunglintPluginAffinity: "worker-only" }, { threadContext: "worker" }).affinity)
    .toBe("worker-only")
  expect(() => validatePluginExports("main-p", { __sunglintPluginAbi: 1, __sunglintPluginAffinity: "main-only" }, { threadContext: "worker" }))
    .toThrow(/main-only/)
  expect(validatePluginExports("main-p", { __sunglintPluginAbi: 1, __sunglintPluginAffinity: "main-only" }, { threadContext: "main" }).affinity)
    .toBe("main-only")
})

test("pluginFilename rejects path traversal and invalid names", () => {
  expect(() => pluginFilename("../evil")).toThrow()
  expect(() => pluginFilename("bad/name")).toThrow()
  expect(pluginFilename("win-pty")).toBe("plugin-win-pty.node")
})
