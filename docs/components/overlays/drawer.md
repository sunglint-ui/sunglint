---
title: Drawer
description: Viewport-docked GPU slide-over sheet supporting left, right, top, and bottom edges, frosted backdrop blur, Escape/backdrop dismissal, and composable header/body/footer slots.
sidebar: { order: 2 }
---

[Drawer — Right-Side Inspector Sheet](./_demos/drawer-basic.tsx "live group=drawer-demo tab=Basic mode=split")

[Drawer — Four Viewport Edges](./_demos/drawer-edges.tsx "live group=drawer-demo tab=Edges mode=split")

## API

```api-props @sunglint/components#DrawerProps
```

### Subcomponents & Shared `Modal` Layer

- Built on [Modal](sym:@sunglint/components#Modal) ([ModalCloseButton](sym:@sunglint/components#ModalCloseButton)) with edge-anchored placement and frosted backdrop.
- [DrawerHeader](sym:@sunglint/components#DrawerHeader), [DrawerTitle](sym:@sunglint/components#DrawerTitle), [DrawerDescription](sym:@sunglint/components#DrawerDescription), [DrawerBody](sym:@sunglint/components#DrawerBody), [DrawerFooter](sym:@sunglint/components#DrawerFooter), and [DrawerClose](sym:@sunglint/components#DrawerClose) all accept `class?: ClassValue` and `classList?: ClassList`; exports `drawerVariants`, `drawerHeaderVariants`, `drawerTitleVariants`, `drawerDescriptionVariants`, `drawerBodyVariants`, and `drawerFooterVariants`.
