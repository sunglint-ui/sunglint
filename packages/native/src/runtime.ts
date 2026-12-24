import { startPackagedRuntime } from "./runtime-start"

/** A host without an application of its own. It loads `<app>/main.js` and gives it the framework that it contains. */
await startPackagedRuntime(async appUrl => {
  const { registerEmbeddedFramework } = await import("./platform/embedded-framework")
  registerEmbeddedFramework()
  return import(appUrl)
}, import.meta.url)
