---
title: File Input
description: Cross-platform GPU file picker with compact input and dashed dropzone variants, MIME/extension and size validation, OS drag-and-drop.
sidebar: { order: 4 }
---

[FileInput — Compact Input Variant](./_demos/file-input-basic.tsx "live group=file-input-demo tab=Basic mode=split")

[FileInput — Dashed Dropzone & Multi-File List](./_demos/file-input-dropzone.tsx "live group=file-input-demo tab=Dropzone mode=split")

[FileInput — Sizes, Validation & Disabled](./_demos/file-input-sizes-and-states.tsx "live group=file-input-demo tab='Sizes & States' mode=split")

## Overview

`FileInput` builds directly on [Primitive.FileInput](sym:@sunglint/components#PrimitiveFileInput), exports `cva` helpers (`fileInputVariants`, `fileInputBrowseVariants`, `fileInputSummaryVariants`, `fileDropzoneVariants`, `fileDropzoneItemVariants`), and provides both a compact `"input"` bar and a recessed GPU dashed-border `"dropzone"` card with removable file lists. Wrap with [Field](sym:@sunglint/components#Field) for labels and validation errors, or pass custom `children` (node or render function) to replace the default inner layout while keeping the styled surface and drag/drop behavior. In web environments it opens the browser's native file dialog automatically; in native desktop hosts pass `onPick` to bridge `window.openFileDialog(...)`.

To build your own look, see [`Primitive.FileInput`](/docs/primitives/input/#primitivefileinput).

## API Reference

```api-props @sunglint/components#FileInputProps
```

See [FileInput](sym:@sunglint/components#FileInput), [PrimitiveFileInput](sym:@sunglint/components#PrimitiveFileInput), [useFileInput](sym:@sunglint/components#useFileInput), [FileInputItem](sym:@sunglint/components#FileInputItem), and [FileInputRejected](sym:@sunglint/components#FileInputRejected) in source.
