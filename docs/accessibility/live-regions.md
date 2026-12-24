---
title: Live Regions
description: useAnnouncer(), liveRegion polite/assertive announcements, and recorded announcements in @sunglint/ui's A11y namespace.
sidebar: { label: "Live Regions", order: 3 }
---

`useAnnouncer()` announces status messages to assistive technology — screen readers on Web, VoiceOver on macOS, UI Automation on Windows, AT-SPI on Linux, and recorded announcements in `@sunglint/testing` (`render().announcements`). Announcements from a view's `liveRegion` field are driven by the tree itself: any change to a node's accessible label or value fires a live-region message automatically, and newly mounted live-region nodes announce on mount (skipping the first frame so initial layout is not re-announced).

[Accessibility — Roving Focus Tabs & Live Region Announcer](./_demos/live-regions-live-regions-and-roving-focus.tsx "live group=live-regions-demo tab='Live Regions & Roving Focus' mode=split")

## API Reference

```api-props @sunglint/ui#LiveAnnouncement
```

- [useAnnouncer()](sym:@sunglint/ui#useAnnouncer): Returns `(message: string, politeness?: "polite" | "assertive") => void` bound to [AnnouncerContext](sym:@sunglint/ui#AnnouncerContext).
- `liveRegion` ([LiveRegionPoliteness](sym:@sunglint/ui#LiveRegionPoliteness)): `"polite" | "assertive"` field on [AccessibilityProps](sym:@sunglint/ui#AccessibilityProps).

## Notes

- The announcer ignores empty messages after trimming — no-ops instead of announcing a blank line.
- A `liveRegion`-bearing node re-announces only when its message changes; unchanged nodes do not re-announce.
- In `@sunglint/testing`, both `useAnnouncer()` calls and `accessibility={{ liveRegion }}` changes are recorded as `announcements` — assert against them directly in tests, or with the deterministic virtual clock for the whole animation-driven flow.
- Composite widgets pair `liveRegion` announcements with the single-Tab-stop pattern — see [Keyboard & Focus](/docs/interaction/keyboard-focus/) for the roving-focus controller and [Testing](/docs/testing/) for semantic queries.
