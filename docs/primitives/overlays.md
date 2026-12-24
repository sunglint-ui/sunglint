---
title: "Overlay Primitives"
description: Headless dialog, menu and tooltip.
sidebar: { label: "Overlays", order: 6 }
---

Behaviour and accessibility with no styling. See [Using Primitives](/docs/primitives/guide/) for hosts, render-prop state and controlled values.

## `Primitive.Dialog`

Build custom modals, sheets, or confirmation dialogs with `<Primitive.Dialog>`, `<Primitive.Dialog.Trigger>` (auto focus-restore target), `<Primitive.Dialog.Content>` (`role="dialog"` with modal focus isolation and cross-node `parentId` ownership), `<Primitive.Dialog.Title>` (`role="heading"`, auto-labeling the dialog), `<Primitive.Dialog.Description>`, and `<Primitive.Dialog.Close>`:

[Primitive.Dialog — Zero-Style Modal Dialog](./_demos/primitive-dialog.tsx "live group=dialog-primitive-demo tab='Primitive.Dialog' mode=split")

Ready-made: [`Dialog`](/docs/components/overlays/dialog/).

```api-props @sunglint/components#PrimitiveDialogProps @sunglint/components#PrimitiveDialogContentOwnProps @sunglint/components#PrimitiveDialogTitleOwnProps
```

## `Primitive.Menu`

Build custom dropdown or right-click (`triggerMode="contextmenu"`) menus with `<Primitive.Menu>`, `<Primitive.Menu.Trigger>`, `<Primitive.Menu.Content>`, `<Primitive.Menu.Item>` (`role="menuitem"`), and `<Primitive.Menu.CheckboxItem>` (`checked`), preserving keyboard navigation and `Escape` focus restoration:

[Primitive.Menu — Zero-Style Action & Checkbox Menu](./_demos/primitive-menu.tsx "live group=menu-primitive-demo tab='Primitive.Menu' mode=split")

Ready-made: [`DropdownMenu`](/docs/components/overlays/dropdown-menu/).

```api-props @sunglint/components#PrimitiveMenuOwnProps @sunglint/components#PrimitiveMenuItemOwnProps
```

## `Primitive.Tooltip`

`<Primitive.Tooltip>` with `.Trigger` and `.Content`, or [useTooltip()](sym:@sunglint/components#useTooltip), gives you the hover and focus behaviour of a tooltip with your own panel. The [Tooltip](/docs/components/overlays/tooltip/) page shows the behaviour in the styled component.

Ready-made: [`Tooltip`](/docs/components/overlays/tooltip/).

```api-props @sunglint/components#PrimitiveTooltipProps
```
