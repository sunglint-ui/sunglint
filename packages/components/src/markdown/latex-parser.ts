/**
 * Pure TypeScript LaTeX math lexer and recursive-descent parser.
 *
 * Total, deterministic, and depth-bounded: never throws on arbitrary or partial streaming TeX.
 */

export type MathOpKind = "bin" | "rel" | "punct" | "open" | "close"

export type MathFontVariant = "rm" | "bf" | "it" | "sf" | "tt" | "bb" | "cal" | "frak" | "text"

export type MathAccentKind =
  | "hat" | "widehat" | "bar" | "overline" | "underline" | "vec"
  | "tilde" | "widetilde" | "dot" | "ddot" | "acute" | "grave"
  | "check" | "breve" | "overbrace" | "underbrace" | "boxed"
  | "cancel" | "bcancel" | "xcancel"

export type MathExtensibleArrowKind =
  | "right" | "left" | "Right" | "Left" | "leftrightarrow" | "hookright"

export type MathLineSep = "none" | "solid" | "dashed"

export type MathNode =
  | { readonly type: "row"; readonly children: readonly MathNode[] }
  | { readonly type: "ord"; readonly text: string; readonly italic?: boolean }
  | { readonly type: "op"; readonly text: string; readonly kind: MathOpKind }
  | {
    readonly type: "bigop"
    readonly symbol: string
    readonly limitsMode: "auto" | "limits" | "nolimits"
    readonly isIntegral?: boolean
    readonly textOp?: boolean
  }
  | { readonly type: "script"; readonly base: MathNode; readonly sup?: MathNode; readonly sub?: MathNode }
  | { readonly type: "stack"; readonly base: MathNode; readonly over?: MathNode; readonly under?: MathNode }
  | { readonly type: "xarrow"; readonly kind: MathExtensibleArrowKind; readonly sup?: MathNode; readonly sub?: MathNode }
  | {
    readonly type: "frac"
    readonly num: MathNode
    readonly den: MathNode
    readonly barThickness?: number
    readonly style?: "auto" | "display" | "text"
  }
  | { readonly type: "sqrt"; readonly index?: MathNode; readonly body: MathNode }
  | { readonly type: "delim"; readonly left: string; readonly right: string; readonly body: MathNode }
  | {
    readonly type: "matrix"
    readonly env: string
    readonly rows: readonly (readonly MathNode[])[]
    readonly left: string
    readonly right: string
    readonly align?: readonly ("l" | "c" | "r")[]
    readonly colSeps?: readonly MathLineSep[]
    readonly rowSeps?: readonly MathLineSep[]
  }
  | { readonly type: "accent"; readonly kind: MathAccentKind; readonly body: MathNode }
  | { readonly type: "style"; readonly variant: MathFontVariant; readonly body: MathNode }
  | { readonly type: "color"; readonly color: string; readonly body: MathNode }
  | { readonly type: "space"; readonly em: number }
  | { readonly type: "phantom"; readonly body: MathNode }
  | { readonly type: "tag"; readonly label: MathNode; readonly starred: boolean }

type Token =
  | { readonly kind: "cmd"; readonly value: string }
  | { readonly kind: "char"; readonly value: string }
  | { readonly kind: "space" }
  | { readonly kind: "lbrace" }
  | { readonly kind: "rbrace" }
  | { readonly kind: "sup" }
  | { readonly kind: "sub" }
  | { readonly kind: "amp" }
  | { readonly kind: "newline" }

const MAX_PARSE_DEPTH = 64

// ---------------------------------------------------------------------------
// Symbol & Operator tables
// ---------------------------------------------------------------------------
const GREEK_LOWER: Readonly<Record<string, string>> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", omicron: "ο", pi: "π", varpi: "ϖ",
  rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ",
  phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
}

const GREEK_UPPER: Readonly<Record<string, string>> = {
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ",
  Pi: "Π", Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
}

const ORD_SYMBOLS: Readonly<Record<string, string>> = {
  infty: "∞", partial: "∂", nabla: "∇", hbar: "ℏ", ell: "ℓ", wp: "℘",
  Re: "ℜ", Im: "ℑ", aleph: "ℵ", beth: "ℶ", emptyset: "∅", varnothing: "∅",
  forall: "∀", exists: "∃", nexists: "∄", neg: "¬", lnot: "¬",
  top: "⊤", bot: "⊥", angle: "∠", measuredangle: "∡", triangle: "△",
  square: "□", diamond: "◇", lozenge: "◊", clubsuit: "♣", diamondsuit: "♢",
  heartsuit: "♡", spadesuit: "♠", flat: "♭", natural: "♮", sharp: "♯",
  checkmark: "✓", degree: "°", prime: "′", backprime: "‵",
  ldots: "…", dots: "…", cdots: "⋯", vdots: "⋮", ddots: "⋱",
  imath: "ı", jmath: "ȷ", eth: "ð", S: "§", P: "¶", dag: "†", ddag: "‡",
  copyright: "©", pounds: "£",
  // Escaped printable symbols
  "%": "%", $: "$", "&": "&", "#": "#", _: "_",
}

