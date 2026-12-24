---
title: Drag & Drop
description: In-app Drag & Drop (createDragDrop, DragOverlay, DropSlot) and OS file drops (onDragOver / onDrop) in @sunglint/ui.
sidebar: { label: "Drag & Drop", order: 3 }
---

In-app drag & drop is a coordinated controller built on `interact` pointer capture and a zero-layout GPU `<DragOverlay>` — drag previews float on GPU anchors without shifting layout, and hit-tested drop targets accept typed payloads. A second, OS-level channel (`onDragOver` / `onDrop`) handles files and MIME data dropped from outside the window.

[Interaction — createDragDrop, DragOverlay & FLIP Columns](./_demos/drag-drop-drag-and-drop.tsx "live group=drag-drop-demo tab='Drag & Drop' mode=split")

## API Reference — In-App DnD

Create a coordinator with [createDragDrop()](sym:@sunglint/ui#createDragDrop) and render active previews using [DragOverlay](sym:@sunglint/ui#DragOverlay) ([DragOverlayProps](sym:@sunglint/ui#DragOverlayProps)) or seam insertion markers with [DropSlot](sym:@sunglint/ui#DropSlot) ([DropSlotProps](sym:@sunglint/ui#DropSlotProps)). Both `dnd.draggable(...)` and `dnd.dropTarget(...)` implement `InteractController` (`interact={[press, drag]}`) and expose `.props` (`{ interact, cursor }`) for direct spreading.

```api-props @sunglint/ui#DraggableOptions @sunglint/ui#DropTargetOptions @sunglint/ui#ActiveDrag @sunglint/ui#DragTargetEvent
```

## API Reference — OS File Drops

View-level external drop handlers `onDragOver` and `onDrop` (also subscribable via `target.on("dragover" | "drop", ...)`) live on [InteractionProps](sym:@sunglint/ui#InteractionProps):

```api-props @sunglint/ui#DragOverEvent @sunglint/ui#DropEvent @sunglint/ui#DroppedFile
```
