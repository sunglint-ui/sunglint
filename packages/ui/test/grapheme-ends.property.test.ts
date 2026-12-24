// The fast scan and the host segmenter must agree at every displayed boundary.
import { expect, test } from "bun:test"
import { graphemeEnds } from "@sunglint/ui/host"

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const reference = (text: string) => [0, ...Array.from(segmenter.segment(text), part => part.index + part.segment.length)]

// Pieces that stress the fast path's edges: CR LF pairs, controls, soft hyphens, the last code unit below U+0300,
// combining marks, joiners, surrogate pairs and regional indicators.
const pieces = [
  "a", "Z", " ", "\t", "\r", "\n", "\r\n", "\u0000", "­", "é", "˿", "̀", "é", "‍",
  "\u{1f600}", "\u{1f469}‍\u{1f4bb}", "\u{1f1ef}\u{1f1f5}", "क्ष", "\ud800",
  "אב", "ع", "中文", "한", "\u1100\u1161\u11a8", "\uac00\u11a8", "\ua960\ud7b0\ud7cb",
  "\u0d4eക", "กำ", "ກຳ", "ｶﾞ", "\u0600", "\u200c", "a\uf870", "\u20e3",
]

test("every code unit below U+0300 between any two pieces", () => {
  for (let code = 0; code < 0x300; code++) {
    const unit = String.fromCharCode(code)
    for (const piece of pieces) {
      for (const text of [unit + piece, piece + unit, unit + unit]) expect(graphemeEnds(text)).toEqual(reference(text))
    }
  }
})

test("every remaining BMP unit agrees with host boundaries on both sides and next to itself", () => {
  for (let code = 0x300; code <= 0xffff; code++) {
    const unit = String.fromCharCode(code)
    const text = "a" + unit + unit + "b"
    expect(graphemeEnds(text), code.toString(16)).toEqual(reference(text))
  }
})

test("random strings of mixed pieces", () => {
  let state = 0x9e3779b9
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  for (let run = 0; run < 2000; run++) {
    let text = ""
    const length = Math.floor(next() * 12)
    for (let i = 0; i < length; i++) text += pieces[Math.floor(next() * pieces.length)]
    expect(graphemeEnds(text)).toEqual(reference(text))
  }
})
