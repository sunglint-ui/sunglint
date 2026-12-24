// No runtime imports: the Tailwind Vite plugin reads this list too.

/** Roles the framework maps onto the theme's families. A theme can re-point one with a link, never give it a hex. */
export const roles = [
  "background", "surface", "panel", "border", "controlBorder", "disabledText", "mutedText", "text",
  "control", "track", "trackHover", "thumb",
  "accent", "accentHover", "accentActive", "focusRing", "highlight", "selection", "onSelection", "onAccent",
  "indicator", "indicatorBorder", "indicatorText",
  "danger", "dangerHover", "dangerActive", "onDanger", "success", "warning", "backdrop", "shadow",
  "codeKeyword", "codeString", "codeNumber", "codeComment", "codeTag",
  "s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9",
  "stateHover", "stateActive", "glassTint", "glassBorder",
] as const
export type Role = (typeof roles)[number]

/** The theme's family choices. Each names a Tailwind family or a custom one. */
export const familySlots = ["base", "accent", "danger", "success", "warning"] as const
export type FamilySlot = (typeof familySlots)[number]
