---
title: Toast
description: Non-blocking GPU notification stack with semantic status icons, auto-dismiss timers that pause on hover, inline action buttons, and configurable viewport corners.
sidebar: { order: 7 }
---

[Toast — Semantic Notification Variants](./_demos/toast-variants.tsx "live group=toast-demo tab=Variants mode=split")

[Toast — Inline Action Button & Persistent Toasts](./_demos/toast-action-and-persistent.tsx "live group=toast-demo tab='Action & Persistent' mode=split")

[Toast — Viewport Positions](./_demos/toast-positions.tsx "live group=toast-demo tab=Positions mode=split")

## API

Create controllers with [createToaster()](sym:@sunglint/components#createToaster) (or use the shared [defaultToaster](sym:@sunglint/components#defaultToaster)):

```api-props @sunglint/components#ToasterProps @sunglint/components#ToasterController @sunglint/components#ToastOptions
```

Each `ToastOptions` call (`show`, `success`, `warning`, `error`) announces automatically via the accessibility live region (`"assertive"` for destructive, `"polite"` otherwise), supports `content` for custom toast bodies, and accepts `class` / `classList` for per-toast styling overrides. Exports `toastVariants`, `toastTitleVariants`, `toastDescriptionVariants`, and `toastCloseButtonVariants`.
