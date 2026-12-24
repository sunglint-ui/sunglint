import { Col, createSignal } from "@sunglint/ui"
import { Field, Select, type SelectItem } from "@sunglint/components"

const BACKENDS: SelectItem[] = [
  {
    label: "Hardware Accelerated",
    options: [
      { value: "webgpu", label: "WebGPU", description: "Modern compute and shader pipeline." },
      { value: "metal", label: "Metal", description: "Native Apple Silicon desktop backend." },
      { value: "d3d12", label: "Direct3D 12", description: "Low-overhead Windows GPU driver." },
    ],
  },
  {
    label: "Compatibility",
    options: [
      { value: "webgl2", label: "WebGL 2", description: "Broad browser fallback renderer." },
      { value: "software", label: "CPU Rasterizer", description: "Unavailable in browser mode.", disabled: true },
    ],
  },
]

export default function SelectGroups() {
  const [backend, setBackend] = createSignal<string>("webgpu")

  return (
    <Col class="p-4 rounded-xl bg-surface border border-border">
      <Field label="Graphics Backend">
        <Select
          width={280}
          options={BACKENDS}
          value={backend()}
          onChange={setBackend}
        />
      </Field>
    </Col>
  )
}
