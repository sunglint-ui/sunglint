import { Col, Text, createSignal } from "@sunglint/ui"
import { Label, Radio, RadioGroup } from "@sunglint/components"

export default function RadioHorizontal() {
  const [backend, setBackend] = createSignal("auto")

  return (
    <Col class="gap-3">
      <Text text={`Selected backend: ${backend()}`} class="text-xs text-muted-text" />
      <RadioGroup orientation="horizontal" value={backend()} onChange={setBackend}>
        <Label text="Auto">
          <Radio value="auto" />
          <Text text="Auto" class="text-sm text-text" />
        </Label>
        <Label text="WebGPU">
          <Radio value="webgpu" />
          <Text text="WebGPU" class="text-sm text-text" />
        </Label>
        <Label text="WebGL2">
          <Radio value="webgl2" />
          <Text text="WebGL2" class="text-sm text-text" />
        </Label>
      </RadioGroup>
    </Col>
  )
}
