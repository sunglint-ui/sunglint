import { createHash } from "node:crypto"
import { closeSync, lstatSync, openSync, unlinkSync } from "node:fs"
import { connect, createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface SingleInstanceLock {
  readonly primary: boolean
  close(): void
}

export interface SingleInstanceOptions {
  /** Override the IPC endpoint (useful for isolated tests). */
  readonly endpoint?: string
  readonly onReopen?: (argv: readonly string[]) => void
}

function defaultEndpoint(id: string): string {
  const hash = createHash("sha256").update(id).digest("hex").slice(0, 24)
  return process.platform === "win32"
    ? `\\\\.\\pipe\\sunglint-instance-${hash}`
    : join(tmpdir(), `sunglint-instance-${hash}.sock`)
}

function notifyPrimary(endpoint: string, argv: readonly string[]): Promise<{ sent: boolean; code?: string }> {
  return new Promise(resolve => {
    const socket = connect(endpoint)
    let settled = false
    const finish = (result: { sent: boolean; code?: string }) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(1500, () => finish({ sent: false, code: "ETIMEDOUT" }))
    socket.once("error", error => finish({ sent: false, code: (error as NodeJS.ErrnoException).code }))
    socket.once("connect", () => {
      const payload = JSON.stringify({ type: "reopen", argv: [...argv] }) + "\n"
      socket.end(payload, () => finish({ sent: true }))
    })
  })
}

function listenEndpoint(endpoint: string, onReopen?: (argv: readonly string[]) => void): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(socket => {
      let buffer = ""
      socket.setEncoding("utf8")
      socket.on("data", chunk => {
        buffer += chunk
        if (buffer.length > 64 * 1024) {
          socket.destroy()
          return
        }
        const newline = buffer.indexOf("\n")
        if (newline === -1) return
        const line = buffer.slice(0, newline)
        socket.end()
        try {
          const parsed = JSON.parse(line) as { type?: string; argv?: unknown }
          if (parsed?.type === "reopen" && Array.isArray(parsed.argv)) {
            onReopen?.(parsed.argv.map(item => String(item)))
          }
        } catch {
          // Ignore malformed IPC payloads from unrelated local callers.
        }
      })
    })
    const onError = (error: NodeJS.ErrnoException) => {
      server.close()
      reject(error)
    }
    server.once("error", onError)
    server.listen(endpoint, () => {
      server.off("error", onError)
      resolve(server)
    })
  })
}

/** A socket refuses connections until its owner listens, moments after creating it. */
const LISTEN_GRACE_MS = 1000
/** Longer than the grace, so that a launch right after a crash still succeeds. */
const ACQUIRE_TIMEOUT_MS = 3000
const RETRY_DELAY_MS = 10

function unlinkIfOld(path: string): void {
  try {
    // A clock that was set back makes the age negative.
    if (Math.abs(Date.now() - lstatSync(path).mtimeMs) > LISTEN_GRACE_MS) unlinkSync(path)
  } catch {
    // Another launch removed it first.
  }
}

/**
 * Remove a socket that refused a connection, if its owner is dead. A young socket may belong to a launch
 * that is about to listen, or to one that has just replaced the dead socket.
 *
 * The guard file makes the check and the removal one step. Nobody can listen while the dead socket is there,
 * so a socket that passes the check cannot be replaced before it is removed.
 */
function removeStaleSocket(endpoint: string): void {
  const guard = `${endpoint}.recover`
  try {
    closeSync(openSync(guard, "wx", 0o600))
  } catch {
    // Another launch is removing the socket, or was killed while it did.
    unlinkIfOld(guard)
    return
  }
  unlinkIfOld(endpoint)
  try { unlinkSync(guard) } catch {}
}

/**
 * Acquire an OS-enforced single-instance lock (Windows Named Pipe or Unix Domain Socket).
 * If another instance is already running, forwards `argv` as a `reopen` notification and returns `{ primary: false }`.
 */
export async function acquireSingleInstance(
  id: string,
  argv: readonly string[],
  options: SingleInstanceOptions = {},
): Promise<SingleInstanceLock> {
  const endpoint = options.endpoint ?? defaultEndpoint(id)
  const isNamedPipe = endpoint.startsWith("\\\\.\\pipe\\")

  const makeHandle = (server: Server): SingleInstanceLock => {
    let closed = false
    return {
      primary: true,
      close() {
        if (closed) return
        closed = true
        // This also removes a Unix socket's file. Removing it again could hit the socket of the next instance.
        server.close()
      },
    }
  }

  const deadline = performance.now() + ACQUIRE_TIMEOUT_MS
  while (true) {
    try {
      const server = await listenEndpoint(endpoint, options.onReopen)
      return makeHandle(server)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      // Bun reports EEXIST when another launch creates the socket while this one is starting to listen.
      if (code !== "EADDRINUSE" && code !== "EEXIST") throw error
      const notified = await notifyPrimary(endpoint, argv)
      if (notified.sent) {
        return { primary: false, close() {} }
      }
      if (!isNamedPipe && performance.now() < deadline && (notified.code === "ECONNREFUSED" || notified.code === "ENOENT")) {
        // Stale Unix socket left by an abruptly terminated process: clean up and retry.
        removeStaleSocket(endpoint)
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
        continue
      }
      throw error
    }
  }
}
