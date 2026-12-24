import { Row } from "@sunglint/ui"
import { Spinner } from "@sunglint/components"

export default function SpinnerCustomDemo() {
  return (
    <Row class="p-4 gap-4 items-center rounded-xl bg-surface border border-border">
      <Spinner class="size-7 text-success" ariaLabel="Deploying" />
      <Spinner
        size="sm"
        label="Compiling WGSL"
        class="px-3 py-1.5 rounded-full bg-panel border border-border text-accent"
      />
      <Spinner class="size-6 text-warning" ariaLabel="Warning spinner" />
    </Row>
  )
}
