import { directSpatialWorldBounds, queryDirectSpatial } from "../render/direct-spatial"
import { SPATIAL_OUT_WORDS, type SharedSceneBackend } from "./shared-scene-bridge"
import type { ViewConnection, ViewHost } from "./host"
import type { HostNode, OverlayNode } from "./tree-nodes"
import type { Bounds, RectProps } from "./views"

interface DirectConnectionEntry {
  node: HostNode
  connect: RectProps["connect"]
  value: ViewConnection
  order: number
  observed: boolean
  externalRead: boolean
  hasLast: boolean
  lastM0: number; lastM1: number; lastM2: number; lastM3: number; lastM4: number; lastM5: number
  lastW: number; lastH: number
}

export interface ViewConnectionHost {
  readonly getRoot: () => HostNode
  readonly getBackend: () => SharedSceneBackend | undefined
  readonly viewHost: (node: HostNode, bounds: () => Bounds, transformBounds?: (bounds: Bounds) => Bounds) => ViewHost
  readonly computeWorldBounds: (node: HostNode, local?: Bounds) => Bounds
  readonly onConnectAttached: (node: HostNode) => void
}

/** Manages `Rect.connect` `ViewConnection` lifecycle and incremental world-transform reposition delivery. */
export function createViewConnectionManager(host: ViewConnectionHost) {
  const connections = new Map<HostNode, DirectConnectionEntry>()
  const pendingConnections = new Set<HostNode>()
  const externalReadConnections = new Set<DirectConnectionEntry>()
  const spatialOut = new Float64Array(SPATIAL_OUT_WORDS)
  let nextConnectionOrder = 0
  let repositioningNode: HostNode | undefined, repositioningValid = false

  function disconnect(node: HostNode): void {
    const conn = connections.get(node)
    if (!conn) return
    connections.delete(node); pendingConnections.delete(node); externalReadConnections.delete(conn)
    conn.value.dispose()
  }

  function sync(node: HostNode): void {
    if (node.spec.kind !== "rect") return
    const connect = node.spec.props.connect
    if (connections.get(node)?.connect === connect) return
    disconnect(node)
    if (!connect) return
    host.onConnectAttached(node)
    let readDuringConnect = false, entryRef: DirectConnectionEntry | undefined
    const bounds = (local?: Bounds) => {
      const entry = entryRef
      if (repositioningNode === node) {
        if (entry && !entry.observed) { entry.observed = true; externalReadConnections.delete(entry) }
      } else if (entry) {
        if (!entry.externalRead) { entry.externalRead = true; if (!entry.observed) externalReadConnections.add(entry) }
      } else readDuringConnect = true
      return host.computeWorldBounds(node, local)
    }
    const created: DirectConnectionEntry = {
      node, connect, value: connect(host.viewHost(node, bounds, bounds)), order: ++nextConnectionOrder,
      observed: false, externalRead: readDuringConnect, hasLast: false,
      lastM0: 1, lastM1: 0, lastM2: 0, lastM3: 1, lastM4: 0, lastM5: 0, lastW: 0, lastH: 0,
    }
    entryRef = created
    connections.set(node, created)
    if (readDuringConnect) externalReadConnections.add(created)
    pendingConnections.add(node)
  }

  function publish(
    surfaceChanged: boolean, geometryChanged: boolean, movedNodes?: readonly HostNode[], movedOverlays?: readonly OverlayNode[],
  ): void {
    if (connections.size === 0) return
    const hasMoved = Boolean(movedNodes?.length || movedOverlays?.length)
    if (!surfaceChanged && !geometryChanged && pendingConnections.size === 0 && !hasMoved) return
    const backend = host.getBackend()
    if (!backend) return
    const visitEntry = (entry: DirectConnectionEntry): void => {
      pendingConnections.delete(entry.node)
      if (!entry.value.reposition) return
      const { node } = entry
      const ok = queryDirectSpatial(node, backend, spatialOut)
      const m0 = ok ? spatialOut[0] : 1, m1 = ok ? spatialOut[1] : 0, m2 = ok ? spatialOut[2] : 0
      const m3 = ok ? spatialOut[3] : 1, m4 = ok ? spatialOut[4] : node.bounds.x, m5 = ok ? spatialOut[5] : node.bounds.y
      const sw = ok ? spatialOut[6] : node.bounds.width, sh = ok ? spatialOut[7] : node.bounds.height
      const moved = !entry.hasLast || entry.lastM0 !== m0 || entry.lastM1 !== m1 || entry.lastM2 !== m2 ||
        entry.lastM3 !== m3 || entry.lastM4 !== m4 || entry.lastM5 !== m5 || entry.lastW !== sw || entry.lastH !== sh
      if (surfaceChanged || (!entry.observed && entry.externalRead) || moved) {
        entry.hasLast = true
        entry.lastM0 = m0; entry.lastM1 = m1; entry.lastM2 = m2; entry.lastM3 = m3; entry.lastM4 = m4; entry.lastM5 = m5
        entry.lastW = sw; entry.lastH = sh
        repositioningNode = node; repositioningValid = ok
        entry.value.reposition()
        repositioningValid = false
      }
    }
    try {
      const mainRoot = host.getRoot(), mainRootKids = mainRoot.layoutChildren
      const coversMainRoot = !geometryChanged && movedNodes !== undefined && (
        movedNodes.includes(mainRoot) || (mainRootKids.length === 1 && !connections.has(mainRoot) && movedNodes.includes(mainRootKids[0]))
      )
      if (!surfaceChanged && !geometryChanged && !coversMainRoot && (pendingConnections.size > 0 || hasMoved)) {
        const seen = new Set<HostNode>(), matched: DirectConnectionEntry[] = []
        const walk = (n: HostNode): void => {
          if (seen.has(n)) return
          seen.add(n)
          const entry = connections.get(n)
          if (entry) matched.push(entry)
          const kids = n.paintChildren ?? n.layoutChildren
          for (let i = 0; i < kids.length; i++) walk(kids[i])
        }
        if (movedNodes) for (let i = 0; i < movedNodes.length; i++) walk(movedNodes[i])
        if (movedOverlays) for (let i = 0; i < movedOverlays.length; i++) walk(movedOverlays[i].root)
        for (const pendingNode of pendingConnections) {
          if (!seen.has(pendingNode)) { const e = connections.get(pendingNode); if (e) { seen.add(pendingNode); matched.push(e) } }
        }
        for (const entry of externalReadConnections) {
          if (!entry.observed && entry.externalRead && !seen.has(entry.node)) { seen.add(entry.node); matched.push(entry) }
        }
        if (matched.length > 1) {
          for (let i = 1; i < matched.length; i++) {
            if (matched[i].order < matched[i - 1].order) { matched.sort((a, b) => a.order - b.order); break }
          }
        }
        for (let i = 0; i < matched.length; i++) visitEntry(matched[i])
        return
      }
      for (const entry of connections.values()) visitEntry(entry)
    } finally { repositioningNode = undefined; repositioningValid = false }
  }

  function clear(): void {
    for (const conn of Array.from(connections.values())) conn.value.dispose()
    connections.clear(); pendingConnections.clear(); externalReadConnections.clear()
  }

  function repositioningBounds(node: HostNode, local?: Bounds): Bounds | undefined {
    return repositioningNode === node && repositioningValid
      ? directSpatialWorldBounds(node, spatialOut, local)
      : undefined
  }

  return { sync, disconnect, publish, clear, repositioningBounds }
}
