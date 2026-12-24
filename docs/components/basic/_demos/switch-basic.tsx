import { Col, Text, createSignal } from "@sunglint/ui"
import { Label, Switch } from "@sunglint/components"

export default function SwitchBasic() {
  const [airplane, setAirplane] = createSignal(false)
  const [sync, setSync] = createSignal(true)

  return (
    <Col gap={12}>
      <Label text="Airplane Mode">
        <Switch checked={airplane()} onChange={setAirplane} />
        <Text text="Airplane Mode" class="text-sm text-text" />
      </Label>
      <Label text="Background Sync">
        <Switch checked={sync()} onChange={setSync} />
        <Text text="Background Sync" class="text-sm text-text" />
      </Label>
    </Col>
  )
}
