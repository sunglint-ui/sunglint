export interface LiveDiagnostic {
  /** `check` covers names, props and children. `sandbox` covers what strict mode refuses. */
  readonly stage: "pretransform" | "parse" | "check" | "compile" | "sandbox" | "runtime"
  /** A warning still renders, but part of what the code asked for is ignored. */
  readonly severity?: "warning"
  readonly message: string
  /** What to write instead. */
  readonly hint?: string
  /** 1-based line and 0-based column in the snippet as it was given. Run-time errors have no position. */
  readonly line?: number
  readonly column?: number
}

/** Describe problems for whoever wrote the code, person or model: the line, the reason and what to write instead. */
export function formatLiveDiagnostics(source: string, diagnostics: readonly LiveDiagnostic[]): string {
  const lines = source.split(/\r?\n/)
  return diagnostics.map(({ line, column, message, hint, severity, stage }) => {
    const where = line === undefined ? (stage === "runtime" ? "While running" : "In the code") : `Line ${line}`
    const out = [`${where}, ${severity ?? "error"}: ${message}`]
    const text = line === undefined ? undefined : lines[line - 1]
    if (text !== undefined) {
      const shown = text.replace(/\t/g, " ")
      out.push(`  ${shown.trimStart()}`)
      const indent = shown.length - shown.trimStart().length
      if (column !== undefined && column >= indent) out.push(`  ${" ".repeat(column - indent)}^`)
    }
    if (hint) out.push(`  Fix: ${hint}`)
    return out.join("\n")
  }).join("\n\n")
}
