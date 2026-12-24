/** The documented catalog is the `Primitive` namespace: nothing missing, nothing stale. */
import { expect, test } from "bun:test"
import { Primitive } from "../src"

test("the Headless Primitives catalog lists exactly the Primitive namespace", async () => {
  const catalog = await Bun.file(new URL("../../../docs/primitives/catalog.md", import.meta.url)).text()
  const listed = [...catalog.matchAll(/^\| \[`Primitive\.(\w+)`\]/gm)].map(match => match[1]!)
  expect(listed.toSorted()).toEqual(Object.keys(Primitive).toSorted())
})
