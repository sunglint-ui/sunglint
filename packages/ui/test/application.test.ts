import { expect, test } from "bun:test"
import { loadApplication } from "../src/application"

test("application selection only invokes the matching loader", async () => {
  const web = { canvas: "#scene" }
  const desktop = { mainWindow: "main" }
  const loaded: string[] = []
  const applications = {
    async web() {
      loaded.push("web")
      return { default: web }
    },
    async desktop() {
      loaded.push("desktop")
      return { default: desktop }
    },
  }

  expect(await loadApplication(applications, "desktop")).toBe(desktop)
  expect(loaded).toEqual(["desktop"])
  expect(await loadApplication(applications, "web")).toBe(web)
  expect(loaded).toEqual(["desktop", "web"])
})

test("a missing target reports which Application was requested", async () => {
  await expect(loadApplication({}, "desktop")).rejects.toThrow('No Application declared for "desktop".')
})