const BIN_OPERATORS: Readonly<Record<string, string>> = {
  pm: "±", mp: "∓", times: "×", div: "÷", cdot: "·", ast: "∗", star: "⋆",
  circ: "∘", bullet: "∙", oplus: "⊕", ominus: "⊖", otimes: "⊗", oslash: "⊘", odot: "⊙",
  cap: "∩", cup: "∪", uplus: "⊎", sqcap: "⊓", sqcup: "⊔",
  wedge: "∧", land: "∧", vee: "∨", lor: "∨", setminus: "∖", smallsetminus: "∖",
  wr: "≀", bigtriangleup: "△", bigtriangledown: "▽", triangleleft: "◁", triangleright: "▷",
  amalg: "⨿", dagger: "†", ddagger: "‡",
}

const REL_OPERATORS: Readonly<Record<string, string>> = {
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  equiv: "≡", approx: "≈", sim: "∼", simeq: "≃", cong: "≅", propto: "∝",
  ll: "≪", gg: "≫", prec: "≺", preceq: "⪯", succ: "≻", succeq: "⪰",
  subset: "⊂", subseteq: "⊆", supset: "⊃", supseteq: "⊇", nsubset: "⊄",
  in: "∈", notin: "∉", ni: "∋", owns: "∋",
  perp: "⊥", parallel: "∥", mid: "∣", nmid: "∤",
  vdash: "⊢", dashv: "⊣", models: "⊨", bowtie: "⋈", smile: "⌣", frown: "⌢",
  asymp: "≍", doteq: "≐",
  // Arrows
  to: "→", rightarrow: "→", gets: "←", leftarrow: "←", leftrightarrow: "↔",
  Rightarrow: "⇒", implies: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", iff: "⇔",
  longrightarrow: "⟶", longleftarrow: "⟵", longleftrightarrow: "⟷",
  Longrightarrow: "⟹", Longleftarrow: "⟸", Longleftrightarrow: "⟺",
  mapsto: "↦", longmapsto: "⟼", hookrightarrow: "↪", hookleftarrow: "↩",
  uparrow: "↑", downarrow: "↓", updownarrow: "↕", Uparrow: "⇑", Downarrow: "⇓",
  nearrow: "↗", searrow: "↘", swarrow: "↙", nwarrow: "↖",
  rightleftharpoons: "⇌", leadsto: "⇝",
}

const BIG_OPERATORS: Readonly<Record<string, { symbol: string; isIntegral?: boolean }>> = {
  sum: { symbol: "∑" },
  prod: { symbol: "∏" },
  coprod: { symbol: "∐" },
  int: { symbol: "∫", isIntegral: true },
  iint: { symbol: "∬", isIntegral: true },
  iiint: { symbol: "∭", isIntegral: true },
  oint: { symbol: "∮", isIntegral: true },
  bigcup: { symbol: "⋃" },
  bigcap: { symbol: "⋂" },
  bigvee: { symbol: "⋁" },
  bigwedge: { symbol: "⋀" },
  bigoplus: { symbol: "⨁" },
  bigotimes: { symbol: "⨂" },
  bigodot: { symbol: "⨀" },
  bigsqcup: { symbol: "⨆" },
  biguplus: { symbol: "⨄" },
}

const TEXT_LIMIT_OPS = new Set(["lim", "limsup", "liminf", "sup", "inf", "max", "min", "argmax", "argmin", "det", "gcd", "Pr"])
const TEXT_INLINE_OPS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc",
  "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "coth",
  "log", "ln", "lg", "exp", "arg", "deg", "dim", "hom", "ker", "mod", "bmod", "pmod",
])

const DELIMITER_CMD: Readonly<Record<string, string>> = {
  "(": "(", ")": ")", "[": "[", "]": "]",
  "{": "{", "}": "}", lbrace: "{", rbrace: "}",
  "|": "|", vert: "|", lvert: "|", rvert: "|",
  Vert: "‖", lVert: "‖", rVert: "‖",
  langle: "⟨", rangle: "⟩",
  lfloor: "⌊", rfloor: "⌋", lceil: "⌈", rceil: "⌉",
  backslash: "\\", "/": "/", ".": "",
}

