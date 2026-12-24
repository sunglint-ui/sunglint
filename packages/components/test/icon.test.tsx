/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Row, createSignal } from "@sunglint/ui"
import { ChevronLeft, ChevronRight, Pause, Play, Plus, Search } from "lucide"
import { render } from "../../testing/src"
import { Button, Icon, useIconContext, type IconifyIconData } from "../src"

describe("Icon & Button composition", () => {
  test("renders Lucide IconNode, SVG string, and Iconify data with ariaLabel or decorative mode", () => {
    const iconifyCheck: IconifyIconData = {
      width: 20,
      height: 20,
      body: `<path fill="currentColor" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"/>`,
    }
    const inlineSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/></svg>`

    const app = render(() => (
      <Col width={320} height={160} padding={16}>
        <Row class="items-center gap-2">
          <Icon icon={Search} />
          <Icon icon={ChevronRight} size="lg" class="text-accent" ariaLabel="Next icon" />
          <Icon icon={iconifyCheck} size={18} ariaLabel="Check icon" />
          <Icon icon={inlineSvg} size="sm" ariaLabel="Ring icon" />
        </Row>
      </Col>
    ))
    try {
      const imgs = app.queryAllByRole("img")
      expect(imgs.map(n => n.label)).toEqual(["Next icon", "Check icon", "Ring icon"])
      expect(imgs[0]?.bounds.width).toBe(20)
      expect(imgs[0]?.bounds.height).toBe(20)
      expect(imgs[1]?.bounds.width).toBe(18)
      expect(imgs[1]?.bounds.height).toBe(18)
      expect(imgs[2]?.bounds.width).toBe(14)
      expect(imgs[2]?.bounds.height).toBe(14)
    } finally {
      app.unmount()
    }
  })

  test("Button composes icons and labels via children with reactive icon switching", () => {
    const [playing, setPlaying] = createSignal(false)
    const [pressed, setPressed] = createSignal(0)

    const app = render(() => (
      <Col width={420} height={180} padding={16}>
        <Row class="items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            ariaLabel={playing() ? "Pause" : "Play"}
            onPress={() => setPlaying(v => !v)}
          >
            <Icon icon={playing() ? Pause : Play} />
          </Button>
          <Button onPress={() => setPressed(n => n + 1)}>
            <Icon icon={Search} />
            Search
            <Icon icon={ChevronRight} />
          </Button>
          <Button variant="outline" size="sm" onPress={() => setPressed(n => n + 1)}>
            <Icon icon={Plus} />
            Add
          </Button>
        </Row>
      </Col>
    ))
    try {
      const playBtn = app.getByRole("button", { name: "Play" })
      expect(playBtn.bounds.width).toBe(32)
      expect(playBtn.bounds.height).toBe(32)
      expect(app.focus(playBtn)).toBe(true)
      expect(app.click(playBtn)).toBe(true)
      expect(playing()).toBe(true)

      const pauseBtn = app.getByRole("button", { name: "Pause" })
      expect(pauseBtn.id).toBe(playBtn.id)

      const searchBtn = app.getByRole("button", { name: "Search" })
      expect(app.click(searchBtn)).toBe(true)
      expect(pressed()).toBe(1)

      const addBtn = app.getByRole("button", { name: "Add" })
      expect(app.click(addBtn)).toBe(true)
      expect(pressed()).toBe(2)
    } finally {
      app.unmount()
    }
  })

  test("IconContext inherits Button foreground color, size, and disabled state for child Icons", () => {
    const [disabled, setDisabled] = createSignal(false)
    let readColor: (() => string) | undefined
    let readSize: (() => string | number) | undefined
    let readDisabled: (() => boolean) | undefined

    function ContextProbe() {
      const ctx = useIconContext()
      readColor = ctx?.color
      readSize = ctx?.size
      readDisabled = ctx?.disabled
      return <Icon icon={ChevronLeft} />
    }

    const app = render(() => (
      <Col width={320} height={120} padding={16}>
        <Row class="items-center gap-2">
          <Button variant="default" size="sm" disabled={disabled()}>
            <ContextProbe />
            Back
          </Button>
          <Button variant="ghost" size="icon">
            <Icon icon={Search} />
          </Button>
        </Row>
      </Col>
    ))
    try {
      expect(readColor?.()).toBe("onAccent")
      expect(readSize?.()).toBe("sm")
      expect(readDisabled?.()).toBe(false)

      setDisabled(true)
      app.flush()
      expect(app.getByRole("button", { name: "Back" }).disabled).toBe(true)
      expect(readColor?.()).toBe("onAccent/65")
      expect(readDisabled?.()).toBe(true)
    } finally {
      app.unmount()
    }
  })
})
