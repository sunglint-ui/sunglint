import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"

export const APPLY_UPDATE_FLAG = "--sunglint-apply-update"
export const CLEANUP_UPDATE_FLAG = "--sunglint-cleanup-update"

export interface ApplyUpdatePlan {
  readonly pid: number
  readonly platform: "macos" | "windows" | "linux"
  readonly targetPath: string
  readonly stagingPath: string
  readonly stagingRoot: string
  readonly executable: string
  readonly relaunch: boolean
  readonly directRelaunch?: boolean
  readonly args?: readonly string[]
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

async function waitForExit(pid: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (isProcessAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for process ${pid} to exit before applying update.`)
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

async function retryFs<T>(operation: () => T, attempts = 40, delayMs = 100): Promise<T> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return operation()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES" && code !== "ENOTEMPTY") {
        throw error
      }
      lastError = error
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
  throw lastError
}

function moveEntry(source: string, destination: string): void {
  try {
    renameSync(source, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    cpSync(source, destination, { recursive: true, verbatimSymlinks: true })
    rmSync(source, { recursive: true, force: true })
  }
}

async function replaceMacOSBundle(plan: ApplyUpdatePlan): Promise<void> {
  const backupPath = `${plan.targetPath}.sunglint-backup-${Date.now()}`
  const hadTarget = existsSync(plan.targetPath)
  if (hadTarget) {
    await retryFs(() => renameSync(plan.targetPath, backupPath))
  }
  try {
    await retryFs(() => moveEntry(plan.stagingPath, plan.targetPath))
  } catch (error) {
    try { rmSync(plan.targetPath, { recursive: true, force: true }) } catch {}
    if (hadTarget && existsSync(backupPath)) {
      try { renameSync(backupPath, plan.targetPath) } catch {}
    }
    throw error
  }
  if (hadTarget) {
    try { rmSync(backupPath, { recursive: true, force: true }) } catch {}
  }
}

async function replaceWindowsDirectory(plan: ApplyUpdatePlan): Promise<void> {
  mkdirSync(plan.targetPath, { recursive: true })
  const backupDir = join(dirname(plan.targetPath), `.sunglint-backup-${Date.now()}`)
  mkdirSync(backupDir, { recursive: true })
  const stagedEntries = readdirSync(plan.stagingPath)
  const managed = new Set([...stagedEntries, "app", "native", "licenses", plan.executable])
  const backedUp: string[] = []
  const installed: string[] = []
  try {
    for (const name of managed) {
      const existing = join(plan.targetPath, name)
      if (!existsSync(existing)) continue
      const backup = join(backupDir, name)
      await retryFs(() => renameSync(existing, backup))
      backedUp.push(name)
    }
    for (const name of stagedEntries) {
      const src = join(plan.stagingPath, name)
      const dst = join(plan.targetPath, name)
      await retryFs(() => moveEntry(src, dst))
      installed.push(name)
    }
  } catch (error) {
    for (const name of installed) {
      try { rmSync(join(plan.targetPath, name), { recursive: true, force: true }) } catch {}
    }
    for (const name of backedUp) {
      try { renameSync(join(backupDir, name), join(plan.targetPath, name)) } catch {}
    }
    try { rmSync(backupDir, { recursive: true, force: true }) } catch {}
    throw error
  }
  try { rmSync(backupDir, { recursive: true, force: true }) } catch {}
}

function relaunchUpdatedApp(plan: ApplyUpdatePlan): void {
  const relaunchArgs = [CLEANUP_UPDATE_FLAG, plan.stagingRoot, ...(plan.args ?? [])]
  if (plan.platform === "macos" && !plan.directRelaunch) {
    const child = spawn("open", ["-n", plan.targetPath, "--args", ...relaunchArgs], {
      detached: true,
      stdio: "ignore",
    })
    child.unref()
    return
  }
  const executablePath = join(plan.targetPath, plan.executable)
  const child = spawn(executablePath, relaunchArgs, {
    detached: true,
    stdio: "ignore",
    cwd: plan.platform === "windows" ? plan.targetPath : undefined,
  })
  child.unref()
}

/** Apply a staged update after the previous host process exits, rolling back automatically on failure. */
export async function applyStagedUpdate(planPath: string): Promise<void> {
  const plan = JSON.parse(readFileSync(planPath, "utf8")) as ApplyUpdatePlan
  if (!existsSync(plan.stagingPath)) {
    throw new Error(`Staged update directory not found: ${plan.stagingPath}`)
  }
  if (plan.pid !== process.pid) {
    await waitForExit(plan.pid)
  }
  if (plan.platform === "macos") {
    await replaceMacOSBundle(plan)
  } else {
    await replaceWindowsDirectory(plan)
  }
  if (plan.relaunch) {
    relaunchUpdatedApp(plan)
  }
}

/** Strip internal cleanup flags from process.argv and remove the previous update staging directory. */
export function cleanupUpdateArgv(argv: string[]): void {
  const index = argv.indexOf(CLEANUP_UPDATE_FLAG)
  if (index === -1) return
  const stagingRoot = argv[index + 1]
  argv.splice(index, stagingRoot ? 2 : 1)
  if (!stagingRoot) return
  try {
    rmSync(stagingRoot, { recursive: true, force: true })
  } catch {}
}
