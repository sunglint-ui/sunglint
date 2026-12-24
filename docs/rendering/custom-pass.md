---
title: Custom Pass
description: Runtime-compiled WGSL @compute/@vertex/@fragment passes with storage buffers and strict Z-order compositing — WebGPU, macOS Metal, and Windows D3D12.
sidebar: { label: "Custom Pass", order: 7 }
---

`defineCustomPass()` compiles portable WGSL custom GPU passes at runtime — `@compute fn cs`, `@vertex fn vs`, `@fragment fn fs` — across **WebGPU**, **macOS Metal**, and **Windows D3D12** (via embedded Naga). A native `CustomPassHost` exposes storage-buffer allocation (`createStorageBuffer` / `writeStorageBuffer` / `releaseStorageBuffer`), `createCustomPass`, `updateCustomPass`, and `releaseCustomPass`, and `<CanvasLayer customPass={...} />` / `ctx.drawCustom()` embeds the resulting `CustomPassHandle` in strict Z-order alongside 2D HUD layers.

[Custom Pass — @compute + Instanced @vertex Quads over CanvasLayer](./_demos/custom-pass-compute-vertex-pass.tsx "live group=custom-pass-demo tab='Compute + Vertex Pass' mode=split")

## API Reference

```api-props @sunglint/ui#CustomPassDefinition @sunglint/ui#CustomPassDrawConfig @sunglint/ui#CustomPassHost
```

Compile WGSL passes with [defineCustomPass()](sym:@sunglint/ui#defineCustomPass) and acquire the active host signal via [useCustomPassHost()](sym:@sunglint/ui#useCustomPassHost).

The standardized `@group(0)` binding contract: `@binding(0) var<uniform> vp` holds the `PassViewport` (`origin.xy`, `size.xy`, `scale`, `time`, `params0`, `params1`), `@binding(1) var<uniform> uniformBuffer` is the optional user buffer, `@binding(2..3) var<storage, read>` are the optional read-only buffers, and `@binding(4) var<storage, read_write>` is the optional read-write buffer.
