import { Col, Row, Text } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveDialogDemo() {
  return (
    <Primitive.Dialog>
      <Primitive.Dialog.Trigger
        as={Row}
        ariaLabel="Archive workspace"
        class="px-3 py-1.5 rounded-lg bg-surface border border-border hover:bg-s2"
      >
        <Text text="Open Headless Dialog" accessibility={false} class="text-xs font-medium text-text" />
      </Primitive.Dialog.Trigger>

      <Primitive.Dialog.Content
        as={Col}
        width={300}
        backdrop="backdrop"
        backdropClass="backdrop-blur-[2px]"
        class="p-4 gap-3 rounded-xl bg-surface border border-border shadow-xl"
      >
        <Primitive.Dialog.Title text="Archive Workspace" class="text-sm font-semibold text-text" />
        <Primitive.Dialog.Description
          text="Members can still read archived files, and you can restore it anytime."
          class="text-xs text-muted-text"
        />
        <Row class="justify-end gap-2">
          <Primitive.Dialog.Close
            as={Row}
            ariaLabel="Cancel"
            class="px-3 py-1.5 rounded-md border border-border bg-control hover:bg-s2"
          >
            <Text text="Cancel" accessibility={false} class="text-xs text-text" />
          </Primitive.Dialog.Close>
          <Primitive.Dialog.Close
            as={Row}
            ariaLabel="Archive"
            class="px-3 py-1.5 rounded-md bg-accent"
          >
            <Text text="Archive" accessibility={false} class="text-xs font-medium text-on-accent" />
          </Primitive.Dialog.Close>
        </Row>
      </Primitive.Dialog.Content>
    </Primitive.Dialog>
  )
}
