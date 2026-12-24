import { createUpdater } from "@sunglint/native/updater"
import { useApp } from "@sunglint/native/app"

export async function checkForUpdates() {
  const app = useApp()
  const updater = createUpdater()
  const update = await updater.check()
  if (!update) return

  // Download and verify SHA-256 + Ed25519 signature before staging
  await update.download(({ downloaded, total }) => {
    const pct = total ? Math.round((downloaded / total) * 100) : 0
    console.log(`Downloading ${update.version}: ${pct}%`)
  })

  // Atomically replace the bundle and relaunch
  await update.installAndRestart({ quit: () => app.quit() })
}
