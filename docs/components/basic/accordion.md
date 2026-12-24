---
title: Accordion
description: Vertically stacked collapsible sections supporting single and multiple expansion, three visual framing variants, GPU height animation, and full keyboard navigation.
sidebar: { order: 1 }
---

[Accordion — Single Expandable (Default)](./_demos/accordion-single.tsx "live group=accordion-demo tab=Single mode=split")

[Accordion — Multiple Open Sections](./_demos/accordion-multiple.tsx "live group=accordion-demo tab=Multiple mode=split")

[Accordion — Separated Cards & Non-Collapsible](./_demos/accordion-variants.tsx "live group=accordion-demo tab=Variants mode=split")

[Accordion — Disabled Items](./_demos/accordion-disabled.tsx "live group=accordion-demo tab=Disabled mode=split")

To build your own look, see [`Primitive.Disclosure` & `Primitive.Accordion`](/docs/primitives/basic/#primitivedisclosure--primitiveaccordion).

## API

```api-props @sunglint/components#AccordionProps @sunglint/components#AccordionItemProps @sunglint/components#AccordionTriggerProps @sunglint/components#AccordionContentProps
```

Exports [Accordion](sym:@sunglint/components#Accordion) and `cva` helpers (`accordionVariants`, `accordionItemVariants`, `accordionTriggerVariants`, `accordionTriggerRowVariants`, `accordionTriggerLabelVariants`, `accordionContentVariants`). `AccordionTrigger` supports `ArrowUp`, `ArrowDown`, `Home`, `End`, `Enter`, and `Space`.
