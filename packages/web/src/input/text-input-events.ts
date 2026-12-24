import { textInputPaste, type TextInputCommand, type TextInputTarget, type ViewHost } from "@sunglint/ui/host"

export type RegisterFocus = ViewHost["registerFocus"]
export type InputCoordinates = Pick<ViewHost, "clientBounds" | "toClientBounds">

export function commandFor(inputType: string, stream: boolean): TextInputCommand | undefined {
  switch (inputType) {
    case "insertLineBreak":
    case "insertParagraph": return "insertLineBreak"
    case "historyUndo": return "undo"
    case "historyRedo": return "redo"
    case "deleteContentBackward": return stream ? "deleteBackward" : undefined
    case "deleteContentForward": return stream ? "deleteForward" : undefined
    case "deleteWordBackward": return stream ? "deleteWordBackward" : undefined
    case "deleteWordForward": return stream ? "deleteWordForward" : undefined
  }
}

export function handleTextClipboard(event: ClipboardEvent, target: TextInputTarget): boolean {
  const data = event.clipboardData
  if (!data || event.defaultPrevented) return false
  if (event.type === "paste") {
    if (!data.types.includes("text/plain")) return false
    event.preventDefault()
    textInputPaste(target, data.getData("text/plain"))
  } else {
    const text = target.copy?.()
    if (text === undefined) return false
    event.preventDefault()
    data.setData("text/plain", text)
    if (event.type === "cut") target.cut?.()
  }
  return true
}
