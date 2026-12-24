const nonAsciiWhitespace = /\s/

export function countMarkdownWords(text: string): number {
  let count = 0
  let inWord = false
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const space = code === 32 || (code >= 9 && code <= 13) ||
      (code >= 128 && nonAsciiWhitespace.test(text[i]))
    if (!space && !inWord) count++
    inWord = !space
  }
  return count
}
