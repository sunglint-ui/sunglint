import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { TreeView, type TreeNode } from "@sunglint/components"

const PERMISSIONS: readonly TreeNode[] = [
  {
    id: "deployments",
    label: "Deployments",
    children: [
      { id: "deploy:read", label: "View deployments" },
      { id: "deploy:create", label: "Trigger rollouts" },
      { id: "deploy:rollback", label: "Rollback releases" },
    ],
  },
  {
    id: "billing",
    label: "Billing",
    children: [
      { id: "billing:invoices", label: "Download invoices" },
      { id: "billing:plan", label: "Manage subscription" },
    ],
  },
  { id: "audit", label: "Export audit logs" },
]

export default function TreeViewCheckableDemo() {
  const [checked, setChecked] = createSignal<readonly string[]>(["deploy:read", "billing:invoices"])

  return (
    <Col minHeight={330} class="gap-3">
      <Row class="items-center gap-1.5">
        <Text text="Selected scopes:" class="text-xs text-muted-text" />
        {checked().length === 0 ? (
          <Text text="None" class="text-xs text-muted-text" />
        ) : (
          checked().slice(0, 4).map(id => (
            <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
              <Text text={id} class="text-xs font-medium text-text" />
            </Row>
          ))
        )}
        {checked().length > 4 && (
          <Row class="h-5 px-2 items-center rounded-full border border-control-border">
            <Text text={`+${checked().length - 4}`} class="text-xs font-medium text-muted-text" />
          </Row>
        )}
      </Row>
      <TreeView
        ariaLabel="Permission scopes"
        nodes={PERMISSIONS}
        defaultExpandedIds={["deployments", "billing"]}
        selectionMode="multiple"
        checkable
        expandOnClick={false}
        showIcons={false}
        selectedIds={checked()}
        onSelectedChange={setChecked}
        maxWidth={420}
      />
    </Col>
  )
}
