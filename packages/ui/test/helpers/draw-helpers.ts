import type { Records } from "../../src/render/records"

/** Test helper replacing the legacy `Records.write(index, floats, integers)` path. */
export function writeRecord(
  records: Records,
  index: number,
  floats: readonly number[],
  integers: readonly number[] = [],
): void {
  const words = new Uint32Array(floats.length + integers.length)
  const floatView = new Float32Array(words.buffer)
  for (let i = 0; i < floats.length; i++) floatView[i] = floats[i]
  for (let i = 0; i < integers.length; i++) words[floats.length + i] = integers[i]
  records.writePacked(index, words)
}
