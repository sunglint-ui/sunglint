const loaded = new Map<string, unknown>()

/**
 * Load a Node-API addon from a path known only at run time, once per thread.
 * `require` cannot do this in an executable that Bun compiled ahead of time: there it finds only files from the build.
 */
export function loadNodeAddon<T>(path: string): T {
  let exports = loaded.get(path)
  if (!exports) {
    const module = { exports: {} }
    process.dlopen(module, path)
    loaded.set(path, exports = module.exports)
  }
  return exports as T
}
