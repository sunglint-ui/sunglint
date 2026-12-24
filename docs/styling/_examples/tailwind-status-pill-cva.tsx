import { Row, Text, type ClassValue } from "@sunglint/ui"
import { cva, type VariantProps } from "@sunglint/tailwind"

export const badgeVariants = cva("h-6 px-2.5 rounded-full items-center text-xs font-medium", {
  variants: {
    variant: {
      default: "bg-accent text-on-accent",
      outline: "bg-control border border-border text-text",
      raised: "surface-raised text-text",
    },
    compact: {
      true: "h-5 px-2",
      false: "",
    },
  },
  compoundVariants: [
    { variant: "raised", compact: true, class: "font-semibold" },
  ],
  defaultVariants: { variant: "default", compact: false },
})

export type BadgeVariants = VariantProps<typeof badgeVariants>

export function StatusPill(props: BadgeVariants & { label: string; class?: ClassValue }) {
  const cls = () => badgeVariants({ variant: props.variant, compact: props.compact, class: props.class })
  return (
    <Row class={cls()}>
      <Text text={props.label} class={cls()} />
    </Row>
  )
}
