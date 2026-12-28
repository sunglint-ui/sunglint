import { formatLiveDiagnostics, type LiveDiagnostic } from "@sunglint/compiler/browser"

export interface LiveReport {
  readonly diagnostics: readonly LiveDiagnostic[]
  /** The same problems as text, with the source lines and fixes. Send it back to the model that wrote the code. */
  readonly feedback: string
  /** The thrown value behind a run-time error. */
  readonly cause?: unknown
}

export function createLiveReport(source: string, diagnostics: readonly LiveDiagnostic[], cause?: unknown): LiveReport {
  return { diagnostics, feedback: formatLiveDiagnostics(source, diagnostics), ...(cause === undefined ? {} : { cause }) }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The view still shows, so nothing on the page says that part of it was ignored. The console does, unless a listener calls `preventDefault()`. */
export function announceWarning(element: EventTarget, report: LiveReport): void {
  const event = new CustomEvent("sunglint-warning", { detail: report, bubbles: true, cancelable: true })
  if (element.dispatchEvent(event)) console.warn(`<sunglint-live> ignored part of the code.\n\n${report.feedback}`)
}
