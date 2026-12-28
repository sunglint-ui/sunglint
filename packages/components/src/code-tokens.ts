import type { TextRun, PaintColor } from "@sunglint/ui"

export type CodeLanguage =
  | "text" | "typescript" | "tsx" | "javascript" | "jsx" | "json" | "bash" | "css"
  | "markdown" | "wgsl" | "rust" | "python" | "html" | "diff" | "mermaid" | "latex"

const languageAliases = new Map<string, CodeLanguage>([
  ["text", "text"], ["txt", "text"], ["plain", "text"],
  ["ts", "typescript"], ["typescript", "typescript"], ["mts", "typescript"], ["cts", "typescript"],
  ["tsx", "tsx"],
  ["js", "javascript"], ["javascript", "javascript"], ["mjs", "javascript"], ["cjs", "javascript"],
  ["jsx", "jsx"],
  ["json", "json"], ["jsonc", "json"],
  ["sh", "bash"], ["bash", "bash"], ["zsh", "bash"], ["shell", "bash"],
  ["css", "css"], ["scss", "css"],
  ["md", "markdown"], ["markdown", "markdown"], ["mdx", "markdown"],
  ["wgsl", "wgsl"],
  ["rs", "rust"], ["rust", "rust"],
  ["py", "python"], ["python", "python"],
  ["html", "html"], ["htm", "html"], ["xml", "html"], ["svg", "html"],
  ["diff", "diff"], ["patch", "diff"],
  ["mermaid", "mermaid"], ["mmd", "mermaid"],
  ["latex", "latex"], ["tex", "latex"], ["math", "latex"],
])

export function resolveCodeLanguage(language?: string): CodeLanguage {
  if (!language) return "text"
  return languageAliases.get(language.trim().toLowerCase()) ?? "text"
}

const javascript = new Set(
  ("as async await break case catch class const continue debugger default delete do else export extends false finally " +
   "for from function get if import in instanceof let new null of return set static super switch this throw true try " +
   "typeof var void while with yield").split(" "),
)
const typescript = new Set(
  ("abstract any asserts bigint boolean declare enum implements infer interface is keyof module namespace never number " +
   "object override private protected public readonly satisfies string symbol type undefined unique unknown").split(" "),
)
const shell = new Set(
  ("if then else elif fi for while do done case esac in function return export local unset readonly echo printf cd ls " +
   "bun npm pnpm npx git curl grep sed awk cat chmod mkdir rm cp mv true false").split(" "),
)
const wgslKeywords = new Set(
  ("alias break case const const_assert continue continuing default diagnostic discard else enable fallthrough false " +
   "fn for if let loop override requires return struct switch true var while").split(" "),
)
const wgslTypes = new Set(
  ("array atomic bool f16 f32 i32 u32 ptr sampler sampler_comparison " +
   "vec2 vec3 vec4 vec2f vec3f vec4f vec2i vec3i vec4i vec2u vec3u vec4u vec2h vec3h vec4h " +
   "mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 " +
   "mat2x2f mat3x3f mat4x4f texture_1d texture_2d texture_2d_array texture_3d texture_storage_2d " +
   "uniform storage workgroup private function read write read_write").split(" "),
)
const rustKeywords = new Set(
  ("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move " +
   "mut pub ref return self Self static struct super trait true type unsafe use where while").split(" "),
)
const rustTypes = new Set(
  ("bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize String Vec Option Result Box Arc Rc Cell RefCell Some None Ok Err").split(" "),
)
const pythonKeywords = new Set(
  ("and as assert async await break class continue def del elif else except False finally for from global if import " +
   "in is lambda None nonlocal not or pass raise return True try while with yield").split(" "),
)
const expressionPrefixes = new Set("await case default delete else in instanceof new of return throw typeof void yield".split(" "))
const expressionEnds = new Set([")", "]", ".", "++", "--"])

