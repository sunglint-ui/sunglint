export type DesktopPlatform = "macos" | "windows" | "linux"

export interface CpuMetrics {
  readonly totalPct: number
  readonly userPct: number
  readonly sysPct: number
  readonly tempC: number
  readonly freqGHz: number
  readonly cores: readonly number[]
  readonly history: readonly number[]
}

export interface GpuMetrics {
  readonly utilPct: number
  readonly vramUsedGB: number
  readonly vramTotalGB: number
  readonly tempC: number
  readonly powerW: number
  readonly clockMHz: number
  readonly history: readonly number[]
}

export interface MemoryMetrics {
  readonly usedGB: number
  readonly totalGB: number
  readonly activeGB: number
  readonly wiredGB: number
  readonly compressedGB: number
  readonly swapUsedGB: number
  readonly history: readonly number[]
}

export interface DiskMetrics {
  readonly readMBs: number
  readonly writeMBs: number
  readonly usedGB: number
  readonly totalGB: number
  readonly iops: number
  readonly readHistory: readonly number[]
  readonly writeHistory: readonly number[]
}

export interface NetworkMetrics {
  readonly downMBs: number
  readonly upMBs: number
  readonly latencyMs: number
  readonly iface: string
  readonly ip: string
  readonly downHistory: readonly number[]
  readonly upHistory: readonly number[]
}

export interface SystemSnapshot {
  readonly cpu: CpuMetrics
  readonly gpu: GpuMetrics
  readonly memory: MemoryMetrics
  readonly disk: DiskMetrics
  readonly net: NetworkMetrics
  readonly uptimeSeconds: number
  readonly burstActive: boolean
}

export interface SystemMetricsSource {
  snapshot(): SystemSnapshot
  subscribe(listener: (snapshot: SystemSnapshot) => void): () => void
  triggerBurst(): void
  setPaused(paused: boolean): void
  isPaused(): boolean
  dispose(): void
}

export interface HostHardwareProfile {
  readonly chip: string
  readonly gpuName: string
  readonly iface: string
  readonly diskName: string
}

export function hostProfileForPlatform(platform: DesktopPlatform): HostHardwareProfile {
  switch (platform) {
    case "windows":
      return {
        chip: "Ryzen 9 9950X · 36 GB",
        gpuName: "RTX 4090 (D3D12)",
        iface: "Ethernet0",
        diskName: "NVMe C: 1 TB",
      }
    case "linux":
      return {
        chip: "EPYC 9354 · 36 GB",
        gpuName: "Radeon RX 7900 (Vulkan)",
        iface: "enp4s0",
        diskName: "/dev/nvme0n1",
      }
    default:
      return {
        chip: "Apple M4 Max · 36 GB",
        gpuName: "M4 Max 40-Core (Metal)",
        iface: "en0 (Wi-Fi 6E)",
        diskName: "APFS SSD 1 TB",
      }
  }
}

export interface MockSystemMetricsOptions {
  readonly intervalMs?: number
  readonly seed?: number
  /** Disable internal setInterval (useful for deterministic headless unit tests). */
  readonly manual?: boolean
}

const HISTORY_LENGTH = 36

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function pushBounded(list: number[], value: number): void {
  list.push(value)
  if (list.length > HISTORY_LENGTH) list.shift()
}

/**
 * Generates realistic, smoothly correlated simulated telemetry for CPU, GPU, Memory, Disk, and Network.
 * Used on web (where browsers sandbox host hardware counters) and as a fallback sampler.
 */