const SPACE_CMD: Readonly<Record<string, number>> = {
  ",": 0.167, thinspace: 0.167,
  ":": 0.222, ">": 0.222, medspace: 0.222,
  ";": 0.278, thickspace: 0.278,
  "!": -0.167, negthinspace: -0.167,
  " ": 0.32, enspace: 0.5, enskip: 0.5,
  quad: 1.0, qquad: 2.0,
}

const ACCENT_CMD = new Set<MathAccentKind>([
  "hat", "widehat", "bar", "overline", "underline", "vec",
  "tilde", "widetilde", "dot", "ddot", "acute", "grave",
  "check", "breve", "overbrace", "underbrace", "boxed",
  "cancel", "bcancel", "xcancel",
])

const XARROW_CMD: Readonly<Record<string, MathExtensibleArrowKind>> = {
  xrightarrow: "right",
  xleftarrow: "left",
  xRightarrow: "Right",
  xLeftarrow: "Left",
  xleftrightarrow: "leftrightarrow",
  xhookrightarrow: "hookright",
}

const STYLE_CMD: Readonly<Record<string, MathFontVariant>> = {
  mathrm: "rm", rm: "rm", textrm: "text", text: "text", mbox: "text", hbox: "text",
  mathbf: "bf", bf: "bf", textbf: "bf", bm: "bf", boldsymbol: "bf",
  mathit: "it", it: "it", textit: "it",
  mathsf: "sf", sf: "sf", textsf: "sf",
  mathtt: "tt", tt: "tt", texttt: "tt",
  mathbb: "bb", Bbb: "bb",
  mathcal: "cal", cal: "cal",
  mathfrak: "frak", frak: "frak",
}

const MATRIX_DELIMS: Readonly<Record<string, readonly [string, string]>> = {
  matrix: ["", ""],
  smallmatrix: ["", ""],
  pmatrix: ["(", ")"],
  bmatrix: ["[", "]"],
  Bmatrix: ["{", "}"],
  vmatrix: ["|", "|"],
  Vmatrix: ["‖", "‖"],
  cases: ["{", ""],
  dcases: ["{", ""],
  aligned: ["", ""],
  align: ["", ""],
  "align*": ["", ""],
  gathered: ["", ""],
  gather: ["", ""],
  "gather*": ["", ""],
  equation: ["", ""],
  "equation*": ["", ""],
  split: ["", ""],
  array: ["", ""],
}

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------
function tokenizeLatex(input: string): Token[] {
  const tokens: Token[] = []
  const len = input.length
  let i = 0

  while (i < len) {
    const ch = input[i]
    // Comment `% ... \n`
    if (ch === "%") {
      while (i < len && input[i] !== "\n") i++
      continue
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      while (i < len && (input[i] === " " || input[i] === "\t" || input[i] === "\r" || input[i] === "\n")) i++
      tokens.push({ kind: "space" })
      continue
    }
    if (ch === "{") {
      tokens.push({ kind: "lbrace" })
      i++
      continue
    }
    if (ch === "}") {
      tokens.push({ kind: "rbrace" })
      i++
      continue
    }
    if (ch === "^") {
      tokens.push({ kind: "sup" })
      i++
      continue
    }
    if (ch === "_") {
      tokens.push({ kind: "sub" })
      i++
      continue
    }
    if (ch === "&") {
      tokens.push({ kind: "amp" })
      i++
      continue
    }
    if (ch === "\\") {
      i++
      if (i >= len) break
      const next = input[i]
      if (next === "\\") {
        tokens.push({ kind: "newline" })
        i++
        // Consume optional vertical spacing argument `\\[4pt]`
        if (i < len && input[i] === "[") {
          const close = input.indexOf("]", i + 1)
          if (close !== -1) i = close + 1
        }
        continue
      }
      if (next === "|") {
        tokens.push({ kind: "cmd", value: "Vert" })
        i++
        continue
      }
      if ((next >= "a" && next <= "z") || (next >= "A" && next <= "Z")) {
        const start = i
        while (i < len && ((input[i] >= "a" && input[i] <= "z") || (input[i] >= "A" && input[i] <= "Z"))) i++
        // Support starred variants like `\operatorname*`
        if (i < len && input[i] === "*") i++
        tokens.push({ kind: "cmd", value: input.slice(start, i) })
      } else {
        tokens.push({ kind: "cmd", value: next })
        i++
      }
      continue
    }
    tokens.push({ kind: "char", value: ch })
    i++
  }

  return tokens
}