const comments = /\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)/
const hashComment = /#[^\r\n\u2028\u2029]*/
const strings = /"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|\x60(?:\\[\s\S]|[^\\\x60])*\x60/
const pyStrings = /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'/
const identifier = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/u
const numbers = /0[xX][\da-fA-F_]+[a-zA-Z]*|0[bB][01_]+[a-zA-Z]*|0[oO][0-7_]+[a-zA-Z]*|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?[\d_]+)?[a-zA-Z]*|\.\d[\d_]*(?:[eE][+-]?[\d_]+)?[a-zA-Z]*/
const tag = /<\/?(?:[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}.:-]*(?=[\s/<>])|>)/uy
const regexLiteral = /\/(?:\\[^\r\n\u2028\u2029]|[^/\\\[\r\n\u2028\u2029]|\[(?:\\[^\r\n\u2028\u2029]|[^\]\\\r\n\u2028\u2029])*\])+\/[a-z]*/y
const tokenPattern = [
  "(?<comment>" + comments.source + ")",
  "(?<string>" + strings.source + ")",
  "(?<word>" + identifier.source + ")",
  "(?<number>" + numbers.source + ")",
  "=>|\\+\\+|--|\\S",
].join("|")
const bashPattern = [
  "(?<comment>" + hashComment.source + ")",
  "(?<string>" + strings.source + ")",
  "(?<word>[A-Za-z_][A-Za-z0-9_-]*)",
  "(?<number>" + numbers.source + ")",
  "\\S",
].join("|")
const wgslPattern = [
  "(?<comment>" + comments.source + ")",
  "(?<attr>@[A-Za-z_][A-Za-z0-9_]*)",
  "(?<word>[A-Za-z_][A-Za-z0-9_]*)",
  "(?<number>" + numbers.source + ")",
  "\\S",
].join("|")
const rustPattern = [
  "(?<comment>" + comments.source + ")",
  "(?<attr>#!?\\[[^\\]\\r\\n]*\\])",
  "(?<string>\"(?:\\\\[\\s\\S]|[^\"\\\\\\r\\n])*\")",
  "(?<macro>[A-Za-z_][A-Za-z0-9_]*!)",
  "(?<word>[A-Za-z_][A-Za-z0-9_]*)",
  "(?<number>" + numbers.source + ")",
  "\\S",
].join("|")
const pythonPattern = [
  "(?<comment>" + hashComment.source + ")",
  "(?<attr>@[A-Za-z_][A-Za-z0-9_.]*)",
  "(?<string>" + pyStrings.source + ")",
  "(?<word>[A-Za-z_][A-Za-z0-9_]*)",
  "(?<number>" + numbers.source + ")",
  "\\S",
].join("|")
const htmlPattern = [
  "(?<comment><!--[\\s\\S]*?(?:-->|$))",
  "(?<tag><\\/?[A-Za-z][A-Za-z0-9:._-]*|\\/?\\s*>)",
  "(?<string>\"[^\"]*\"|'[^']*')",
  "(?<attr>[A-Za-z_:][A-Za-z0-9:._-]*(?=\\s*=))",
].join("|")
const mdInlinePattern = [
  "(?<code>\\x60+[^\\x60\\r\\n]+\\x60+)",
  "(?<math>\\$\\$[^$\\r\\n]+\\$\\$|\\$(?!\\s)[^$\\r\\n]+(?<!\\s)\\$)",
  "(?<link>!?\\[[^\\]\\r\\n]*\\]\\([^)\\r\\n]*\\))",
  "(?<strike>~~[^~\\r\\n]+~~)",
  "(?<bold>\\*\\*[^*\\r\\n]+\\*\\*|__[^_\\r\\n]+__)",
  "(?<italic>(?<!\\*)\\*(?!\\*)[^*\\r\\n]+\\*(?!\\*)|(?<!_)_(?!_)[^_\\r\\n]+_(?!_))",
].join("|")
const mermaidKeywords = new Set(
  "flowchart graph subgraph end direction classDef class style linkStyle click TD TB BT LR RL".split(" "),
)
const mermaidPattern = [
  "(?<comment>%%[^\\r\\n]*)",
  "(?<string>\"(?:\\\\[\\s\\S]|[^\"\\\\\\r\\n])*\")",
  "(?<edge><?(?:--|==|-\\.)+[-.=]*[>ox]?|~~~)",
  "(?<word>[A-Za-z_][A-Za-z0-9_-]*)",
].join("|")
const latexPattern = [
  "(?<comment>%[^\\r\\n]*)",
  "(?<cmd>\\\\(?:[A-Za-z]+\\*?|[^A-Za-z\\s]))",
  "(?<brace>[{}$^_&])",
  "(?<number>\\d+(?:\\.\\d+)?)",
].join("|")

interface RunBuilder {
  readonly runs: { text: string; color?: PaintColor }[]
  append(text: string, color?: PaintColor): void
}

function createRunBuilder(): RunBuilder {
  const runs: { text: string; color?: PaintColor }[] = []
  return {
    runs,
    append(text: string, color?: PaintColor): void {
      if (!text) return
      const previous = runs.at(-1)
      if (previous && previous.color === color) previous.text += text
      else runs.push({ text, color })
    },
  }
}

