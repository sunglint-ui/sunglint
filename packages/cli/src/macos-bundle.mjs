import { cpSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { run } from "./process.mjs"
import { applicationIdentifier } from "./project.mjs"

const plistHeader = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`

function xmlString(value) {
  return value.replace(/[&<>]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char])
}

export async function finishMacOSBundleMetadata(bundle, project, scratch, { iconName, minimumVersion = "14.0", development = false } = {}) {
  const identifier = applicationIdentifier(project, development)
  const icon = iconName ? `\n  <key>CFBundleIconFile</key><string>${xmlString(iconName)}</string>` : ""
  const microphone = project.microphoneUsageDescription
  const microphoneEntry = microphone
    ? `\n  <key>NSMicrophoneUsageDescription</key><string>${xmlString(microphone)}</string>` : ""
  writeFileSync(join(bundle, "Contents", "Info.plist"), `${plistHeader}
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>${project.executable}</string>${icon}
  <key>CFBundleIdentifier</key><string>${identifier}</string>
  <key>CFBundleName</key><string>${project.executable}${development ? " Dev" : ""}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${xmlString(project.version)}</string>
  <key>CFBundleVersion</key><string>${xmlString(project.version)}</string>
  <key>LSMinimumSystemVersion</key><string>${minimumVersion}</string>
  <key>NSHighResolutionCapable</key><true/>${microphoneEntry}
</dict>
</plist>
`)
  const sign = ["--force", "--sign", "-"]
  if (microphone) {
    const entitlements = join(scratch, "microphone.entitlements")
    writeFileSync(entitlements, `${plistHeader}
<plist version="1.0">
<dict>
  <key>com.apple.security.device.audio-input</key><true/>
</dict>
</plist>
`)
    sign.push("--entitlements", entitlements)
  }
  await run("codesign", [...sign, bundle])
  await run("codesign", ["--verify", "--deep", "--strict", bundle])
}

export async function prepareMacOSDevHost(session, project, bun) {
  const bundle = join(session, `${project.name}.app`)
  const bin = join(bundle, "Contents", "MacOS")
  const executable = join(bin, project.executable)
  mkdirSync(bin, { recursive: true })
  cpSync(bun, executable, { dereference: true })
  await finishMacOSBundleMetadata(bundle, project, session, { development: true })
  return executable
}
