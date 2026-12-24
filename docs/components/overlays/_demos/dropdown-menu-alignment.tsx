import { Col, Row, Spacer, Text } from "@sunglint/ui"
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@sunglint/components"

export default function DropdownMenuAlignmentDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Menus support start/center/end alignment and automatically flip near viewport edges:" class="text-xs text-muted-text" />
      <Row class="items-center justify-between gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button size="sm" variant="outline">Bottom Start</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="start" width={180}>
            <DropdownMenuItem>Inspect Layer</DropdownMenuItem>
            <DropdownMenuItem>Copy Styles</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button size="sm" variant="outline">Top Center</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" width={180}>
            <DropdownMenuItem>
              Zoom In<Spacer /><Text text="⌘+" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
            <DropdownMenuItem>
              Zoom Out<Spacer /><Text text="⌘-" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button size="sm" variant="outline">Bottom End</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="end" width={180}>
            <DropdownMenuItem>Account Settings</DropdownMenuItem>
            <DropdownMenuItem destructive>Sign Out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </Row>
    </Col>
  )
}
