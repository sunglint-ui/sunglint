import { Col, Text, createSignal } from "@sunglint/ui"
import { Checkbox, Label, type CheckboxState } from "@sunglint/components"

export default function CheckboxIndeterminate() {
  const [web, setWeb] = createSignal(true)
  const [macos, setMacos] = createSignal(false)
  const [windows, setWindows] = createSignal(false)

  const allState = (): CheckboxState => {
    const count = Number(web()) + Number(macos()) + Number(windows())
    return count === 3 ? true : count === 0 ? false : "indeterminate"
  }

  const toggleAll = (next: boolean) => {
    setWeb(next)
    setMacos(next)
    setWindows(next)
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Label text="All build targets">
        <Checkbox checked={allState()} onChange={toggleAll} />
        <Text text="All build targets" class="text-sm font-medium text-text" />
      </Label>
      <Col class="pl-6 gap-2.5">
        <Label text="Web (WebGPU / WebGL2)">
          <Checkbox checked={web()} onChange={setWeb} />
          <Text text="Web (WebGPU / WebGL2)" class="text-sm text-text" />
        </Label>
        <Label text="macOS (Metal)">
          <Checkbox checked={macos()} onChange={setMacos} />
          <Text text="macOS (Metal)" class="text-sm text-text" />
        </Label>
        <Label text="Windows (Direct3D 12)">
          <Checkbox checked={windows()} onChange={setWindows} />
          <Text text="Windows (Direct3D 12)" class="text-sm text-text" />
        </Label>
      </Col>
    </Col>
  )
}
