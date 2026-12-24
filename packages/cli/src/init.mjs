import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { commandRuntime, packageManager } from "./command-runtime.mjs"

export const TEMPLATES = ["fullstack", "web", "desktop"]

export const initUsage = `Usage
  sunglint init [directory] [--name <name>] [--template fullstack|web|desktop] [--force]
  bun create sunglint [directory] [--name <name>] [--template fullstack|web|desktop] [--force]
  npm create sunglint [directory] [-- --name <name> --template fullstack|web|desktop]`

function cliVersion() {
  try {
    const manifestPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json")
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    if (typeof manifest.version === "string" && manifest.version.trim()) return manifest.version.trim()
  } catch {}
  return "0.1.0"
}

export function toPackageName(raw) {
  const cleaned = String(raw || "sunglint-app")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
  return cleaned || "sunglint-app"
}

export function toProductName(raw) {
  const cleaned = String(raw || "SunglintApp")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "")
  return cleaned || "SunglintApp"
}

export function toDisplayTitle(raw) {
  return String(raw || "Sunglint App")
    .trim()
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || "Sunglint App"
}

export function parseInitArgs(args) {
  let directory
  let name
  let template = "fullstack"
  let force = false
  let help = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "-h" || arg === "--help") {
      help = true
    } else if (arg === "-f" || arg === "--force") {
      force = true
    } else if (arg === "--name") {
      name = args[++i]
      if (!name || name.startsWith("-")) throw new Error("Specify a value for --name.")
    } else if (arg === "--template" || arg === "-t") {
      template = args[++i]
      if (!template || !TEMPLATES.includes(template)) {
        throw new Error(`Invalid template "${template ?? ""}". Expected one of: ${TEMPLATES.join(", ")}.`)
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option "${arg}".\n${initUsage}`)
    } else if (!directory) {
      directory = arg
    } else {
      throw new Error(`Unexpected argument "${arg}".\n${initUsage}`)
    }
  }

  return { directory: directory ?? ".", name, template, force, help }
}

export function generateProjectFiles(options) {
  const {
    packageName,
    productName,
    displayTitle,
    template = "fullstack",
    sunglintVersion = `^${cliVersion()}`,
  } = options

  const includeWeb = template === "fullstack" || template === "web"
  const includeDesktop = template === "fullstack" || template === "desktop"

  const dependencies = {
    "@sunglint/components": sunglintVersion,
    "@sunglint/tailwind": sunglintVersion,
    "@sunglint/ui": sunglintVersion,
    ...(includeWeb ? { "@sunglint/web": sunglintVersion } : {}),
    ...(includeDesktop ? { "@sunglint/native": sunglintVersion } : {}),
  }

  const devDependencies = {
    "@sunglint/cli": sunglintVersion,
    "@sunglint/compiler": sunglintVersion,
    "@sunglint/testing": sunglintVersion,
    "@types/bun": "^1.4.4",
    typescript: "^7.0.2",
    vite: "^8.3.6",
  }

  const scripts = {
    ...(includeWeb
      ? { dev: "sunglint dev --target web", build: "sunglint build --target web" }
      : { dev: "sunglint dev --target desktop", build: "sunglint build --target desktop" }),
    ...(includeWeb && includeDesktop
      ? { "dev:desktop": "sunglint dev --target desktop", "build:desktop": "sunglint build --target desktop" }
      : {}),
    check: "tsc -p tsconfig.json",
    test: "bun test",
  }

  const pkgJson = {
    name: packageName,
    version: "0.1.0",
    private: true,
    type: "module",
    ...(includeDesktop ? { sunglint: { name: productName, executable: productName, icon: "icon.png" } } : {}),
    scripts,
    dependencies,
    devDependencies,
  }

  const files = new Map()

  files.set("package.json", JSON.stringify(pkgJson, null, 2) + "\n")

  if (includeDesktop) files.set("icon.png", readFileSync(new URL("./template-icon.png", import.meta.url)))

  files.set("tsconfig.json", JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "preserve",
      jsxImportSource: "@sunglint/ui",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ["bun"],
    },
    include: ["src", "test"],
  }, null, 2) + "\n")

  files.set("bunfig.toml", [
    'preload = ["@sunglint/compiler/bun/preload"]',
    "",
    "[test]",
    'preload = ["@sunglint/compiler/bun/preload"]',
    "",
  ].join("\n"))

  files.set("vite.config.ts", [
    'import { defineConfig } from "vite"',
    'import { sunglintSolidCompiler } from "@sunglint/compiler/vite"',
    'import { sunglintTailwind } from "@sunglint/tailwind/vite"',
    ...(includeDesktop ? ['import { sunglintApplications } from "@sunglint/ui/vite"'] : []),
    "",
    "export default defineConfig({",
    `  plugins: [${includeDesktop ? 'sunglintApplications(), ' : ''}sunglintTailwind({ theme: "src/theme.css" }), sunglintSolidCompiler()],`,
    "})",
    "",
  ].join("\n"))

  files.set("src/theme.css", [
    '@import "@sunglint/tailwind/theme.css";',
    "",
    "/* Override theme families or semantic color tokens below:",
    " * @theme {",
    " *   --theme-accent: indigo;",
    " * }",
    " */",
    "",
  ].join("\n"))

  files.set(".gitignore", [
    "node_modules/",
    "dist/",
    ".sunglint/",
    ".DS_Store",
    "",
  ].join("\n"))

  files.set("src/App.tsx", [
    'import { Col, Row, Text, createSignal } from "@sunglint/ui"',
    'import { Button, Field, Input } from "@sunglint/components"',
    "",
    "export function App() {",
    '  const [name, setName] = createSignal("World")',
    "  const [count, setCount] = createSignal(0)",
    "",
    "  return (",
    '    <Col width="100%" height="100%" class="p-6 items-center justify-center bg-background">',
    '      <Col maxWidth={400} width="100%" class="p-5 gap-3 rounded-xl bg-surface border border-border">',
    '        <Text text={`Hello, ${name()}!`} class="text-lg font-semibold text-text" />',
    '        <Field label="Your Name">',
    "          <Input value={name()} onChange={setName} />",
    "        </Field>",
    '        <Row class="items-center gap-2">',
    "          <Button onPress={() => setCount(n => n + 1)}>{`Clicked ${count()} times`}</Button>",
    '          <Button variant="outline" onPress={() => setCount(0)}>Reset</Button>',
    "        </Row>",
    "      </Col>",
    "    </Col>",
    "  )",
    "}",
    "",
  ].join("\n"))

  if (includeWeb) {
    files.set("index.html", [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta charset="utf-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
      `    <title>${displayTitle}</title>`,
      "    <style>",
      "      html, body, #app { margin: 0; width: 100%; height: 100%; overflow: hidden; display: block; }",
      "    </style>",
      "  </head>",
      "  <body>",
      '    <canvas id="app"></canvas>',
      ...(!includeDesktop ? ['    <script type="module" src="/src/web.tsx"></script>'] : []),
      "  </body>",
      "</html>",
      "",
    ].join("\n"))

    files.set("src/web.tsx", [
      ...(!includeDesktop ? ['import { mount } from "@sunglint/web"'] : []),
      'import { App } from "./App"',
      "",
      ...(includeDesktop ? [
        'export default { canvas: "#app", setup: () => ({ view: () => <App /> }) }',
      ] : [
        'const canvas = document.getElementById("app") as HTMLCanvasElement',
        "await mount(canvas, () => <App />)",
      ]),
      "",
    ].join("\n"))
  }

  if (includeDesktop) {
    files.set("src/main.tsx", [
      "export default {",
      ...(includeWeb ? ['  web: () => import("./web"),'] : []),
      '  desktop: () => import("./desktop"),',
      "}",
      "",
    ].join("\n"))
    files.set("src/desktop.tsx", [
      'import { Window, type DesktopApplication } from "@sunglint/native/app"',
      'import { App } from "./App"',
      "",
      "export default {",
      `  name: ${JSON.stringify(displayTitle)},`,
      '  mainWindow: "main",',
      "  createView() {",
      `    return <Window id="main" title=${JSON.stringify(displayTitle)} size={{ width: 760, height: 520 }}><App /></Window>`,
      "  },",
      "} satisfies DesktopApplication",
      "",
    ].join("\n"))
  }

  files.set("test/app.test.tsx", [
    'import { expect, test } from "bun:test"',
    'import { render } from "@sunglint/testing"',
    'import { App } from "../src/App"',
    "",
    'test("App increments and resets the counter", () => {',
    "  const view = render(() => <App />, { size: { width: 640, height: 480 } })",
    "  try {",
    '    const increment = view.getByRole("button", { name: "Clicked 0 times" })',
    "    view.press(increment)",
    '    expect(view.getByRole("button", { name: "Clicked 1 times" })).toBeDefined()',
    '    view.press(view.getByRole("button", { name: "Reset" }))',
    '    expect(view.getByRole("button", { name: "Clicked 0 times" })).toBeDefined()',
    "  } finally {",
    "    view.unmount()",
    "  }",
    "})",
    "",
  ].join("\n"))

  files.set("README.md", [
    `# ${displayTitle}`,
    "",
    "Built with [Sunglint](https://sunglint-ui.github.io/sunglint/) — GPU-rendered UI in Setup-once TSX and Tailwind CSS v4.",
    "",
    "## Commands",
    "",
    "```bash",
    "bun install",
    "bun run dev",
    ...(includeWeb && includeDesktop ? ["bun run dev:desktop"] : []),
    "bun run check",
    "bun test",
    "bun run build",
    ...(includeWeb && includeDesktop ? ["bun run build:desktop"] : []),
    "```",
    "",
    ...(includeDesktop ? ["Replace `icon.png` with the icon of your app, a square PNG of 1024 × 1024 pixels.", ""] : []),
    ...(includeWeb ? [
      "The Web app also works with Node.js: use `npm install`, `npm run dev` and `npm run build`.",
      "",
    ] : []),
  ].join("\n"))

  return files
}

