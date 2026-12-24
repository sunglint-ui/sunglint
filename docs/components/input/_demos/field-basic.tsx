import { Col, createSignal } from "@sunglint/ui"
import { Field, Input, NumberInput, Select } from "@sunglint/components"

const REGIONS = [
  { value: "us-east", label: "US East (N. Virginia)" },
  { value: "eu-west", label: "EU West (Frankfurt)" },
  { value: "ap-northeast", label: "Asia Pacific (Tokyo)" },
]

export default function FieldBasic() {
  const [name, setName] = createSignal("sunglint-prod")
  const [region, setRegion] = createSignal("us-east")
  const [replicas, setReplicas] = createSignal<number | undefined>(3)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Field label="Cluster Name" required hint="Lowercase slug" description="Used as the internal DNS prefix.">
        <Input value={name()} onChange={setName} placeholder="my-cluster" />
      </Field>
      <Field label="Region" description="Primary control plane region.">
        <Select value={region()} options={REGIONS} onChange={setRegion} />
      </Field>
      <Field label="Replicas" hint="1 – 16 nodes">
        <NumberInput width={140} value={replicas()} min={1} max={16} onChange={setReplicas} />
      </Field>
    </Col>
  )
}
