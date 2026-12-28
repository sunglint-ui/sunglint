import { registerSunglintLiveElement } from "../../packages/live/src/web.ts"

/** The hosted script. A page loads it with one `<script>` and has nothing else to call. */
export * from "../../packages/live/src/web.ts"

registerSunglintLiveElement()
