---
title: Image
description: GPU raster Image view — texture decoding, caching, maxPixelSize, fit modes, and accessible role="img" nodes.
sidebar: { label: "Image", order: 2 }
---

`<Image>` decodes and caches raster sources (paths or image handles understood by the active renderer) as GPU textures across Web and native hosts — `<img>`-like semantics with zero layout passes on texture updates.

[Image — Source Caching, Fit Modes & Accessible Labels](./_demos/image-image-and-fit-modes.tsx "live group=image-demo tab='Image & Fit Modes' mode=split")

## Supported Formats

Each host decodes with what its platform provides. Linux has no decoder that every desktop shares, so Sunglint brings its own there. Native hosts add their own decoders for a few formats the system may reject:

| Format | macOS | Windows | Linux | Web |
| --- | --- | --- | --- | --- |
| PNG, JPEG, GIF, BMP, ICO, SVG | Yes | Yes | Yes | Yes |
| WebP | Yes | Depends on installed system codecs | Yes | Yes |
| AVIF | Yes | Depends on installed system codecs | No | Yes |
| TIFF | Yes | Yes | Yes | Depends on the browser |
| TGA, QOI, Netpbm (PBM, PGM, PPM, PAM) | Yes | Yes | Yes | Depends on the browser |
| Compressed SVG (`.svgz`) | Yes | Yes | Yes | Only when served with `Content-Encoding: gzip` |
| HEIC and other system formats | Depends on the macOS version | Depends on installed system codecs | No | Depends on the browser |

Animated files show a single frame. A source that no decoder accepts reports the `"error"` status.

## API Reference

```api-props @sunglint/ui#ImageProps @sunglint/ui#ImageOptions
```

See [Image](sym:@sunglint/ui#Image) in source. The image cache is asset-level and keyed by `(source, limit, cacheVersion)`: repeat draws of the same image skip decode and upload, and unreferenced idle sources are evicted on a deadline (remote images after 60 s of inactivity, textures on a 64 MiB budget).

Related: [Video](/docs/rendering/video/) for the raster family's sibling player; [SVG](/docs/rendering/svg/) for vector art.
