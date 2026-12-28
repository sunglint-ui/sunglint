import { fromMarkdown, type CompileContext, type Extension as FromMarkdownExtension, type Token } from "mdast-util-from-markdown"
import { gfmTableFromMarkdown } from "mdast-util-gfm-table"
import { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item"
import { gfmTable } from "micromark-extension-gfm-table"
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item"
import { splitAutolinksInText } from "./extras"

export interface MarkdownMathBlock {
  type: "math"
  value: string
  meta?: string | null
  position?: {
    start: { line: number; column: number; offset?: number }
    end: { line: number; column: number; offset?: number }
  }
}

export interface MarkdownInlineMath {
  type: "inlineMath"
  value: string
  position?: {
    start: { line: number; column: number; offset?: number }
    end: { line: number; column: number; offset?: number }
  }
}

type BaseMarkdownDocument = ReturnType<typeof fromMarkdown>
type BaseBlock = BaseMarkdownDocument["children"][number]
type BaseInline = Extract<BaseBlock, { type: "paragraph" }>["children"][number]

export type MarkdownInline = BaseInline | MarkdownInlineMath
export type MarkdownBlock = BaseBlock | MarkdownMathBlock

export interface MarkdownDocument extends Omit<BaseMarkdownDocument, "children"> {
  children: MarkdownBlock[]
}

// ---------------------------------------------------------------------------
// Micromark character code predicates (matching micromark-util-character)
// ---------------------------------------------------------------------------
type Code = number | null
type State = (code: Code) => State | undefined

interface CustomToken {
  type: string
  start: Token["start"]
  end: Token["end"]
  _open?: boolean
  _close?: boolean
}

type CustomEvent = [string, CustomToken, TokenizeContextLike]

interface EffectsLike {
  enter(type: string, fields?: Record<string, unknown>): CustomToken
  exit(type: string): CustomToken
  consume(code: Code): void
  check(construct: unknown, ok: State, nok: State): State
  attempt(construct: unknown, ok: State, nok: State): State
}

interface TokenizeContextLike {
  readonly previous: Code
  readonly interrupt?: boolean
  readonly events: CustomEvent[]
  readonly parser: { readonly lazy: Record<number, boolean> }
  now(): { line: number; column: number; offset: number }
  sliceSerialize(token: CustomToken, expandTabs?: boolean): string
}

function isLineEnding(code: Code): boolean {
  return code === -5 || code === -4 || code === -3
}

function isSpace(code: Code): boolean {
  return code === -2 || code === -1 || code === 32
}

function isSpaceOrLineEnding(code: Code): boolean {
  return isLineEnding(code) || isSpace(code)
}

function isAsciiDigit(code: Code): boolean {
  return code !== null && code >= 48 && code <= 57
}

function isWhitespaceCode(code: Code): boolean {
  return code === null || isSpaceOrLineEnding(code) || code === 9 || code === 10 || code === 12 || code === 13 || code === 160
}

// ---------------------------------------------------------------------------
// State-machine Micromark extension: Display Math (`$$...$$`) & Inline Math (`$...$`)
// ---------------------------------------------------------------------------
const nonLazyContinuation = {
  partial: true,
  tokenize(this: TokenizeContextLike, effects: EffectsLike, ok: State, nok: State): State {
    const self = this
    return function start(code: Code): State | undefined {
      if (code === null) return nok(code)
      effects.enter("lineEnding")
      effects.consume(code)
      effects.exit("lineEnding")
      return function after(next: Code): State | undefined {
        return self.parser.lazy[self.now().line] ? nok(next) : ok(next)
      }
    }
  },
}

const mathFlowConstruct = {
  concrete: true,
  name: "mathFlow",
  tokenize(this: TokenizeContextLike, effects: EffectsLike, ok: State, nok: State): State {
    const self = this
    let sizeOpen = 0
    let initialPrefix = 0
    let singleLineCloseSize = 0
    let closeSize = 0
    let closeSpaces = 0
    let prefixRemaining = 0

    const singleLineClose = {
      partial: true,
      tokenize(eff: EffectsLike, okClose: State, nokClose: State): State {
        singleLineCloseSize = 0
        return function count(code: Code): State | undefined {
          if (code === 36) {
            singleLineCloseSize++
            eff.consume(code)
            return count
          }
          if (singleLineCloseSize < sizeOpen) return nokClose(code)
          return trailing(code)
        }
        function trailing(code: Code): State | undefined {
          if (isSpace(code)) {
            eff.consume(code)
            return trailing
          }
          return code === null || isLineEnding(code) ? okClose(code) : nokClose(code)
        }
      },
    }

    const closingLine = {
      partial: true,
      tokenize(eff: EffectsLike, okClose: State, nokClose: State): State {
        closeSize = 0
        closeSpaces = 0
        return function leading(code: Code): State | undefined {
          if (isSpace(code) && closeSpaces < 3) {
            closeSpaces++
            eff.consume(code)
            return leading
          }
          if (code === 36) {
            eff.enter("mathFlowFence")
            eff.enter("mathFlowFenceSequence")
            return sequence(code)
          }
          return nokClose(code)
        }
        function sequence(code: Code): State | undefined {
          if (code === 36) {
            closeSize++
            eff.consume(code)
            return sequence
          }
          if (closeSize < sizeOpen) return nokClose(code)
          eff.exit("mathFlowFenceSequence")
          return trailing(code)
        }
        function trailing(code: Code): State | undefined {
          if (isSpace(code)) {
            eff.consume(code)
            return trailing
          }
          if (code === null || isLineEnding(code)) {
            eff.exit("mathFlowFence")
            return okClose(code)
          }
          return nokClose(code)
        }
      },
    }

    return function start(code: Code): State | undefined {
      const tail = self.events[self.events.length - 1]
      initialPrefix = tail && tail[1].type === "linePrefix" ? tail[2].sliceSerialize(tail[1], true).length : 0
      effects.enter("mathFlow")
      effects.enter("mathFlowFence")
      effects.enter("mathFlowFenceSequence")
      return openSequence(code)
    }

    function openSequence(code: Code): State | undefined {
      if (code === 36) {
        sizeOpen++
        effects.consume(code)
        return openSequence
      }
      if (sizeOpen < 2) return nok(code)
      effects.exit("mathFlowFenceSequence")
      return afterOpenSequence(code)
    }

    function afterOpenSequence(code: Code): State | undefined {
      if (isSpace(code)) {
        effects.consume(code)
        return afterOpenSequence
      }
      if (code === null || isLineEnding(code)) {
        effects.exit("mathFlowFence")
        return self.interrupt ? ok(code) : effects.check(nonLazyContinuation, atNonLazyBreak, done)(code)
      }
      // Content on the opening line (either single-line `$$ E = mc^2 $$` or inline-opened multi-line).
      effects.exit("mathFlowFence")
      effects.enter("mathFlowValue")
      return firstLineContent(code)
    }

    function firstLineContent(code: Code): State | undefined {
      if (code === null || isLineEnding(code)) {
        effects.exit("mathFlowValue")
        return self.interrupt ? ok(code) : effects.check(nonLazyContinuation, atNonLazyBreak, done)(code)
      }
      if (code === 36) {
        return effects.check(singleLineClose, closeSingleLine, consumeFirstLineDollar)(code)
      }
      effects.consume(code)
      return firstLineContent
    }

    function consumeFirstLineDollar(code: Code): State | undefined {
      effects.consume(code)
      return firstLineContent
    }

    function closeSingleLine(code: Code): State | undefined {
      effects.exit("mathFlowValue")
      effects.enter("mathFlowFence")
      return consumeSingleLineClose(code)
    }

    function consumeSingleLineClose(code: Code): State | undefined {
      if (code === null || isLineEnding(code)) {
        effects.exit("mathFlowFence")
        return done(code)
      }
      effects.consume(code)
      return consumeSingleLineClose
    }

    function atNonLazyBreak(code: Code): State | undefined {
      effects.enter("lineEnding")
      effects.consume(code)
      effects.exit("lineEnding")
      return beforeBodyLine
    }

    function beforeBodyLine(code: Code): State | undefined {
      if (code === null) return done(code)
      return effects.attempt(closingLine, done, bodyLinePrefixStart)(code)
    }

    function bodyLinePrefixStart(code: Code): State | undefined {
      prefixRemaining = initialPrefix
      return bodyLinePrefix(code)
    }

    function bodyLinePrefix(code: Code): State | undefined {
      if (prefixRemaining > 0 && isSpace(code)) {
        prefixRemaining--
        effects.consume(code)
        return bodyLinePrefix
      }
      if (code === null || isLineEnding(code)) {
        return bodyLineEnd(code)
      }
      effects.enter("mathFlowValue")
      return bodyLineContent(code)
    }

    function bodyLineContent(code: Code): State | undefined {
      if (code === null || isLineEnding(code)) {
        effects.exit("mathFlowValue")
        return bodyLineEnd(code)
      }
      effects.consume(code)
      return bodyLineContent
    }

    function bodyLineEnd(code: Code): State | undefined {
      if (code === null) return done(code)
      return effects.check(nonLazyContinuation, atNonLazyBreak, done)(code)
    }

    function done(code: Code): State | undefined {
      effects.exit("mathFlow")
      return ok(code)
    }
  },
}

const mathTextConstruct = {
  name: "mathText",
  previous(this: TokenizeContextLike, code: Code): boolean {
    if (code === 36) return false
    if (code === 92) {
      const tail = this.events[this.events.length - 1]
      if (tail && tail[1].type === "characterEscape") return false
    }
    return true
  },
  tokenize(this: TokenizeContextLike, effects: EffectsLike, ok: State, nok: State): State {
    let sizeOpen = 0
    let sizeClose = 0
    let hasContent = false
    let prevWasSpace = false
    let escaped = false

    return function start(code: Code): State | undefined {
      effects.enter("mathText")
      effects.enter("mathTextSequence")
      return openSequence(code)
    }

    function openSequence(code: Code): State | undefined {
      if (code === 36) {
        sizeOpen++
        effects.consume(code)
        return openSequence
      }
      if (sizeOpen > 2) return nok(code)
      effects.exit("mathTextSequence")
      // Single-dollar inline math cannot start with whitespace or EOF (guards currency like `$ 5`).
      if (code === null || (sizeOpen === 1 && isSpaceOrLineEnding(code))) {
        return nok(code)
      }
      effects.enter("mathTextData")
      return inside(code)
    }

    function inside(code: Code): State | undefined {
      if (code === null) return nok(code)
      if (escaped) {
        escaped = false
        hasContent = true
        prevWasSpace = isSpaceOrLineEnding(code)
        effects.consume(code)
        return inside
      }
      if (code === 92) {
        escaped = true
        hasContent = true
        prevWasSpace = false
        effects.consume(code)
        return inside
      }
      if (code === 36) {
        if (!hasContent) return nok(code)
        // Single-dollar inline math cannot end after whitespace and cannot contain unescaped `$` (guards `$5 and $10, while $x$`).
        if (sizeOpen === 1 && prevWasSpace) return nok(code)
        effects.exit("mathTextData")
        effects.enter("mathTextSequence")
        sizeClose = 0
        return closeSequence(code)
      }
      if (isLineEnding(code)) {
        effects.exit("mathTextData")
        effects.enter("mathTextLineEnding")
        effects.consume(code)
        effects.exit("mathTextLineEnding")
        prevWasSpace = true
        return afterLineEnding
      }
      hasContent = true
      prevWasSpace = isSpace(code)
      effects.consume(code)
      return inside
    }

    function afterLineEnding(code: Code): State | undefined {
      if (code === null || isLineEnding(code)) return nok(code)
      effects.enter("mathTextData")
      return inside(code)
    }

    function closeSequence(code: Code): State | undefined {
      if (code === 36) {
        sizeClose++
        effects.consume(code)
        if (sizeClose === sizeOpen) {
          effects.exit("mathTextSequence")
          return afterClose
        }
        return closeSequence
      }
      return nok(code)
    }

    function afterClose(code: Code): State | undefined {
      // Pandoc / KaTeX currency guard: single-dollar closing `$` followed immediately by a digit (e.g. `$5+$10`).
      if (sizeOpen === 1 && isAsciiDigit(code)) return nok(code)
      effects.exit("mathText")
      return ok(code)
    }
  },
}

// ---------------------------------------------------------------------------
// State-machine Micromark extension: GFM Strikethrough (`~~...~~`)
// ---------------------------------------------------------------------------
const strikethroughConstruct = {
  name: "strikethrough",
  tokenize(this: TokenizeContextLike, effects: EffectsLike, ok: State, nok: State): State {
    const previous = this.previous
    let size = 0
    return function start(code: Code): State | undefined {
      if (previous === 126) return nok(code)
      effects.enter("strikethroughSequenceTemporary")
      return more(code)
    }
    function more(code: Code): State | undefined {
      if (code === 126) {
        size++
        effects.consume(code)
        return more
      }
      if (size !== 2) return nok(code)
      const token = effects.exit("strikethroughSequenceTemporary")
      const beforeWs = isWhitespaceCode(previous)
      const afterWs = isWhitespaceCode(code)
      token._open = !afterWs
      token._close = !beforeWs
      return ok(code)
    }
  },
  resolveAll(events: CustomEvent[], context: TokenizeContextLike): CustomEvent[] {
    let index = -1
    while (++index < events.length) {
      if (
        events[index][0] === "enter" &&
        events[index][1].type === "strikethroughSequenceTemporary" &&
        events[index][1]._close
      ) {
        let open = index
        while (open--) {
          if (
            events[open][0] === "exit" &&
            events[open][1].type === "strikethroughSequenceTemporary" &&
            events[open][1]._open &&
            events[index][1].end.offset - events[index][1].start.offset ===
              events[open][1].end.offset - events[open][1].start.offset
          ) {
            events[index][1].type = "strikethroughSequence"
            events[open][1].type = "strikethroughSequence"

            const strike: CustomToken = {
              type: "strikethrough",
              start: { ...events[open][1].start },
              end: { ...events[index][1].end },
            }
            const text: CustomToken = {
              type: "strikethroughText",
              start: { ...events[open][1].end },
              end: { ...events[index][1].start },
            }

            const inner = events.slice(open + 1, index)
            const replacement: CustomEvent[] = [
              ["enter", strike, context],
              ["enter", events[open][1], context],
              ["exit", events[open][1], context],
              ["enter", text, context],
              ...inner,
              ["exit", text, context],
              ["enter", events[index][1], context],
              ["exit", events[index][1], context],
              ["exit", strike, context],
            ]

            // Replace from enter(open) to exit(index) inclusive.
            events.splice(open - 1, index - open + 3, ...replacement)
            index = open - 1 + replacement.length - 1
            break
          }
        }
      }
    }

    // Demote any unmatched temporary sequences back to plain text data.
    for (let i = 0; i < events.length; i++) {
      if (events[i][1].type === "strikethroughSequenceTemporary") {
        events[i][1].type = "data"
      }
    }
    return events
  },
}

// ---------------------------------------------------------------------------
// State-machine Micromark extension: YAML Frontmatter (`---\n...\n---` at offset 0)
// ---------------------------------------------------------------------------
const frontmatterConstruct = {
  concrete: true,
  name: "frontmatter",
  tokenize(this: TokenizeContextLike, effects: EffectsLike, ok: State, nok: State): State {
    const self = this
    let openDashes = 0
    let closeDashes = 0
    let hasKeyValue = false

    const closeFence = {
      partial: true,
      tokenize(eff: EffectsLike, okClose: State, nokClose: State): State {
        closeDashes = 0
        return function dash(code: Code): State | undefined {
          if (code === 45) {
            closeDashes++
            eff.consume(code)
            return dash
          }
          if (closeDashes !== 3) return nokClose(code)
          return trail(code)
        }
        function trail(code: Code): State | undefined {
          if (isSpace(code)) {
            eff.consume(code)
            return trail
          }
          return code === null || isLineEnding(code) ? okClose(code) : nokClose(code)
        }
      },
    }

    return function start(code: Code): State | undefined {
      if (self.now().offset !== 0 || code !== 45) return nok(code)
      effects.enter("frontmatter")
      effects.enter("frontmatterFence")
      return openSeq(code)
    }

    function openSeq(code: Code): State | undefined {
      if (code === 45) {
        openDashes++
        effects.consume(code)
        return openSeq
      }
      if (openDashes !== 3) return nok(code)
      return openTrail(code)
    }

    function openTrail(code: Code): State | undefined {
      if (isSpace(code)) {
        effects.consume(code)
        return openTrail
      }
      if (!isLineEnding(code)) return nok(code)
      effects.exit("frontmatterFence")
      effects.enter("lineEnding")
      effects.consume(code)
      effects.exit("lineEnding")
      return beforeLine
    }

    function beforeLine(code: Code): State | undefined {
      if (code === null) return nok(code)
      if (code === 45) {
        return effects.attempt(closeFence, finish, lineStart)(code)
      }
      return lineStart(code)
    }

    function lineStart(code: Code): State | undefined {
      if (code === null) return nok(code)
      if (isLineEnding(code)) {
        effects.enter("lineEnding")
        effects.consume(code)
        effects.exit("lineEnding")
        return beforeLine
      }
      effects.enter("frontmatterValue")
      return lineContent(code)
    }

    function lineContent(code: Code): State | undefined {
      if (code === null) return nok(code)
      if (isLineEnding(code)) {
        effects.exit("frontmatterValue")
        effects.enter("lineEnding")
        effects.consume(code)
        effects.exit("lineEnding")
        return beforeLine
      }
      if (code === 58) hasKeyValue = true // ':'
      effects.consume(code)
      return lineContent
    }

    function finish(code: Code): State | undefined {
      if (!hasKeyValue) return nok(code)
      effects.exit("frontmatter")
      return ok(code)
    }
  },
}

// ---------------------------------------------------------------------------
// State-machine Micromark extension: GFM Footnote Reference (`[^id]`)
// ---------------------------------------------------------------------------
const footnoteRefConstruct = {
  name: "footnoteRef",
  previous(this: TokenizeContextLike, code: Code): boolean {
    if (code === 92) {
      const tail = this.events[this.events.length - 1]
      if (tail && tail[1].type === "characterEscape") return false
    }
    return true
  },
  tokenize(this: TokenizeContextLike, effects: EffectsLike, ok: State, nok: State): State {
    let hasLabel = false
    return function start(code: Code): State | undefined {
      if (code !== 91) return nok(code) // '['
      effects.enter("footnoteRef")
      effects.consume(code)
      return afterOpen
    }
    function afterOpen(code: Code): State | undefined {
      if (code !== 94) return nok(code) // '^'
      effects.consume(code)
      effects.enter("footnoteRefLabel")
      return labelRead
    }
    function labelRead(code: Code): State | undefined {
      if (code === null || isSpaceOrLineEnding(code) || code === 91) return nok(code)
      if (code === 93) { // ']'
        if (!hasLabel) return nok(code)
        effects.exit("footnoteRefLabel")
        effects.consume(code)
        return afterClose
      }
      hasLabel = true
      effects.consume(code)
      return labelRead
    }
    function afterClose(code: Code): State | undefined {
      // Do not consume footnote definitions `[^id]: ...` or inline links `[^id](...)`.
      if (code === 58 || code === 40) return nok(code)
      effects.exit("footnoteRef")
      return ok(code)
    }
  },
}

function frontmatterSyntax(): Record<string, unknown> {
  return { flow: { [45]: frontmatterConstruct } }
}

function footnoteRefSyntax(): Record<string, unknown> {
  return { text: { [91]: footnoteRefConstruct } }
}

function mathSyntax(): Record<string, unknown> {
  return {
    flow: { [36]: mathFlowConstruct },
    text: { [36]: mathTextConstruct },
  }
}

function strikethroughSyntax(): Record<string, unknown> {
  return {
    text: { [126]: strikethroughConstruct },
    insideSpan: { null: [strikethroughConstruct] },
    attentionMarkers: { null: [126] },
  }
}

// ---------------------------------------------------------------------------
// mdast-util-from-markdown extensions
// ---------------------------------------------------------------------------
function mathFromMarkdown(): FromMarkdownExtension {
  let flowLines: string[] = []
  let prevFlowLine = -1
  let inlineParts: string[] = []
  let inFlow = false
  let inInline = false

  return {
    enter: {
      mathFlow(this: CompileContext, token: Token) {
        inFlow = true
        flowLines = []
        prevFlowLine = -1
        this.enter({ type: "math", value: "" } as unknown as Parameters<CompileContext["enter"]>[0], token)
      },
      mathText(this: CompileContext, token: Token) {
        inInline = true
        inlineParts = []
        this.enter({ type: "inlineMath", value: "" } as unknown as Parameters<CompileContext["enter"]>[0], token)
      },
    },
    exit: {
      mathFlowValue(this: CompileContext, token: Token) {
        if (!inFlow) return
        const line = token.start.line
        if (prevFlowLine !== -1) {
          const delta = Math.max(1, line - prevFlowLine)
          flowLines.push("\n".repeat(delta))
        }
        flowLines.push(this.sliceSerialize(token))
        prevFlowLine = token.end.line
      },
      mathFlow(this: CompileContext, token: Token) {
        const node = this.stack[this.stack.length - 1] as unknown as MarkdownMathBlock
        node.value = flowLines.join("").trim()
        inFlow = false
        flowLines = []
        prevFlowLine = -1
        this.exit(token)
      },
      mathTextData(this: CompileContext, token: Token) {
        if (inInline) inlineParts.push(this.sliceSerialize(token))
      },
      mathTextLineEnding(this: CompileContext) {
        if (inInline) inlineParts.push(" ")
      },
      mathText(this: CompileContext, token: Token) {
        const node = this.stack[this.stack.length - 1] as unknown as MarkdownInlineMath
        node.value = inlineParts.join("").trim()
        inInline = false
        inlineParts = []
        this.exit(token)
      },
    },
  }
}

function frontmatterFromMarkdown(): FromMarkdownExtension {
  let lines: string[] = []
  let prevLine = -1
  let active = false
  return {
    enter: {
      frontmatter(this: CompileContext, token: Token) {
        active = true
        lines = []
        prevLine = -1
        this.enter({ type: "yaml", value: "" } as unknown as Parameters<CompileContext["enter"]>[0], token)
      },
    },
    exit: {
      frontmatterValue(this: CompileContext, token: Token) {
        if (!active) return
        const line = token.start.line
        if (prevLine !== -1) lines.push("\n".repeat(Math.max(1, line - prevLine)))
        lines.push(this.sliceSerialize(token))
        prevLine = token.end.line
      },
      frontmatter(this: CompileContext, token: Token) {
        const node = this.stack[this.stack.length - 1] as unknown as { value: string }
        node.value = lines.join("")
        active = false
        lines = []
        prevLine = -1
        this.exit(token)
      },
    },
  }
}

function footnoteRefFromMarkdown(): FromMarkdownExtension {
  let label = ""
  return {
    enter: {
      footnoteRef(this: CompileContext, token: Token) {
        label = ""
        this.enter(
          { type: "footnoteReference", identifier: "", label: "" } as unknown as Parameters<CompileContext["enter"]>[0],
          token,
        )
      },
    },
    exit: {
      footnoteRefLabel(this: CompileContext, token: Token) {
        label = this.sliceSerialize(token)
      },
      footnoteRef(this: CompileContext, token: Token) {
        const node = this.stack[this.stack.length - 1] as unknown as { identifier: string; label: string }
        node.label = label
        node.identifier = label.toLowerCase()
        this.exit(token)
      },
    },
  }
}

function strikethroughFromMarkdown(): FromMarkdownExtension {
  return {
    enter: {
      strikethrough(this: CompileContext, token: Token) {
        this.enter({ type: "delete", children: [] } as unknown as Parameters<CompileContext["enter"]>[0], token)
      },
    },
    exit: {
      strikethrough(this: CompileContext, token: Token) {
        this.exit(token)
      },
    },
  }
}

// ---------------------------------------------------------------------------
// Post-pass: GFM Footnote Definitions (`[^id]: ...`) & Autolink Literals
// ---------------------------------------------------------------------------
const FOOTNOTE_DEF_HEAD_RE = /^\[\^([^\s\]]+)\]:[ \t]+([\s\S]*)$/

