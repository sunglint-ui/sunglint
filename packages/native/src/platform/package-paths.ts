import { basename, dirname, extname, join } from "node:path"

export function packagePaths(executable: string) {
  const directory = dirname(executable)
  const contents = dirname(directory)
  if (process.platform === "darwin" && basename(directory) === "MacOS" &&
      basename(contents) === "Contents" && extname(dirname(contents)).toLowerCase() === ".app") {
    return { app: join(contents, "Resources", "app"), native: join(contents, "Frameworks") }
  }
  return { app: join(directory, "app"), native: join(directory, "native") }
}
