/** Translate Shader Studio's paint shaders for browsers without WebGPU: `bun prepare-webgl2.ts`. */
import { fileURLToPath } from "node:url"
import { webGl2PaintsSource, write } from "../../../packages/native/scripts/prepare-webgl2"
import { SHADER_STUDIO_PAINTS } from "../src/shaders"

export const programsPath = fileURLToPath(new URL("../src/webgl2-shaders.ts", import.meta.url))
export const programsSource = () => webGl2PaintsSource(SHADER_STUDIO_PAINTS, "examples/shader-studio/scripts/prepare-webgl2.ts")

if (import.meta.main) write(programsPath, programsSource())