// ---------------------------------------------------------------------------
// Recursive Descent Parser
// ---------------------------------------------------------------------------
function wrapRow(nodes: MathNode[]): MathNode {
  if (nodes.length === 1) return nodes[0]
  return { type: "row", children: nodes }
}

/** Parse a LaTeX math expression into a structured `MathNode` tree (total & never throws). */
export function parseLatex(source: string): MathNode {
  const tokens = tokenizeLatex(source)
  let pos = 0

  const peek = (): Token | undefined => tokens[pos]
  const next = (): Token | undefined => tokens[pos++]
  const skipSpaces = () => {
    while (pos < tokens.length && tokens[pos].kind === "space") pos++
  }

  function readRawBracedText(): string {
    skipSpaces()
    const tok = peek()
    if (!tok) return ""
    if (tok.kind !== "lbrace") {
      next()
      return tok.kind === "char" || tok.kind === "cmd" ? tok.value : ""
    }
    next() // consume `{`
    let depth = 1
    let out = ""
    while (pos < tokens.length && depth > 0) {
      const t = next()!
      if (t.kind === "lbrace") {
        depth++
        out += "{"
      } else if (t.kind === "rbrace") {
        depth--
        if (depth > 0) out += "}"
      } else if (t.kind === "space") {
        out += " "
      } else if (t.kind === "char") {
        out += t.value
      } else if (t.kind === "cmd") {
        if (ORD_SYMBOLS[t.value]) out += ORD_SYMBOLS[t.value]
        else if (t.value === " ") out += " "
        else out += t.value
      } else if (t.kind === "amp") {
        out += "&"
      } else if (t.kind === "sup") {
        out += "^"
      } else if (t.kind === "sub") {
        out += "_"
      }
    }
    return out
  }

  function readOptionalBracket(depth: number): MathNode | undefined {
    skipSpaces()
    const tok = peek()
    if (!tok || tok.kind !== "char" || tok.value !== "[") return undefined
    next() // consume `[`
    const items: MathNode[] = []
    while (pos < tokens.length) {
      const cur = peek()!
      if (cur.kind === "char" && cur.value === "]") {
        next()
        break
      }
      if (cur.kind === "rbrace") break
      const atom = parseScriptedAtom(depth + 1)
      if (atom) items.push(atom)
    }
    return wrapRow(items)
  }

  function readDelimiter(): string {
    skipSpaces()
    const tok = peek()
    if (!tok) return ""
    if (tok.kind === "char" && tok.value in DELIMITER_CMD) {
      next()
      return DELIMITER_CMD[tok.value]
    }
    if (tok.kind === "cmd" && tok.value in DELIMITER_CMD) {
      next()
      return DELIMITER_CMD[tok.value]
    }
    if (tok.kind === "char") {
      next()
      return tok.value
    }
    return ""
  }

  function parseGroup(
    depth: number,
    stop?: (tok: Token) => boolean,
  ): MathNode {
    if (depth > MAX_PARSE_DEPTH) return { type: "row", children: [] }
    const nodes: MathNode[] = []
    let infixOp: "over" | "choose" | null = null
    let infixLeft: MathNode[] | null = null

    while (pos < tokens.length) {
      const tok = peek()!
      if (tok.kind === "space") {
        next()
        continue
      }
      if (stop && stop(tok)) break
      if (tok.kind === "rbrace") break

      // Handle TeX infix `\over` and `\choose` inside groups.
      if (tok.kind === "cmd" && (tok.value === "over" || tok.value === "choose") && !infixOp) {
        next()
        infixOp = tok.value
        infixLeft = nodes.splice(0, nodes.length)
        continue
      }

      const atom = parseScriptedAtom(depth + 1)
      if (atom) nodes.push(atom)
    }

    if (infixOp && infixLeft) {
      const num = wrapRow(infixLeft)
      const den = wrapRow(nodes)
      if (infixOp === "choose") {
        return { type: "delim", left: "(", right: ")", body: { type: "frac", num, den, barThickness: 0 } }
      }
      return { type: "frac", num, den }
    }

    return wrapRow(nodes)
  }

  function parseRequiredArg(depth: number): MathNode {
    skipSpaces()
    if (depth > MAX_PARSE_DEPTH) return { type: "row", children: [] }
    const tok = peek()
    if (!tok) return { type: "row", children: [] }
    if (tok.kind === "lbrace") {
      next()
      const inner = parseGroup(depth + 1)
      if (peek()?.kind === "rbrace") next()
      return inner
    }
    return parseAtom(depth + 1) ?? { type: "row", children: [] }
  }

  function parseScriptedAtom(depth: number): MathNode | null {
    if (depth > MAX_PARSE_DEPTH) {
      next()
      return null
    }
    skipSpaces()
    const tok = peek()
    if (!tok) return null

    // Handle leading bare `^` or `_` (empty base).
    let base: MathNode
    if (tok.kind === "sup" || tok.kind === "sub") {
      base = { type: "ord", text: "" }
    } else {
      const parsed = parseAtom(depth + 1)
      if (!parsed) return null
      base = parsed
    }

    // Consume optional `\limits` or `\nolimits` right after a big operator.
    skipSpaces()
    if (base.type === "bigop") {
      const mod = peek()
      if (mod?.kind === "cmd" && (mod.value === "limits" || mod.value === "nolimits")) {
        next()
        base = { ...base, limitsMode: mod.value }
      }
    }

    let sup: MathNode | undefined
    let sub: MathNode | undefined
    while (pos < tokens.length) {
      skipSpaces()
      const nextTok = peek()
      if (!nextTok) break
      if (nextTok.kind === "sup") {
        next()
        const arg = parseRequiredArg(depth + 1)
        sup = sup ? { type: "row", children: [sup, arg] } : arg
      } else if (nextTok.kind === "sub") {
        next()
        const arg = parseRequiredArg(depth + 1)
        sub = sub ? { type: "row", children: [sub, arg] } : arg
      } else if (nextTok.kind === "char" && nextTok.value === "'") {
        // Prime shorthand `f'` / `f''` -> superscript prime(s)
        let primes = ""
        while (peek()?.kind === "char" && (peek() as { value: string }).value === "'") {
          next()
          primes += "′"
        }
        const primeNode: MathNode = { type: "ord", text: primes, italic: false }
        sup = sup ? { type: "row", children: [sup, primeNode] } : primeNode
      } else {
        break
      }
    }

    if (sup || sub) {
      return { type: "script", base, sup, sub }
    }
    return base
  }

  function parseEnvironment(envName: string, depth: number): MathNode {
    // Optional column spec for `array`, e.g. `\begin{array}{cc|c}` or `{|l:c|r|}`
    let align: ("l" | "c" | "r")[] | undefined
    let colSeps: MathLineSep[] | undefined
    if (envName === "array") {
      const spec = readRawBracedText()
      align = []
      const seps: MathLineSep[] = ["none"]
      for (const ch of spec) {
        if (ch === "l" || ch === "c" || ch === "r") {
          align.push(ch)
          seps.push("none")
        } else if (ch === "|") {
          seps[align.length] = "solid"
        } else if (ch === ":") {
          if (seps[align.length] === "none") seps[align.length] = "dashed"
        }
      }
      if (seps.some(s => s !== "none")) colSeps = seps
    } else if (envName === "cases" || envName === "dcases") {
      align = ["l", "l"]
    } else if (envName === "aligned" || envName === "align" || envName === "align*" || envName === "split") {
      align = ["r", "l", "r", "l", "r", "l"]
    }

    const rows: MathNode[][] = []
    const rowSeps: MathLineSep[] = ["none"]
    let currentRow: MathNode[] = []

    const consumeRowRules = () => {
      while (pos < tokens.length) {
        skipSpaces()
        const t = peek()
        if (t?.kind === "cmd" && (t.value === "hline" || t.value === "hdashline")) {
          next()
          rowSeps[rows.length] = t.value === "hdashline" ? "dashed" : "solid"
          continue
        }
        break
      }
    }

    const stopCell = (t: Token) =>
      t.kind === "amp" ||
      t.kind === "newline" ||
      (t.kind === "cmd" && (t.value === "end" || t.value === "hline" || t.value === "hdashline"))

    consumeRowRules()

    while (pos < tokens.length) {
      const cell = parseGroup(depth + 1, stopCell)
      const tok = peek()
      if (!tok) {
        if (!(cell.type === "row" && cell.children.length === 0) || currentRow.length > 0) {
          currentRow.push(cell)
        }
        break
      }
      if (tok.kind === "cmd" && (tok.value === "hline" || tok.value === "hdashline")) {
        if (!(cell.type === "row" && cell.children.length === 0) || currentRow.length > 0) {
          currentRow.push(cell)
          rows.push(currentRow)
          currentRow = []
          rowSeps.push("none")
        }
        consumeRowRules()
        continue
      }
      if (tok.kind === "amp") {
        currentRow.push(cell)
        next()
        continue
      }
      if (tok.kind === "newline") {
        currentRow.push(cell)
        rows.push(currentRow)
        currentRow = []
        rowSeps.push("none")
        next()
        consumeRowRules()
        continue
      }
      if (tok.kind === "cmd" && tok.value === "end") {
        if (!(cell.type === "row" && cell.children.length === 0) || currentRow.length > 0) {
          currentRow.push(cell)
        }
        next() // consume `\end`
        readRawBracedText() // consume `{envName}`
        break
      }
      // Unmatched `}` inside environment — skip safely so parser always progresses.
      if (tok.kind === "rbrace") {
        next()
        continue
      }
    }

    if (currentRow.length > 0) {
      rows.push(currentRow)
      if (rowSeps.length <= rows.length) rowSeps.push("none")
    }
    const [left, right] = MATRIX_DELIMS[envName] ?? ["", ""]
    return {
      type: "matrix",
      env: envName,
      rows,
      left,
      right,
      align,
      colSeps,
      rowSeps: rowSeps.some(s => s !== "none") ? rowSeps : undefined,
    }
  }

  function parseAtom(depth: number): MathNode | null {
    skipSpaces()
    const tok = peek()
    if (!tok) return null

    if (tok.kind === "lbrace") {
      next()
      const group = parseGroup(depth + 1)
      if (peek()?.kind === "rbrace") next()
      return group
    }

    if (tok.kind === "newline" || tok.kind === "amp") {
      next()
      return { type: "space", em: 0.5 }
    }

    if (tok.kind === "char") {
      next()
      const ch = tok.value
      if (ch === "+" || ch === "-" || ch === "*") {
        return { type: "op", text: ch === "-" ? "−" : ch, kind: "bin" }
      }
      if (ch === "=" || ch === "<" || ch === ">") {
        return { type: "op", text: ch, kind: "rel" }
      }
      if (ch === "," || ch === ";" || ch === ":") {
        return { type: "op", text: ch, kind: "punct" }
      }
      if (ch === "(" || ch === "[") {
        return { type: "op", text: ch, kind: "open" }
      }
      if (ch === ")" || ch === "]") {
        return { type: "op", text: ch, kind: "close" }
      }
      const isLatinLetter = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")
      return { type: "ord", text: ch, italic: isLatinLetter }
    }

    if (tok.kind === "cmd") {
      next()
      const cmd = tok.value

      // Spaces
      if (cmd in SPACE_CMD) return { type: "space", em: SPACE_CMD[cmd] }
      if (cmd === "hspace" || cmd === "kern") {
        const raw = readRawBracedText()
        const em = Number.parseFloat(raw)
        return { type: "space", em: Number.isFinite(em) ? Math.max(-1, Math.min(6, raw.includes("px") ? em / 14 : em)) : 0.5 }
      }

      // Styling / sizing hints that don't consume arguments
      if (
        cmd === "displaystyle" || cmd === "textstyle" || cmd === "scriptstyle" ||
        cmd === "scriptscriptstyle" || cmd === "limits" || cmd === "nolimits" ||
        cmd === "nonumber" || cmd === "notag"
      ) {
        return { type: "space", em: 0 }
      }

      // Manual delimiter sizing (`\big`, `\Big`, `\bigg`, `\Bigg`, `\bigl`, `\bigr`, ...)
      if (/^(?:big|Big|bigg|Bigg)[lrm]?$/.test(cmd)) {
        const d = readDelimiter()
        return d ? { type: "ord", text: d, italic: false } : { type: "space", em: 0 }
      }

      // Fractions & binomials
      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac" || cmd === "cfrac") {
        const num = parseRequiredArg(depth + 1)
        const den = parseRequiredArg(depth + 1)
        const style = cmd === "dfrac" || cmd === "cfrac" ? "display" : cmd === "tfrac" ? "text" : "auto"
        return { type: "frac", num, den, style }
      }
      if (cmd === "binom" || cmd === "dbinom" || cmd === "tbinom") {
        const num = parseRequiredArg(depth + 1)
        const den = parseRequiredArg(depth + 1)
        return {
          type: "delim",
          left: "(",
          right: ")",
          body: { type: "frac", num, den, barThickness: 0 },
        }
      }

      // Radicals
      if (cmd === "sqrt") {
        const index = readOptionalBracket(depth + 1)
        const body = parseRequiredArg(depth + 1)
        return { type: "sqrt", index, body }
      }

      // Stretchy `\left ... \right`
      if (cmd === "left") {
        const left = readDelimiter()
        const body = parseGroup(depth + 1, t => t.kind === "cmd" && t.value === "right")
        let right = ""
        if (peek()?.kind === "cmd" && (peek() as { value: string }).value === "right") {
          next()
          right = readDelimiter()
        }
        return { type: "delim", left, right, body }
      }
      if (cmd === "right") {
        // Stray `\right`: consume delimiter gracefully.
        const d = readDelimiter()
        return d ? { type: "op", text: d, kind: "close" } : { type: "space", em: 0 }
      }

      // Environments `\begin{...} ... \end{...}`
      if (cmd === "begin") {
        const envName = readRawBracedText().trim()
        return parseEnvironment(envName, depth + 1)
      }

      // Accents & decorations (including `\cancel`, `\bcancel`, `\xcancel`)
      if (ACCENT_CMD.has(cmd as MathAccentKind)) {
        const body = parseRequiredArg(depth + 1)
        return { type: "accent", kind: cmd as MathAccentKind, body }
      }

      // Vertical stacking: `\overset{top}{base}`, `\stackrel{top}{base}`, `\underset{bot}{base}`
      if (cmd === "overset" || cmd === "stackrel") {
        const over = parseRequiredArg(depth + 1)
        const base = parseRequiredArg(depth + 1)
        return { type: "stack", base, over }
      }
      if (cmd === "underset") {
        const under = parseRequiredArg(depth + 1)
        const base = parseRequiredArg(depth + 1)
        return { type: "stack", base, under }
      }

      // Extensible labeled arrows: `\xrightarrow[sub]{sup}`, `\xleftarrow[sub]{sup}`, etc.
      if (cmd in XARROW_CMD) {
        const sub = readOptionalBracket(depth + 1)
        const sup = parseRequiredArg(depth + 1)
        const hasSup = !(sup.type === "row" && sup.children.length === 0)
        return { type: "xarrow", kind: XARROW_CMD[cmd], sup: hasSup ? sup : undefined, sub }
      }

      // Stacked multi-line subscript: `\substack{a \\ b \\ c}`
      if (cmd === "substack") {
        skipSpaces()
        const rows: MathNode[][] = []
        if (peek()?.kind === "lbrace") {
          next()
          while (pos < tokens.length) {
            const line = parseGroup(depth + 1, t => t.kind === "newline")
            if (!(line.type === "row" && line.children.length === 0) || rows.length === 0) {
              rows.push([line])
            }
            const t = peek()
            if (t?.kind === "newline") {
              next()
              continue
            }
            if (t?.kind === "rbrace") {
              next()
              break
            }
            break
          }
        } else {
          rows.push([parseRequiredArg(depth + 1)])
        }
        return { type: "matrix", env: "substack", rows, left: "", right: "", align: ["c"] }
      }

      // Display equation tag: `\tag{1}` or `\tag*{A.1}`
      if (cmd === "tag" || cmd === "tag*") {
        const label = parseRequiredArg(depth + 1)
        return { type: "tag", label, starred: cmd === "tag*" }
      }

      // Font & text commands
      if (cmd in STYLE_CMD) {
        const variant = STYLE_CMD[cmd]
        if (variant === "text") {
          const raw = readRawBracedText()
          return { type: "style", variant: "text", body: { type: "ord", text: raw, italic: false } }
        }
        const body = parseRequiredArg(depth + 1)
        return { type: "style", variant, body }
      }

      if (cmd === "operatorname" || cmd === "operatorname*") {
        const raw = readRawBracedText().trim()
        return {
          type: "bigop",
          symbol: raw,
          limitsMode: cmd.endsWith("*") ? "limits" : "nolimits",
          textOp: true,
        }
      }

      if (cmd === "textcolor") {
        const color = readRawBracedText().trim()
        const body = parseRequiredArg(depth + 1)
        return { type: "color", color, body }
      }

      if (cmd === "color") {
        const color = readRawBracedText().trim()
        const body = parseGroup(depth + 1)
        return { type: "color", color, body }
      }

      if (cmd === "phantom" || cmd === "hphantom" || cmd === "vphantom") {
        const body = parseRequiredArg(depth + 1)
        return { type: "phantom", body }
      }

      // `\not` negation combiner (`\not=`, `\not\in`, `\not\subset`, etc.)
      if (cmd === "not") {
        skipSpaces()
        const nextTok = peek()
        if (nextTok?.kind === "char" && nextTok.value === "=") {
          next()
          return { type: "op", text: "≠", kind: "rel" }
        }
        if (nextTok?.kind === "cmd") {
          if (nextTok.value === "in") { next(); return { type: "op", text: "∉", kind: "rel" } }
          if (nextTok.value === "equiv") { next(); return { type: "op", text: "≢", kind: "rel" } }
          if (nextTok.value === "subset") { next(); return { type: "op", text: "⊄", kind: "rel" } }
          if (nextTok.value === "subseteq") { next(); return { type: "op", text: "⊈", kind: "rel" } }
          if (nextTok.value === "approx") { next(); return { type: "op", text: "≉", kind: "rel" } }
        }
        return { type: "ord", text: "̸", italic: false }
      }

      // Big operators & named math functions
      if (cmd in BIG_OPERATORS) {
        const spec = BIG_OPERATORS[cmd]
        return {
          type: "bigop",
          symbol: spec.symbol,
          limitsMode: "auto",
          isIntegral: spec.isIntegral,
        }
      }
      if (TEXT_LIMIT_OPS.has(cmd)) {
        return { type: "bigop", symbol: cmd, limitsMode: "auto", textOp: true }
      }
      if (TEXT_INLINE_OPS.has(cmd)) {
        const label = cmd === "bmod" ? "mod" : cmd === "pmod" ? "mod" : cmd
        return { type: "bigop", symbol: label, limitsMode: "nolimits", textOp: true }
      }

      // Greek, symbols, operators, delimiters
      if (cmd in GREEK_LOWER) return { type: "ord", text: GREEK_LOWER[cmd], italic: true }
      if (cmd in GREEK_UPPER) return { type: "ord", text: GREEK_UPPER[cmd], italic: false }
      if (cmd in ORD_SYMBOLS) return { type: "ord", text: ORD_SYMBOLS[cmd], italic: false }
      if (cmd in BIN_OPERATORS) return { type: "op", text: BIN_OPERATORS[cmd], kind: "bin" }
      if (cmd in REL_OPERATORS) return { type: "op", text: REL_OPERATORS[cmd], kind: "rel" }
      if (cmd in DELIMITER_CMD) {
        const d = DELIMITER_CMD[cmd]
        return d ? { type: "ord", text: d, italic: false } : { type: "space", em: 0 }
      }

      // Unknown command: render readable fallback without throwing.
      return { type: "ord", text: cmd, italic: false }
    }

    return null
  }

  // Top-level parse: if top-level contains `\\` line breaks, wrap into a centered multi-row `gathered` matrix.
  const rows: MathNode[][] = []
  let currentRow: MathNode[] = []
  while (pos < tokens.length) {
    const cell = parseGroup(0, t => t.kind === "newline" || t.kind === "amp")
    const tok = peek()
    if (!tok) {
      if (!(cell.type === "row" && cell.children.length === 0) || currentRow.length > 0) {
        currentRow.push(cell)
      }
      break
    }
    if (tok.kind === "amp") {
      currentRow.push(cell)
      next()
      continue
    }
    if (tok.kind === "newline") {
      currentRow.push(cell)
      rows.push(currentRow)
      currentRow = []
      next()
      continue
    }
    if (tok.kind === "rbrace") {
      // Stray top-level `}`: consume safely so parsing always terminates.
      next()
      continue
    }
  }
  if (currentRow.length > 0) rows.push(currentRow)

  if (rows.length === 0) return { type: "row", children: [] }
  if (rows.length === 1 && rows[0].length === 1) return rows[0][0]
  return {
    type: "matrix",
    env: "gathered",
    rows,
    left: "",
    right: "",
    align: rows.some(r => r.length > 1) ? ["r", "l", "r", "l"] : ["c"],
  }
}

