import { Col } from "@sunglint/ui"
import { Button, Separator } from "@sunglint/components"

export default function SeparatorLabeled() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Button width="100%">Continue with GitHub</Button>
      <Separator label="or continue with email" />
      <Button width="100%" variant="outline">Sign in with Passkey</Button>
    </Col>
  )
}
