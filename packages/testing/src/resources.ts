import { ClusterLayout, ClusterRenderer, type ImageTextures, type PaintImage, type ScenePresenter, type UploadStats } from "@sunglint/ui/host"
import { measureGlyphs } from "./text"

const accepted: UploadStats = {
  orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: 0,
}

export function headlessResources() {
  let nextTexture = 0
  const allocate = () => ++nextTexture
  function placeholder(vector: boolean): PaintImage {
    const texture = { id: allocate(), references: 0 }
    return {
      vector, references: 0,
      acquire(box) {
        texture.references++
        return { box, texture }
      },
    }
  }

  const presenter: ScenePresenter = { render: () => accepted, dispose() {} }
  const lineTextures = new ClusterRenderer({
    maxTextureDimension2D: 4096, layout: new ClusterLayout(measureGlyphs),
    upload: () => ({ id: allocate(), uv: [0, 0, 1, 1], release() {} }),
  })
  const imageTextures: ImageTextures = {
    image: () => placeholder(false), svg: () => placeholder(true), vector: () => placeholder(true),
    prune() {}, dispose() {},
  }
  return { presenter, lineTextures, imageTextures }
}