function appendMarkdownInline(builder: RunBuilder, text: string, defaultColor?: PaintColor): void {
  const pattern = new RegExp(mdInlinePattern, "g")
  let cursor = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    builder.append(text.slice(cursor, match.index), defaultColor)
    const { code, math, link, strike, bold, italic } = match.groups!
    if (code) {
      builder.append(code, "codeString")
    } else if (math) {
      builder.append(math, "codeNumber")
    } else if (strike) {
      builder.append(strike, "codeComment")
    } else if (link) {
      const split = link.indexOf("](")
      if (split >= 0) {
        builder.append(link.slice(0, split + 1), "codeTag")
        builder.append(link.slice(split + 1), "codeComment")
      } else {
        builder.append(link, "codeTag")
      }
    } else if (bold) {
      builder.append(bold, "codeKeyword")
    } else if (italic) {
      builder.append(italic, "codeNumber")
    }
    cursor = match.index + match[0].length
  }
  builder.append(text.slice(cursor), defaultColor)
}

function tokenizeMarkdown(source: string): readonly TextRun[] {
  const builder = createRunBuilder()
  const lineBreaks = source.matchAll(/\r\n|\r|\n/g)
  const rawLines: { text: string; ending: string }[] = []
  let start = 0
  for (const br of lineBreaks) {
    rawLines.push({ text: source.slice(start, br.index), ending: br[0] })
    start = br.index + br[0].length
  }
  if (start < source.length) rawLines.push({ text: source.slice(start), ending: "" })

  let inFence = false
  let fenceChar = ""
  let fenceLen = 0
  let fenceLang: CodeLanguage = "text"
  let fenceBuffer = ""

  function flushFenceBody(): void {
    if (!fenceBuffer) return
    if (fenceLang === "text" || fenceLang === "markdown") {
      builder.append(fenceBuffer, "codeString")
    } else {
      for (const run of codeRuns(fenceBuffer, fenceLang)) {
        builder.append(run.text, run.color)
      }
    }
    fenceBuffer = ""
  }

  for (const { text, ending } of rawLines) {
    if (inFence) {
      const closeMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(text)
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        flushFenceBody()
        builder.append(text, "codeComment")
        builder.append(ending)
        inFence = false
      } else {
        fenceBuffer += text + ending
      }
      continue
    }

    const fenceOpen = /^(\s*)(`{3,}|~{3,})([^\r\n]*)$/.exec(text)
    if (fenceOpen) {
      inFence = true
      fenceChar = fenceOpen[2][0]
      fenceLen = fenceOpen[2].length
      const info = fenceOpen[3].trim().split(/\s+/)[0]
      fenceLang = resolveCodeLanguage(info)
      builder.append(fenceOpen[1])
      builder.append(fenceOpen[2], "codeComment")
      builder.append(fenceOpen[3], "codeTag")
      builder.append(ending)
      continue
    }

    const heading = /^(\s*#{1,6})(\s+.*)$/.exec(text)
    if (heading) {
      builder.append(heading[1], "codeKeyword")
      builder.append(heading[2], "codeTag")
      builder.append(ending)
      continue
    }

    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(text)) {
      builder.append(text, "codeComment")
      builder.append(ending)
      continue
    }

    const quote = /^(\s*>+ ?)(.*)$/.exec(text)
    if (quote) {
      builder.append(quote[1], "codeKeyword")
      appendMarkdownInline(builder, quote[2], "codeComment")
      builder.append(ending)
      continue
    }

    const list = /^(\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?)(.*)$/.exec(text)
    if (list) {
      builder.append(list[1], "codeNumber")
      appendMarkdownInline(builder, list[2])
      builder.append(ending)
      continue
    }

    if (/^\s*\|.*\|\s*$/.test(text)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(text)) {
        builder.append(text, "codeComment")
      } else {
        let cursor = 0
        for (const pipe of text.matchAll(/\|/g)) {
          appendMarkdownInline(builder, text.slice(cursor, pipe.index))
          builder.append("|", "codeComment")
          cursor = pipe.index + 1
        }
        appendMarkdownInline(builder, text.slice(cursor))
      }
      builder.append(ending)
      continue
    }

    appendMarkdownInline(builder, text)
    builder.append(ending)
  }

  if (inFence) flushFenceBody()
  return builder.runs
}

function tokenizeDiff(source: string): readonly TextRun[] {
  const builder = createRunBuilder()
  let start = 0
  const emitLine = (line: string, ending: string) => {
    let color: PaintColor | undefined
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) {
      color = "codeKeyword"
    } else if (line.startsWith("@@")) {
      color = "codeTag"
    } else if (line.startsWith("+")) {
      color = "codeString"
    } else if (line.startsWith("-")) {
      color = "danger"
    }
    builder.append(line, color)
    builder.append(ending)
  }
  for (const br of source.matchAll(/\r\n|\r|\n/g)) {
    emitLine(source.slice(start, br.index), br[0])
    start = br.index + br[0].length
  }
  if (start < source.length) emitLine(source.slice(start), "")
  return builder.runs
}

/** Color lexical tokens while keeping every UTF-16 unit of the original source. */
export function codeRuns(source: string, language: CodeLanguage): readonly TextRun[] {
  if (language === "text" || !source) return [{ text: source }]
  if (language === "markdown") return tokenizeMarkdown(source)
  if (language === "diff") return tokenizeDiff(source)

  const builder = createRunBuilder()

  if (language === "mermaid") {
    const tokens = new RegExp(mermaidPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, string, edge, word } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (string) color = "codeString"
      else if (edge) color = "codeNumber"
      else if (word && mermaidKeywords.has(word)) color = "codeKeyword"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "latex") {
    const tokens = new RegExp(latexPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, cmd, brace, number } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (cmd) color = "codeKeyword"
      else if (brace) color = "codeTag"
      else if (number) color = "codeNumber"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "bash") {
    const tokens = new RegExp(bashPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, string, word, number } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (string) color = "codeString"
      else if (number) color = "codeNumber"
      else if (word && shell.has(word)) color = "codeKeyword"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "wgsl") {
    const tokens = new RegExp(wgslPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, attr, word, number } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (attr) color = "codeTag"
      else if (number) color = "codeNumber"
      else if (word && wgslKeywords.has(word)) color = "codeKeyword"
      else if (word && wgslTypes.has(word)) color = "codeTag"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "rust") {
    const tokens = new RegExp(rustPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, attr, string, macro, word, number } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (attr || macro) color = "codeTag"
      else if (string) color = "codeString"
      else if (number) color = "codeNumber"
      else if (word && rustKeywords.has(word)) color = "codeKeyword"
      else if (word && rustTypes.has(word)) color = "codeTag"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "python") {
    const tokens = new RegExp(pythonPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, attr, string, word, number } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (attr) color = "codeTag"
      else if (string) color = "codeString"
      else if (number) color = "codeNumber"
      else if (word && pythonKeywords.has(word)) color = "codeKeyword"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "html") {
    const tokens = new RegExp(htmlPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { comment, tag: tagTok, string, attr } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (comment) color = "codeComment"
      else if (tagTok) color = "codeTag"
      else if (string) color = "codeString"
      else if (attr) color = "codeKeyword"
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  if (language === "json") {
    const tokens = new RegExp(tokenPattern, "gu")
    let cursor = 0
    for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
      const { string, word, number } = token.groups!
      builder.append(source.slice(cursor, token.index))
      let color: PaintColor | undefined
      if (string) {
        const after = source.slice(token.index + token[0].length).trimStart()
        color = after.startsWith(":") ? "codeTag" : "codeString"
      } else if (number) {
        color = "codeNumber"
      } else if (word === "true" || word === "false" || word === "null") {
        color = "codeKeyword"
      }
      builder.append(token[0], color)
      cursor = token.index + token[0].length
    }
    builder.append(source.slice(cursor))
    return builder.runs
  }

  const hasTypes = language === "typescript" || language === "tsx"
  const hasTags = language === "jsx" || language === "tsx"
  const tokens = new RegExp(tokenPattern, "gu")
  let cursor = 0
  let canStartExpression = true

  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    const { comment, string, word, number } = token.groups!
    builder.append(source.slice(cursor, token.index))

    let value = token[0]
    let color: PaintColor | undefined
    if (comment) color = "codeComment"
    else if (string) color = "codeString"
    else if (number) color = "codeNumber"
    else if (language === "css" && word && (value.startsWith("--") || source[token.index - 1] === "@")) color = "codeKeyword"
    else if (word && (javascript.has(word) || (hasTypes && typescript.has(word)))) color = "codeKeyword"
    else if (value === "<" && hasTags && (canStartExpression || source[token.index + 1] === "/")) {
      tag.lastIndex = token.index
      const markup = tag.exec(source)
      if (markup) {
        value = markup[0]
        color = "codeTag"
      }
    } else if (value === "/" && canStartExpression && language !== "css") {
      regexLiteral.lastIndex = token.index
      const regex = regexLiteral.exec(source)
      if (regex) {
        value = regex[0]
        color = "codeString"
      }
    }
    builder.append(value, color)
    cursor = token.index + value.length
    tokens.lastIndex = cursor

    if (comment) continue
    if (word) canStartExpression = expressionPrefixes.has(word)
    else if (number || color === "codeString" || color === "codeTag") canStartExpression = value === "<>"
    else canStartExpression = !expressionEnds.has(value)
  }
  builder.append(source.slice(cursor))
  return builder.runs
}
