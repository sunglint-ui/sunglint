import { describe, expect, test } from "bun:test"
import { Col, Text, createSignal } from "@sunglint/ui"
import { Button, Dialog, DialogFooter, DialogHeader, DialogTitle, Field, Input } from "@sunglint/components"
import { render } from "@sunglint/testing"

function RenameForm(props: { onSave: (name: string) => void }) {
  const [name, setName] = createSignal("")
  const [open, setOpen] = createSignal(false)

  return (
    <Col gap={8}>
      <Button onPress={() => setOpen(true)}>Rename</Button>
      <Dialog
        open={open()}
        onOpenChange={setOpen}
      >
        <DialogHeader>
          <DialogTitle>Rename Project</DialogTitle>
        </DialogHeader>
        <Field label="Project Name">
          <Input value={name()} onChange={setName} />
        </Field>
        <DialogFooter>
          <Button onPress={() => {
              props.onSave(name())
              setOpen(false)
            }}>Save</Button>
        </DialogFooter>
      </Dialog>
      <Text text={`Current: ${name()}`} />
    </Col>
  )
}

describe("RenameForm", () => {
  test("opens dialog, accepts typed input, and submits", () => {
    let saved = ""
    const app = render(() => <RenameForm onSave={v => { saved = v }} />, {
      size: { width: 800, height: 600 },
    })

    app.click(app.getByRole("button", { name: "Rename" }))
    expect(app.queryByRole("textbox", { name: "Project Name" })).not.toBeNull()

    app.focus(app.getByRole("textbox", { name: "Project Name" }))
    app.typeText("sunglint-studio")

    app.click(app.getByRole("button", { name: "Save" }))
    expect(saved).toBe("sunglint-studio")

    app.advanceTime(300)
    expect(app.queryByRole("textbox", { name: "Project Name" })).toBeNull()

    app.unmount()
  })
})
