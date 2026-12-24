---
title: Distribute
description: Build, package, code sign, and ship Sunglint applications for Web, macOS, Windows, and Linux with Ed25519-verified auto-updates.
---

`@sunglint/cli` builds production artifacts across **Web**, **macOS**, **Windows**, and **Linux** from a single codebase, and includes built-in Ed25519 signing and release manifest generation for desktop auto-updates.

`sunglint dev` and `sunglint build` run on [Bun](https://bun.sh/) by default. Web projects also work with Node.js: when npm, pnpm or yarn starts a web command, or when Bun is not installed, it runs on Node.js. Desktop `dev` and `build` need Bun.

## Web Deployment

Bundle your Vite application for any static host or CDN:

```bash
bunx sunglint build --target web
```

This runs your Vite build with `sunglintSolidCompiler()` ahead-of-time TSX + Tailwind compilation and emits static assets (HTML, JS, and optional WebGL 2 shader chunks) ready for Cloudflare Pages, Vercel, Netlify, or any static file server.

For embedding standalone previews inside documentation or existing web apps, see [Web & Live Embeds](/docs/app-host/web/).

## Native Desktop Builds (macOS, Windows & Linux)

Package a self-contained desktop bundle for the system you are on:

```bash
# Build for the current desktop OS (macOS .app bundle, Windows or Linux directory)
bunx sunglint build --target desktop

# Target a specific platform and CPU architecture explicitly
bunx sunglint build --target macos --arch arm64
bunx sunglint build --target windows --arch x64
bunx sunglint build --target linux
```

Desktop apps run on Bun on every platform, and by default Bun also compiles the source. The CLI links your app and passes it to `bun build --compile`, so the Bun that runs the build becomes the executable. Next to it the packager puts the platform window and GPU addons, app icons, resources and `app-info.json`.

Build macOS and Linux on the same system and CPU architecture. A Windows app also builds on macOS and Linux, where Bun fetches its own Windows version once, but only a build on Windows can set the icon of the `.exe`.

> **Note:** A Bun from Homebrew or a Linux distribution is often made for the current system only, and so is every app it builds. `sunglint build` tells you when this is the case. To support older systems, build your release with a Bun from [bun.sh](https://bun.sh/).

### Application icon

Set `sunglint.icon` in `package.json` to a square PNG, best 1024 × 1024, and every platform uses it, Windows when you build there with Bun 1.5 or later. To choose one for each platform, pass `{ "macos": "icon.icns", "windows": "icon.ico", "linux": "icon.png", "default": "icon.png" }`.

### Linux

The build makes a directory that runs from anywhere, and a `.tar.gz` of it. Beside the executable it has an `install.sh`, which needs no root:

```bash
tar -xzf MyApp-linux-x64.tar.gz
MyApp-linux-x64/install.sh               # copies it to ~/.local/opt and adds it to the application menu
MyApp-linux-x64/install.sh --uninstall   # removes both, and keeps the app's data
```

The desktop finds the icon of a window, and the settings for its notifications, through a desktop entry with the same id. The build derives that id from `sunglint.name`, for example `dev.sunglint.myapp`, and writes `dev.sunglint.myapp.desktop` for those who make a distribution package from the archive.

The published addons need glibc 2.35 or later. An app that you package with addons built on your own machine needs at least your version, so build a release on the oldest system you support.

### Microphone usage description

An app that records must set `sunglint.microphoneUsageDescription` in `package.json`. The macOS packager writes it into `Info.plist` and signs the app with the audio-input entitlement. See [Recording](/docs/audio/recording/#microphone-permission).

### Choose the source compiler

```sh
# Compile the source with Bun (the default)
bunx sunglint build --target desktop

# Compile the source with Vite
bunx sunglint build --target desktop --bundler vite

# Package JavaScript that you compiled yourself
bunx sunglint build --target desktop --from-bundle ./compiled
```

Both source compilers select the `desktop` loader from `src/main.tsx` before following imports and apply the Sunglint Setup-once and Tailwind transforms. `vite` honors the project's Vite configuration. `bun` uses the stock Tailwind theme, copies `public/` into the packaged app and accepts asset imports such as `import icon from "./icon.png?url"`.

Use `--from-bundle` with a single compiled `.js`, `.mjs` or `.cjs` entry, or with a distribution directory containing one `main.js`, `main.mjs` or `main.cjs`. The entry can default-export the usual application registry, for example `{ desktop: () => import("./desktop.js") }`. The CLI links statically resolvable imports. Supply the directory when your build emits other files such as worker scripts or resources read relative to `import.meta.url`. The packager preserves their paths and takes product metadata from the project's `package.json`.

### Compile to machine code (experimental)

The build turns your JavaScript into bytecode, which Bun compiles further while the app runs. With `--aot` Bun compiles it to machine code during the build:

```sh
bunx sunglint build --target desktop --aot
```

The app gets smaller and needs less memory. For the editor example on macOS, its size fell from 146 MB to 76 MB and its memory from 68 MB to 51 MB. The time until its window appeared stayed the same. Code that runs hot for a long time can be slower, because Bun no longer optimizes it while it runs: a frame that updated 1,000 components at once took twice as long. Measure your own app before you choose.

- It needs Bun 1.5 or later, and Bun calls the feature experimental.
- Build on the system and processor that the app is for. A Windows app cannot be built on a Mac with `--aot`.
- The app cannot import JavaScript files that were not part of the build. Bun warns about an `import()` whose path it cannot tell. It also warns about a Worker in Sunglint itself, which you can ignore.
- Code that the app makes from text, for example with `@sunglint/live`, works but runs slower.

### Prebuilt Native Addons (No Local Rust / Xcode Required)

`@sunglint/native` declares platform-specific `optionalDependencies` for prebuilt native addons:

- `@sunglint/native-darwin-arm64` (`macos.node`, `metal.node`)
- `@sunglint/native-darwin-x64` (`macos.node`, `metal.node`)
- `@sunglint/native-win32-x64` (`windows.node`, `d3d12.node`, `vulkan.node`)
- `@sunglint/native-win32-arm64` (`windows.node`, `d3d12.node`, `vulkan.node`)
- `@sunglint/native-linux-x64` (`linux.node`, `vulkan.node`)
- `@sunglint/native-linux-arm64` (`linux.node`, `vulkan.node`)

When you install `@sunglint/native` in an external project, your package manager automatically installs the matching prebuilt addon package for your OS and CPU architecture. `sunglint dev` and `sunglint build` reuse those prebuilt addons (or download the matching release tarball from GitHub Releases) so you do not need Rust, Xcode, or DXC locally. Set `SUNGLINT_BUILD_NATIVE_FROM_SOURCE=1` when contributing to `@sunglint/native`.

Write custom shaders with [`defineShaderPaint()`](/docs/rendering/shader/), passing the WGSL as a string; the app needs no extra build step. Loading shaders from separate `.wgsl` files through `sunglint.shaders` is not supported with the published packages, and `sunglint dev` and `sunglint build` stop with an error if it is set.

## Sign the app for release

`sunglint build` signs a macOS app ad hoc, which lets it run on the machine that built it, and does not sign Windows files. Before you release, sign the app with your own certificates. Keep certificates and passwords in your keychain or in CI secrets, never in the project.

| Platform | What you need |
| --- | --- |
| macOS | An Apple Developer ID Application certificate, and notarization |
| Windows | An Authenticode signature (recommended) |
| Linux | Nothing |

The `.node` addons that come from npm need no signature of yours. In a macOS app, however, sign every `.node` again with the same Developer ID as the app: notarization checks every binary, and the hardened runtime loads only libraries of the same team.

### macOS

Bun has a JIT, so the app needs these entitlements. Save them as `entitlements.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
</dict>
</plist>
```

If the app sets `sunglint.microphoneUsageDescription`, also add `<key>com.apple.security.device.audio-input</key><true/>`. Signing again drops the entitlement that `sunglint build` added.

Store your notarization credentials in the keychain once with `xcrun notarytool store-credentials`. Then sign the addons, sign the app, notarize, staple, and archive the stapled app:

```bash
IDENTITY="Developer ID Application: Your Name (TEAMID)"
APP=dist/MyApp-macos-arm64.app

codesign --force --options runtime --timestamp --sign "$IDENTITY" "$APP"/Contents/Frameworks/*.node
codesign --force --options runtime --timestamp --sign "$IDENTITY" --entitlements entitlements.plist "$APP"
ditto -c -k --keepParent "$APP" dist/MyApp-notarize.zip
xcrun notarytool submit dist/MyApp-notarize.zip --keychain-profile my-notary-profile --wait
xcrun stapler staple "$APP"
ditto -c -k --keepParent "$APP" dist/MyApp-macos-arm64.zip
```

### Windows

Sign the `.exe` and every `.node` in `native\`, then zip the folder again. `signtool` runs only on Windows, so build there, or copy a build from macOS or Linux there first. In PowerShell, with the certificate in the certificate store and its thumbprint and your timestamp server in CI secrets:

```powershell
$app = "dist\MyApp-windows-x64"
$files = @("$app\MyApp.exe") + (Get-ChildItem "$app\native\*.node").FullName
signtool sign /fd SHA256 /tr $env:TIMESTAMP_URL /td SHA256 /sha1 $env:CERT_THUMBPRINT $files
Compress-Archive -Path $app -DestinationPath "$app.zip" -Force
```

### Signing and auto-updates

> **Warning:** `--sign-update` signs the archive as `sunglint build` makes it, before any operating system signature. Signing the app afterwards changes it, so that archive holds the app without your signature, and its `.update.json` does not match a new archive. The CLI has no command to sign an archive again.

## Auto-Updates with Ed25519 Verification

Sunglint ships a zero-dependency static-manifest auto-updater (`@sunglint/native/updater`) backed by **SHA-256 integrity checks** and **Ed25519 cryptographic signatures**.

### 1. Generate a signing key pair

Create a key pair once and store the private key safely in your CI secrets (never commit it to Git):

```bash
bunx sunglint keygen --out secrets/update-key.json
```

Copy the printed `publicKey` into your project's `sunglint.updater.pubkey` configuration along with your release manifest URL (`sunglint.updater.endpoints`).

### 2. Build & sign platform archives

Pass `--sign-update` during desktop builds so the CLI signs each release archive and writes a `.update.json` fragment alongside the artifact:

```bash
bunx sunglint build --target macos --arch arm64 --sign-update secrets/update-key.json
bunx sunglint build --target windows --arch x64 --sign-update secrets/update-key.json
bunx sunglint build --target linux --sign-update secrets/update-key.json
```

### 3. Merge into a single `latest.json` release manifest

Combine all platform fragments into one static JSON manifest hosted alongside your release archives (for example on GitHub Releases or S3/R2):

```bash
bunx sunglint release-manifest dist/*.update.json \
  --out dist/latest.json \
  --base-url https://releases.example.com/v1.2.0 \
  --notes "Performance improvements and bug fixes."
```

### 4. Check & install updates inside your app

Use `createUpdater()` from `@sunglint/native/updater` inside your desktop app:

[Auto-Updater Check & Install](./_examples/distribute-auto-updater.tsx "example")

You can also call `await update.prepareInstallOnQuit()` to stage an update silently and apply it automatically when the user quits the application later.

## CLI Command Reference

| Command | Description |
| --- | --- |
| `sunglint init [dir] [--template fullstack\|web\|desktop] [--name <name>] [--force]` | Scaffolds a new Sunglint project (also available via `bun create sunglint`). |
| `sunglint dev [--target web\|desktop\|macos\|windows\|linux] [-- args]` | Starts the Vite web dev server or launches a hot-reloading native desktop host. Desktop needs Bun. |
| `sunglint build [--target web\|desktop\|macos\|windows\|linux] [--arch x64\|arm64] [--bundler bun\|vite] [--from-bundle <input>] [--aot] [--sign-update <keyFile>]` | Builds production web bundles or packaged native desktop apps (optionally signing update archives). Desktop needs Bun. |
| `sunglint keygen [--out <privateKeyFile>]` | Generates an Ed25519 key pair for signing desktop auto-update archives. |
| `sunglint release-manifest <fragments...> --out <latest.json> [--base-url <url>] [--notes <text>]` | Merges per-platform `.update.json` fragments into a single static update manifest. |