export function scaffoldProject({ directory = ".", name, template = "fullstack", force = false, cwd = process.cwd() }) {
  const targetDir = resolve(cwd, directory)
  const rawName = name ?? basename(targetDir)
  const packageName = toPackageName(rawName)
  const productName = toProductName(rawName)
  const displayTitle = toDisplayTitle(rawName)

  if (existsSync(targetDir)) {
    const existing = readdirSync(targetDir).filter(entry => entry !== ".git" && entry !== ".DS_Store")
    if (existing.length > 0 && !force) {
      throw new Error(
        `Target directory "${targetDir}" is not empty (${existing.slice(0, 5).join(", ")}). Pass --force to overwrite.`,
      )
    }
  } else {
    mkdirSync(targetDir, { recursive: true })
  }

  const files = generateProjectFiles({ packageName, productName, displayTitle, template })
  const written = []
  for (const [relPath, content] of files) {
    const fullPath = join(targetDir, relPath)
    mkdirSync(dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content)
    written.push(relPath)
  }

  return { targetDir, packageName, productName, displayTitle, template, files: written }
}

export function runInit(args, options = {}) {
  const parsed = parseInitArgs(args)
  if (parsed.help) {
    console.log(initUsage)
    return 0
  }
  const result = scaffoldProject({ ...parsed, cwd: options.cwd ?? process.cwd() })
  const rel = parsed.directory === "." ? "" : `cd ${parsed.directory}\n  `
  console.log(`Created Sunglint (${result.template}) project "${result.packageName}" in ${result.targetDir}`)
  const target = result.template === "desktop" ? "desktop" : "web"
  const runner = commandRuntime({ target, runsOnBun: false, manager: packageManager() }) === "here" ? "npm" : "bun"
  console.log(`\nNext steps:\n  ${rel}${runner} install\n  ${runner} run dev`)
  return 0
}
