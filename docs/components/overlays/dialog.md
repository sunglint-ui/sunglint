---
title: Dialog
description: Modal GPU dialog (role="dialog") with frosted backdrop blur, focus isolation, Escape/backdrop dismissal, alert confirmation mode.
sidebar: { order: 1 }
---

[Dialog — Form Modal](./_demos/dialog-basic.tsx "live group=dialog-demo tab=Basic mode=split")

[Dialog — Alert Confirmation Mode](./_demos/dialog-alert.tsx "live group=dialog-demo tab=Alert mode=split")

[Dialog — Width Presets (sm / md / lg)](./_demos/dialog-sizes.tsx "live group=dialog-demo tab=Sizes mode=split")

To build your own look, see [`Primitive.Dialog`](/docs/primitives/overlays/#primitivedialog).

## API

```api-props @sunglint/components#DialogProps
```

### Subcomponents & Shared `Modal` Layer

- Built on [Modal](sym:@sunglint/components#Modal) ([ModalCloseButton](sym:@sunglint/components#ModalCloseButton), `modalCloseButtonVariants`, `defaultModalTransition`) and `OverlayPanel`; headless primitives exported as [PrimitiveDialog](sym:@sunglint/components#PrimitiveDialog) and [useDialog](sym:@sunglint/components#useDialog).
- [DialogHeader](sym:@sunglint/components#DialogHeader), [DialogTitle](sym:@sunglint/components#DialogTitle), [DialogDescription](sym:@sunglint/components#DialogDescription), [DialogBody](sym:@sunglint/components#DialogBody), [DialogFooter](sym:@sunglint/components#DialogFooter), and [DialogClose](sym:@sunglint/components#DialogClose) all accept `class?: ClassValue` and `classList?: ClassList`; exports `dialogHeaderVariants`, `dialogTitleVariants`, `dialogDescriptionVariants`, `dialogBodyVariants`, and `dialogFooterVariants`.
