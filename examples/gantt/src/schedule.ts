import { rawColor, type RawColor } from "@sunglint/ui"

export type PhaseId = "discovery" | "design" | "engineering" | "launch"
export type PhaseFilter = "all" | PhaseId

export interface PhaseMeta {
  readonly id: PhaseId
  readonly label: string
  readonly darkColor: RawColor
  readonly lightColor: RawColor
}

export interface GanttTask {
  readonly id: string
  readonly title: string
  readonly phase: PhaseId
  readonly owner: string
  readonly start: number
  readonly end: number
  readonly progress: number
  readonly milestone?: boolean
  readonly dependsOn?: readonly string[]
  readonly critical?: boolean
}

export const SCHEDULE_DAYS = 120
export const TODAY_DAY = 44
export const FIRST_DAY_UTC = Date.UTC(2026, 5, 1) // Jun 1, 2026
const DAY_MS = 86_400_000

const shortDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
})
const dayOnlyFormatter = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  timeZone: "UTC",
})
const monthYearFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
})

export const PHASES: readonly PhaseMeta[] = [
  { id: "discovery", label: "Discovery", darkColor: rawColor("#38bdf8"), lightColor: rawColor("#0284c7") },
  { id: "design", label: "Design", darkColor: rawColor("#a78bfa"), lightColor: rawColor("#7c3aed") },
  { id: "engineering", label: "Engineering", darkColor: rawColor("#34d399"), lightColor: rawColor("#059669") },
  { id: "launch", label: "Launch", darkColor: rawColor("#fbbf24"), lightColor: rawColor("#d97706") },
]

export const PHASE_MAP: Readonly<Record<PhaseId, PhaseMeta>> = {
  discovery: PHASES[0],
  design: PHASES[1],
  engineering: PHASES[2],
  launch: PHASES[3],
}

export function phaseColor(phase: PhaseId, light: boolean): RawColor {
  const meta = PHASE_MAP[phase]
  return light ? meta.lightColor : meta.darkColor
}