export function createMockSystemMetricsSource(
  options: MockSystemMetricsOptions = {},
): SystemMetricsSource & { step(): void } {
  const intervalMs = options.intervalMs ?? 800
  let rngState = (options.seed ?? 0x5f3759df) >>> 0
  const nextRand = (): number => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0
    return rngState / 0x100000000
  }

  let tick = 0
  let paused = false
  let burstTicks = 0
  let uptimeSeconds = 18 * 3600 + 42 * 60 + 15

  let cpuTotal = 28
  let gpuUtil = 22
  let memUsed = 20.8
  let diskRead = 96
  let diskWrite = 44
  let netDown = 18.4
  let netUp = 4.6

  const cpuHistory: number[] = []
  const gpuHistory: number[] = []
  const memHistory: number[] = []
  const diskReadHistory: number[] = []
  const diskWriteHistory: number[] = []
  const netDownHistory: number[] = []
  const netUpHistory: number[] = []

  let currentSnapshot: SystemSnapshot

  function computeSnapshot(): SystemSnapshot {
    const burst = burstTicks > 0
    const burstBoost = burst ? 1 : 0

    const waveA = Math.sin(tick * 0.27) * 6 + Math.cos(tick * 0.13) * 4
    const targetCpu = burst ? 84 + Math.sin(tick * 0.8) * 7 : 29 + waveA
    cpuTotal = clamp(cpuTotal * 0.65 + targetCpu * 0.35 + (nextRand() - 0.5) * 6, 6, 98)
    const sysPct = clamp(cpuTotal * (0.24 + nextRand() * 0.08), 2, 34)
    const userPct = clamp(cpuTotal - sysPct, 3, 92)
    const cores: number[] = []
    for (let i = 0; i < 8; i++) {
      const coreBias = i < 6 ? 1.06 : 0.72 // 6 P-cores + 2 E-cores
      const phase = Math.sin(tick * 0.4 + i * 0.9) * 14
      cores.push(Math.round(clamp(cpuTotal * coreBias + phase + (nextRand() - 0.5) * 10, 4, 99)))
    }

    const targetGpu = burst ? 88 + Math.cos(tick * 0.7) * 6 : 24 + Math.sin(tick * 0.21 + 1.1) * 9
    gpuUtil = clamp(gpuUtil * 0.62 + targetGpu * 0.38 + (nextRand() - 0.5) * 7, 4, 99)
    const vramTotalGB = 16
    const vramUsedGB = clamp(4.2 + (gpuUtil / 100) * 6.8 + Math.sin(tick * 0.12) * 0.35, 2.4, 15.2)

    const totalGB = 36
    const targetMem = burst ? 27.6 : 21.2 + Math.sin(tick * 0.08) * 1.1
    memUsed = clamp(memUsed * 0.84 + targetMem * 0.16 + (nextRand() - 0.5) * 0.35, 12, 34.4)
    const wiredGB = clamp(5.1 + burstBoost * 0.9 + (nextRand() - 0.5) * 0.12, 4.2, 8.5)
    const compressedGB = clamp(2.1 + burstBoost * 1.4 + Math.sin(tick * 0.15) * 0.3, 0.8, 6.2)
    const activeGB = clamp(memUsed - wiredGB - compressedGB, 5, 24)
    const swapUsedGB = memUsed > 26 ? Number(((memUsed - 25.5) * 0.45).toFixed(1)) : 0.4

    const targetRead = burst ? 580 + nextRand() * 240 : 88 + Math.max(0, Math.sin(tick * 0.35)) * 110
    const targetWrite = burst ? 310 + nextRand() * 140 : 42 + Math.max(0, Math.cos(tick * 0.29)) * 68
    diskRead = clamp(diskRead * 0.52 + targetRead * 0.48 + (nextRand() - 0.5) * 24, 4, 1250)
    diskWrite = clamp(diskWrite * 0.52 + targetWrite * 0.48 + (nextRand() - 0.5) * 18, 2, 760)
    const iops = Math.round((diskRead + diskWrite) * 18 + 640)

    const targetDown = burst ? 94 + nextRand() * 42 : 16 + Math.max(0, Math.sin(tick * 0.31 + 0.5)) * 24
    const targetUp = burst ? 26 + nextRand() * 14 : 4.2 + Math.max(0, Math.cos(tick * 0.24)) * 7.5
    netDown = clamp(netDown * 0.55 + targetDown * 0.45 + (nextRand() - 0.5) * 4.5, 0.4, 240)
    netUp = clamp(netUp * 0.55 + targetUp * 0.45 + (nextRand() - 0.5) * 1.8, 0.2, 85)
    const latencyMs = Math.round(clamp(10 + (burst ? 9 : 0) + Math.sin(tick * 0.3) * 2.5 + nextRand() * 3, 6, 48))

    pushBounded(cpuHistory, Number(cpuTotal.toFixed(1)))
    pushBounded(gpuHistory, Number(gpuUtil.toFixed(1)))
    pushBounded(memHistory, Number(((memUsed / totalGB) * 100).toFixed(1)))
    pushBounded(diskReadHistory, Number(diskRead.toFixed(1)))
    pushBounded(diskWriteHistory, Number(diskWrite.toFixed(1)))
    pushBounded(netDownHistory, Number(netDown.toFixed(1)))
    pushBounded(netUpHistory, Number(netUp.toFixed(1)))

    tick += 1
    uptimeSeconds += Math.max(1, Math.round(intervalMs / 1000))
    if (burstTicks > 0) burstTicks -= 1

    return {
      cpu: {
        totalPct: Math.round(cpuTotal),
        userPct: Math.round(userPct),
        sysPct: Math.round(sysPct),
        tempC: Math.round(44 + cpuTotal * 0.46),
        freqGHz: Number((2.4 + (cpuTotal / 100) * 1.9).toFixed(2)),
        cores,
        history: [...cpuHistory],
      },
      gpu: {
        utilPct: Math.round(gpuUtil),
        vramUsedGB: Number(vramUsedGB.toFixed(1)),
        vramTotalGB,
        tempC: Math.round(41 + gpuUtil * 0.38),
        powerW: Math.round(9 + gpuUtil * 0.48),
        clockMHz: Math.round(620 + gpuUtil * 11.4),
        history: [...gpuHistory],
      },
      memory: {
        usedGB: Number(memUsed.toFixed(1)),
        totalGB,
        activeGB: Number(activeGB.toFixed(1)),
        wiredGB: Number(wiredGB.toFixed(1)),
        compressedGB: Number(compressedGB.toFixed(1)),
        swapUsedGB,
        history: [...memHistory],
      },
      disk: {
        readMBs: Math.round(diskRead),
        writeMBs: Math.round(diskWrite),
        usedGB: 418,
        totalGB: 1000,
        iops,
        readHistory: [...diskReadHistory],
        writeHistory: [...diskWriteHistory],
      },
      net: {
        downMBs: Number(netDown.toFixed(1)),
        upMBs: Number(netUp.toFixed(1)),
        latencyMs,
        iface: "en0",
        ip: "192.168.1.42",
        downHistory: [...netDownHistory],
        upHistory: [...netUpHistory],
      },
      uptimeSeconds,
      burstActive: burst,
    }
  }

  // Warm up rolling history so sparklines render full curves on frame 1.
  for (let i = 0; i < HISTORY_LENGTH; i++) {
    currentSnapshot = computeSnapshot()
  }

  const listeners = new Set<(snapshot: SystemSnapshot) => void>()

  function step(): void {
    currentSnapshot = computeSnapshot()
    for (const listener of listeners) {
      listener(currentSnapshot)
    }
  }

  const timer = options.manual
    ? undefined
    : setInterval(() => {
        if (!paused) step()
      }, intervalMs)

  return {
    snapshot: () => currentSnapshot,
    subscribe(listener) {
      listeners.add(listener)
      listener(currentSnapshot)
      return () => {
        listeners.delete(listener)
      }
    },
    triggerBurst() {
      burstTicks = Math.max(5, Math.round(4000 / intervalMs))
      paused = false
      step()
    },
    setPaused(next) {
      paused = next
    },
    isPaused: () => paused,
    step,
    dispose() {
      if (timer !== undefined) clearInterval(timer)
      listeners.clear()
    },
  }
}

export function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor((totalSeconds % 86_400) / 3600)
  const mins = Math.floor((totalSeconds % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  return `${hours}h ${String(mins).padStart(2, "0")}m`
}