function applyAutolinksToInlines(nodes: MarkdownInline[]): MarkdownInline[] {
  let changed = false
  const out: MarkdownInline[] = []
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.type === "text") {
      const split = splitAutolinksInText(node.value)
      if (split) {
        changed = true
        for (let k = 0; k < split.length; k++) out.push(split[k])
        continue
      }
    } else if (node.type === "strong" || node.type === "emphasis" || node.type === "delete") {
      const nextChildren = applyAutolinksToInlines(node.children as MarkdownInline[])
      if (nextChildren !== (node.children as MarkdownInline[])) {
        changed = true
        out.push({ ...node, children: nextChildren } as MarkdownInline)
        continue
      }
    }
    out.push(node)
  }
  return changed ? out : nodes
}

function enhanceGfmBlocks(blocks: MarkdownBlock[]): MarkdownBlock[] {
  const out: MarkdownBlock[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.type === "definition" && block.identifier.startsWith("^")) {
      const label = (block.label ?? block.identifier).slice(1)
      const identifier = label.toLowerCase()
      const text = block.title ? `${block.url} ${block.title}` : block.url
      const inlines = applyAutolinksToInlines([{ type: "text", value: text } as MarkdownInline])
      out.push({
        type: "footnoteDefinition",
        identifier,
        label,
        children: [{ type: "paragraph", children: inlines, position: block.position }],
        position: block.position,
      } as unknown as MarkdownBlock)
      continue
    }

    if (block.type === "paragraph" && block.children.length > 0 && block.children[0].type === "text") {
      const m = FOOTNOTE_DEF_HEAD_RE.exec(block.children[0].value)
      if (m) {
        const label = m[1]
        const identifier = label.toLowerCase()
        const restHead = m[2]
        const firstInlines: MarkdownInline[] = restHead
          ? [{ ...block.children[0], value: restHead } as MarkdownInline, ...(block.children.slice(1) as MarkdownInline[])]
          : (block.children.slice(1) as MarkdownInline[])
        out.push({
          type: "footnoteDefinition",
          identifier,
          label,
          children: [{
            type: "paragraph",
            children: applyAutolinksToInlines(firstInlines),
            position: block.position,
          }],
          position: block.position,
        } as unknown as MarkdownBlock)
        continue
      }
      const nextInlines = applyAutolinksToInlines(block.children as MarkdownInline[])
      out.push(nextInlines === (block.children as MarkdownInline[]) ? block : ({ ...block, children: nextInlines } as MarkdownBlock))
      continue
    }

    if (block.type === "heading") {
      const nextInlines = applyAutolinksToInlines(block.children as MarkdownInline[])
      out.push(nextInlines === (block.children as MarkdownInline[]) ? block : ({ ...block, children: nextInlines } as MarkdownBlock))
      continue
    }

    if (block.type === "blockquote") {
      out.push({ ...block, children: enhanceGfmBlocks(block.children as MarkdownBlock[]) } as MarkdownBlock)
      continue
    }

    if (block.type === "list") {
      out.push({
        ...block,
        children: block.children.map(item => ({
          ...item,
          children: enhanceGfmBlocks(item.children as MarkdownBlock[]),
        })),
      } as MarkdownBlock)
      continue
    }

    if (block.type === "table") {
      out.push({
        ...block,
        children: block.children.map(row => ({
          ...row,
          children: row.children.map(cell => ({
            ...cell,
            children: applyAutolinksToInlines(cell.children as MarkdownInline[]),
          })),
        })),
      } as MarkdownBlock)
      continue
    }

    out.push(block)
  }
  return out
}

/** Parse CommonMark, GFM (tables, task lists, strikethrough, footnotes, autolinks), YAML frontmatter, and LaTeX math. */
export function parseMarkdown(source: string): MarkdownDocument {
  const raw = fromMarkdown(source, {
    extensions: [
      gfmTable(),
      gfmTaskListItem(),
      frontmatterSyntax() as never,
      footnoteRefSyntax() as never,
      mathSyntax() as never,
      strikethroughSyntax() as never,
    ],
    mdastExtensions: [
      gfmTableFromMarkdown(),
      gfmTaskListItemFromMarkdown(),
      frontmatterFromMarkdown(),
      footnoteRefFromMarkdown(),
      mathFromMarkdown(),
      strikethroughFromMarkdown(),
    ],
  }) as MarkdownDocument
  return { ...raw, children: enhanceGfmBlocks(raw.children) }
}

export { createHeadingSlugger } from "./extras"