const INITIAL_TASKS: readonly GanttTask[] = [
  // Discovery
  { id: "brief", title: "Product brief & scope", phase: "discovery", owner: "Lin", start: 0, end: 11, progress: 1, critical: true },
  { id: "audit", title: "Host API & renderer audit", phase: "discovery", owner: "Ken", start: 3, end: 17, progress: 1, dependsOn: ["brief"] },
  { id: "interviews", title: "Developer interviews", phase: "discovery", owner: "Maya", start: 6, end: 21, progress: 1 },
  { id: "synthesis", title: "Architecture RFC", phase: "discovery", owner: "Lin", start: 11, end: 25, progress: 1, dependsOn: ["brief"], critical: true },
  { id: "risks", title: "Latency & GPU budget", phase: "discovery", owner: "Sam", start: 16, end: 30, progress: 1, dependsOn: ["audit"] },
  { id: "spec-lock", title: "Spec Sign-off", phase: "discovery", owner: "Lin", start: 25, end: 26, progress: 1, milestone: true, dependsOn: ["synthesis"], critical: true },

  // Design
  { id: "tokens", title: "Design tokens & themes", phase: "design", owner: "Maya", start: 20, end: 34, progress: 1, dependsOn: ["interviews"] },
  { id: "windowing", title: "SafeArea & title bar spec", phase: "design", owner: "Maya", start: 26, end: 40, progress: 1, dependsOn: ["spec-lock"], critical: true },
  { id: "motion", title: "Gesture & spring curves", phase: "design", owner: "Nora", start: 29, end: 45, progress: 0.92, dependsOn: ["tokens"] },
  { id: "components", title: "Component kit review", phase: "design", owner: "Maya", start: 35, end: 50, progress: 0.65, dependsOn: ["windowing"] },
  { id: "a11y-spec", title: "Accessibility tree spec", phase: "design", owner: "Iris", start: 38, end: 52, progress: 0.45, dependsOn: ["windowing"] },
  { id: "design-freeze", title: "Design Freeze", phase: "design", owner: "Maya", start: 50, end: 51, progress: 0.5, milestone: true, dependsOn: ["components"], critical: true },

  // Engineering
  { id: "shell", title: "Native window & tray host", phase: "engineering", owner: "Ken", start: 40, end: 64, progress: 0.35, dependsOn: ["windowing"], critical: true },
  { id: "layout", title: "Viewport layout protocol", phase: "engineering", owner: "Sam", start: 41, end: 62, progress: 0.28, dependsOn: ["risks"] },
  { id: "shaders", title: "WebGPU & Metal shaders", phase: "engineering", owner: "Sam", start: 46, end: 74, progress: 0.12, dependsOn: ["layout"] },
  { id: "text-engine", title: "Subpixel text & shaping", phase: "engineering", owner: "Ken", start: 50, end: 76, progress: 0, dependsOn: ["design-freeze"] },
  { id: "charts", title: "GPU M4 telemetry engine", phase: "engineering", owner: "Nora", start: 55, end: 81, progress: 0, dependsOn: ["shaders"] },
  { id: "worker-md", title: "Worker Markdown streaming", phase: "engineering", owner: "Iris", start: 58, end: 83, progress: 0, dependsOn: ["text-engine"] },
  { id: "a11y-bridge", title: "OS accessibility bridge", phase: "engineering", owner: "Iris", start: 64, end: 86, progress: 0, dependsOn: ["shell", "a11y-spec"], critical: true },
  { id: "packaging", title: "macOS / Win / Linux bundles", phase: "engineering", owner: "Ken", start: 72, end: 94, progress: 0, dependsOn: ["a11y-bridge"], critical: true },

  // Launch
  { id: "alpha", title: "Private Alpha", phase: "launch", owner: "Lin", start: 84, end: 85, progress: 0, milestone: true, dependsOn: ["charts", "worker-md"] },
  { id: "beta", title: "Public beta & golden apps", phase: "launch", owner: "Nora", start: 85, end: 101, progress: 0, dependsOn: ["alpha"] },
  { id: "perf-pass", title: "120Hz frame-pacing audit", phase: "launch", owner: "Sam", start: 90, end: 104, progress: 0, dependsOn: ["packaging"], critical: true },
  { id: "docs", title: "Interactive docs & guides", phase: "launch", owner: "Maya", start: 92, end: 108, progress: 0, dependsOn: ["beta"] },
  { id: "qa", title: "Cross-OS regression pass", phase: "launch", owner: "Iris", start: 101, end: 112, progress: 0, dependsOn: ["perf-pass", "beta"], critical: true },
  { id: "release", title: "Sunglint 1.0 Release", phase: "launch", owner: "Lin", start: 112, end: 113, progress: 0, milestone: true, dependsOn: ["qa"], critical: true },
  { id: "postmortem", title: "Launch telemetry & retro", phase: "launch", owner: "Lin", start: 113, end: 120, progress: 0, dependsOn: ["release"] },
]

export function createInitialTasks(): GanttTask[] {
  return INITIAL_TASKS.map(task => ({ ...task }))
}

export function dateAt(day: number): number {
  return FIRST_DAY_UTC + Math.round(day) * DAY_MS
}

export function formatShortDate(day: number): string {
  return shortDateFormatter.format(dateAt(day))
}

export function formatDayNumber(day: number): string {
  return dayOnlyFormatter.format(dateAt(day))
}

export function formatMonthYear(day: number): string {
  return monthYearFormatter.format(dateAt(day))
}

export function isWeekend(day: number): boolean {
  const dow = new Date(dateAt(day)).getUTCDay()
  return dow === 0 || dow === 6
}

export function describeTask(task: GanttTask): string {
  const startLabel = formatShortDate(task.start)
  if (task.milestone) {
    return `${task.title} · Milestone · ${startLabel} · ${task.owner}`
  }
  const duration = Math.max(1, task.end - task.start)
  const endLabel = formatShortDate(task.end - 1)
  const pct = Math.round(task.progress * 100)
  return `${task.title} · ${startLabel} – ${endLabel} (${duration}d · ${pct}%) · ${task.owner}`
}

export interface MonthSpan {
  readonly startDay: number
  readonly endDay: number
  readonly label: string
}

/** Precomputed month boundaries across the schedule window for the two-tier header. */
export const SCHEDULE_MONTHS: readonly MonthSpan[] = (() => {
  const spans: MonthSpan[] = []
  let start = 0
  let currentMonth = new Date(dateAt(0)).getUTCMonth()
  for (let day = 1; day <= SCHEDULE_DAYS; day++) {
    const m = day < SCHEDULE_DAYS ? new Date(dateAt(day)).getUTCMonth() : -1
    if (m !== currentMonth) {
      spans.push({ startDay: start, endDay: day, label: formatMonthYear(start) })
      start = day
      currentMonth = m
    }
  }
  return spans
})()
