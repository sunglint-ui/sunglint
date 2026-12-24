#!/usr/bin/env node
import { runInit } from "@sunglint/cli/init"

try {
  process.exitCode = runInit(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