export interface ExtractedEquationTag {
  readonly body: MathNode
  readonly tag?: { readonly label: MathNode; readonly starred: boolean }
}

/**
 * Strip a top-level `\tag{...}` / `\tag*{...}` from a parsed `MathNode` so display
 * `<MathBlock>` can center the equation body while right-aligning the equation number.
 */
export function extractEquationTag(ast: MathNode): ExtractedEquationTag {
  let found: { label: MathNode; starred: boolean } | undefined

  const strip = (node: MathNode): MathNode => {
    if (node.type === "tag") {
      if (!found) found = { label: node.label, starred: node.starred }
      return { type: "row", children: [] }
    }
    if (node.type === "row") {
      const next: MathNode[] = []
      let changed = false
      for (let i = 0; i < node.children.length; i++) {
        const ch = node.children[i]
        if (ch.type === "tag") {
          if (!found) found = { label: ch.label, starred: ch.starred }
          changed = true
          continue
        }
        next.push(ch)
      }
      if (!changed) return node
      return wrapRow(next)
    }
    if (node.type === "matrix" && (node.env === "gathered" || node.env === "aligned" || node.env === "align" || node.env === "align*" || node.env === "equation" || node.env === "equation*")) {
      let changed = false
      const nextRows = node.rows.map(row =>
        row.map(cell => {
          const stripped = strip(cell)
          if (stripped !== cell) changed = true
          return stripped
        }),
      )
      return changed ? { ...node, rows: nextRows } : node
    }
    return node
  }

  const body = strip(ast)
  return found ? { body, tag: found } : { body: ast }
}
