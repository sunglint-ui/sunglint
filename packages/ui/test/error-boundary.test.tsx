import { describe, expect, test } from "bun:test"
import {
  Col, ErrorBoundary, Show, Text, catchError, createEffect, createMemo, createRoot, createSignal, onCleanup,
} from "@sunglint/ui"
import { FineTree, createComponent } from "@sunglint/ui/host"

function collectTexts(node: { spec: { kind: string; props: unknown }; layoutChildren: readonly any[] }): string[] {
  const out: string[] = []
  if (node.spec.kind === "text") {
    const text = (node.spec.props as { text?: string }).text
    if (text !== undefined) out.push(text)
  }
  for (const child of node.layoutChildren) out.push(...collectTexts(child))
  return out
}

describe("catchError and ErrorBoundary", () => {
  test("catchError catches synchronous and reactive descendant errors and cleans up partial owners", () => {
    const errors: string[] = []
    let cleaned = 0

    createRoot(dispose => {
      const [bad, setBad] = createSignal(false)
      catchError(() => {
        onCleanup(() => { cleaned++ })
        createEffect(() => {
          if (bad()) throw new Error("reactive-boom")
        })
      }, err => {
        errors.push((err as Error).message)
      })
      expect(errors).toEqual([])
      setBad(true)
      expect(errors).toEqual(["reactive-boom"])
      dispose()
    })
    expect(cleaned).toBe(1)

    const syncErrors: string[] = []
    let syncCleaned = 0
    createRoot(dispose => {
      catchError(() => {
        onCleanup(() => { syncCleaned++ })
        throw new Error("sync-boom")
      }, err => {
        syncErrors.push((err as Error).message)
      })
      dispose()
    })
    expect(syncErrors).toEqual(["sync-boom"])
    expect(syncCleaned).toBe(1)
  })

  test("ErrorBoundary catches synchronous setup errors while keeping siblings mounted and supports reset", () => {
    const tree = new FineTree()
    const observed: string[] = []
    let shouldThrow = true
    let resetBoundary: (() => void) | undefined
    let partialCleanups = 0

    function Flaky() {
      onCleanup(() => { partialCleanups++ })
      if (shouldThrow) throw new Error("setup-failure")
      return <Text text="Recovered" />
    }

    try {
      tree.mount(() => (
        <Col>
          <Text text="Header" />
          <ErrorBoundary
            onError={err => observed.push((err as Error).message)}
            fallback={(err, reset) => {
              resetBoundary = reset
              return <Text text={`Fallback: ${(err as Error).message}`} />
            }}
          >
            <Flaky />
          </ErrorBoundary>
          <Text text="Footer" />
        </Col>
      ))

      expect(observed).toEqual(["setup-failure"])
      expect(partialCleanups).toBe(1)
      expect(collectTexts(tree.root)).toEqual(["Header", "Fallback: setup-failure", "Footer"])

      shouldThrow = false
      resetBoundary!()
      expect(collectTexts(tree.root)).toEqual(["Header", "Recovered", "Footer"])
    } finally {
      tree.dispose()
    }
  })

  test("ErrorBoundary catches post-mount reactive prop, memo, and effect errors without crashing the tree", () => {
    const tree = new FineTree()
    const [crashProp, setCrashProp] = createSignal(false)
    const [crashEffect, setCrashEffect] = createSignal(false)
    const [mode, setMode] = createSignal<"prop" | "effect">("prop")
    let resetFn: (() => void) | undefined
    let disposedCount = 0

    function ReactiveWidget() {
      onCleanup(() => { disposedCount++ })
      const label = createMemo(() => {
        if (mode() === "prop" && crashProp()) throw new Error("memo-crash")
        return "Healthy"
      })
      createEffect(() => {
        if (mode() === "effect" && crashEffect()) throw new Error("effect-crash")
      })
      return <Text text={label()} />
    }

    try {
      tree.mount(() => (
        <Col>
          <Text text="Shell" />
          <ErrorBoundary
            fallback={(err, reset) => {
              resetFn = reset
              return <Text text={`Caught: ${(err as Error).message}`} />
            }}
          >
            <Show when={true}>
              <ReactiveWidget />
            </Show>
          </ErrorBoundary>
        </Col>
      ))

      expect(collectTexts(tree.root)).toEqual(["Shell", "Healthy"])

      setCrashProp(true)
      expect(disposedCount).toBe(1)
      expect(collectTexts(tree.root)).toEqual(["Shell", "Caught: memo-crash"])

      setCrashProp(false)
      setMode("effect")
      resetFn!()
      expect(collectTexts(tree.root)).toEqual(["Shell", "Healthy"])

      setCrashEffect(true)
      tree.flushEffects()
      expect(disposedCount).toBe(2)
      expect(collectTexts(tree.root)).toEqual(["Shell", "Caught: effect-crash"])
    } finally {
      tree.dispose()
    }
  })

  test("fallback failure escalates to outer ErrorBoundary without infinite recursion", () => {
    const tree = new FineTree()
    function Broken(): never {
      throw new Error("inner-fail")
    }
    function BrokenFallback(): never {
      throw new Error("fallback-fail")
    }

    try {
      tree.mount(() => (
        <ErrorBoundary fallback={err => <Text text={`Outer: ${(err as Error).message}`} />}>
          <ErrorBoundary fallback={() => <BrokenFallback />}>
            <Broken />
          </ErrorBoundary>
        </ErrorBoundary>
      ))
      expect(collectTexts(tree.root)).toEqual(["Outer: fallback-fail"])
    } finally {
      tree.dispose()
    }
  })

  test("ErrorBoundary tracks dynamic children swaps and isolates errors in newly mounted components", () => {
    const tree = new FineTree()
    const [active, setActive] = createSignal<"ok" | "boom" | "ok2">("ok")
    let resetFn: (() => void) | undefined

    function Ok() { return <Text text="OK-1" /> }
    function Ok2() { return <Text text="OK-2" /> }
    function Boom(): never { throw new Error("swapped-boom") }

    try {
      tree.mount(() => (
        <ErrorBoundary fallback={(err, reset) => {
          resetFn = reset
          return <Text text={`Err: ${(err as Error).message}`} />
        }}>
          {active() === "ok"
            ? createComponent(Ok, {})
            : active() === "boom"
              ? createComponent(Boom, {})
              : createComponent(Ok2, {})}
        </ErrorBoundary>
      ))

      expect(collectTexts(tree.root)).toEqual(["OK-1"])
      setActive("boom")
      expect(collectTexts(tree.root)).toEqual(["Err: swapped-boom"])
      setActive("ok2")
      resetFn!()
      expect(collectTexts(tree.root)).toEqual(["OK-2"])
    } finally {
      tree.dispose()
    }
  })
})
