import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { StateStorage } from "@sunglint/ui/host"

export function appDataDirectory(): string {
  if (process.env.SUNGLINT_STORAGE_DIR) return process.env.SUNGLINT_STORAGE_DIR
  switch (process.platform) {
    case "win32": return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
    case "darwin": return join(homedir(), "Library", "Application Support")
    default: return process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  }
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function createNativeStorage(id: string, root = appDataDirectory()) {
  const name = id.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 48)
  const directory = join(root, "sunglint", `${name}-${hash(id).slice(0, 16)}`, "storage")
  const pending = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function flush(): void {
    clearTimeout(timer)
    timer = undefined
    if (!pending.size) return
    try {
      mkdirSync(directory, { recursive: true })
    } catch (error) {
      console.warn("Could not create the application storage directory.", error)
      return
    }
    for (const [path, value] of pending) {
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporary, value, { encoding: "utf8", flag: "wx", mode: 0o600 })
        renameSync(temporary, path)
        pending.delete(path)
      } catch (error) {
        try { rmSync(temporary, { force: true }) } catch {}
        console.warn("Could not write application storage.", error)
      }
    }
  }

  const storage = new StateStorage({
    read(key) {
      try {
        return readFileSync(join(directory, hash(key) + ".json"), "utf8")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not read application storage.", error)
        return null
      }
    },
    write(key, value) {
      pending.set(join(directory, hash(key) + ".json"), value)
      timer ??= setTimeout(flush, 120)
    },
  })
  return { storage, flush }
}
