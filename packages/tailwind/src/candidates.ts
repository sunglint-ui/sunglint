import { __unstable__loadDesignSystem as loadDesignSystem } from "tailwindcss"

type DesignSystem = Awaited<ReturnType<typeof loadDesignSystem>>
export type UtilityNode = ReturnType<DesignSystem["compileAstNodes"]>[number]["node"]
export type UtilityRule = Extract<UtilityNode, { kind: "rule" }>

const candidateBudget = 4096

export function isUtilityMetadata(node: UtilityNode): boolean {
  // Tailwind removes these when it serializes a stylesheet. They carry no declarations for the view.
  return node.kind === "at-root" || node.kind === "comment" ||
    (node.kind === "declaration" && (node.property === "--tw-sort" || node.value === undefined))
}

/** Tailwind 4.3.5's design system gives us synchronous, ordered utilities without accumulating a stylesheet. */
export async function prepareCandidates(css: string) {
  let designSystem = await loadDesignSystem(css)
  let candidateCount = 0
  let refreshing = false

  return (utilities: string[]): UtilityNode[] => {
    // Tailwind memoizes candidate parsing and expansion. Release the old cache between compilation batches.
    candidateCount += utilities.length
    if (!refreshing && candidateCount >= candidateBudget) {
      refreshing = true
      void loadDesignSystem(css).then(next => {
        designSystem = next
        candidateCount = 0
        refreshing = false
      }).catch(() => {
        refreshing = false
      })
    }

    const order = designSystem.getClassOrder(utilities)
    const ordered = order.map(([utility, index]) => {
      if (index === null) throw new Error(`Cannot apply unknown utility class \`${utility}\``)
      return { utility, index }
    })
    ordered.sort((a, b) => a.index < b.index ? -1 : a.index > b.index ? 1 : 0)

    const declarations: UtilityNode[] = []
    for (const { utility } of ordered) {
      for (const candidate of designSystem.parseCandidate(utility)) {
        for (const { node } of designSystem.compileAstNodes(candidate)) {
          // Drop the generated class selector and keep the declarations and nested variants.
          if (node.kind === "rule") declarations.push(...node.nodes)
        }
      }
    }
    return declarations
  }
}
