import { expect, test } from "bun:test"
import { Records } from "../src/render/records"
import { writeRecord } from "./helpers/draw-helpers"

test("sparse record writes stay ordered and coalesce across adjacent blocks", () => {
  const records = new Records(2)
  const tail = records.allocate(100_000) + 99_999
  writeRecord(records, tail, [], [1, 2])
  records.flush(() => {}, true)

  // Write out of order, change one slot twice, and leave a hole inside a dirty block.
  writeRecord(records, tail, [], [3, 4])
  writeRecord(records, 64, [], [5, 6])
  writeRecord(records, 66, [], [7, 8])
  writeRecord(records, 63, [], [9, 10])
  writeRecord(records, 64, [], [11, 12])
  const uploads: [number, number[]][] = []
  const upload = (data: ArrayBuffer, start: number, length: number) => {
    uploads.push([start / 8, Array.from(new Uint32Array(data, start, length / 4))])
  }
  expect(records.flush(upload)).toBe(4)
  expect(uploads).toEqual([[63, [9, 10, 11, 12]], [66, [7, 8]], [tail, [3, 4]]])
  expect(records.flush(upload)).toBe(0)
  expect(uploads).toHaveLength(3)
})
