---
title: Primitive Catalog
description: Every headless primitive in @sunglint/components, the state it works with, its styled counterpart, and the accessibility roles it covers.
sidebar: { label: "Catalog", order: 2 }
---

Each name is a key of the `Primitive` namespace. **Styled** links to the ready-made component, or `—` where only the headless form exists. See [Using Primitives](/docs/primitives/guide/) first.

## Basic

| Primitive | Parts and hook | State | Styled |
| --- | --- | --- | --- |
| [`Primitive.Button`](/docs/primitives/basic/#primitivebutton--primitivetoggle) | — | — | [`Button`](/docs/components/basic/button/) |
| [`Primitive.Toggle`](/docs/primitives/basic/#primitivebutton--primitivetoggle) | — | `pressed` | — |
| [`Primitive.Checkbox`](/docs/primitives/basic/#primitivecheckbox) | — | `checked` | [`Checkbox`](/docs/components/basic/checkbox/) |
| [`Primitive.Switch`](/docs/primitives/basic/#primitiveswitch) | — | `checked` | [`Switch`](/docs/components/basic/switch/) |
| [`Primitive.RadioGroup`](/docs/primitives/basic/#primitiveradiogroup--primitiveradio) | — | `value` | [`RadioGroup`](/docs/components/basic/radio-group/) |
| [`Primitive.Radio`](/docs/primitives/basic/#primitiveradiogroup--primitiveradio) | — | from its group | [`Radio`](/docs/components/basic/radio-group/) |
| [`Primitive.Slider`](/docs/primitives/basic/#primitiveslider--useslider) | `useSlider` | `value` | [`Slider`](/docs/components/basic/slider/) |
| [`Primitive.Progress`](/docs/primitives/basic/#primitiveprogress) | — | `value` (read-only) | [`Progress`](/docs/components/basic/progress/) |
| [`Primitive.Heading`](/docs/primitives/basic/#primitiveheading) | — | — | [`Heading`](/docs/components/basic/heading/) |
| [`Primitive.Link`](/docs/primitives/basic/#primitivelink) | — | `href` / `onPress` | — |
| [`Primitive.Disclosure`](/docs/primitives/basic/#primitivedisclosure--primitiveaccordion) | `.Trigger` `.Content` | open | — |
| [`Primitive.Accordion`](/docs/primitives/basic/#primitivedisclosure--primitiveaccordion) | `.Item` `.Trigger` `.Content`; `useAccordion` | open sections | [`Accordion`](/docs/components/basic/accordion/) |

## Input

| Primitive | Parts and hook | State | Styled |
| --- | --- | --- | --- |
| [`Primitive.Input`](/docs/primitives/input/#primitiveinput) | — | `value` | [`Input`](/docs/components/input/text-input/), [`Textarea`](/docs/components/input/textarea/) |
| [`Primitive.NumberInput`](/docs/primitives/input/#primitivenumberinput--usenumberinput) | `useNumberInput` | `value` | [`NumberInput`](/docs/components/input/number-input/) |
| [`Primitive.FileInput`](/docs/primitives/input/#primitivefileinput) | `useFileInput` | `value` | [`FileInput`](/docs/components/input/file-input/) |
| [`Primitive.DatePicker`](/docs/primitives/input/#primitivedatepicker) | `.Trigger` `.Content` `.Cell`; `useDatePicker` | value, open | [`DatePicker`](/docs/components/input/date-picker/) |
| [`Primitive.ColorPicker`](/docs/primitives/input/#primitivecolorpicker) | `.Trigger` `.Content` `.Swatch`; `useColorPicker` | value, open | [`ColorPicker`](/docs/components/input/color-picker/) |
| [`Primitive.Select`](/docs/primitives/input/#primitiveselect) | `.Trigger` `.Value` `.Content` `.Item` `.Group`; `useSelect` | value, open | [`Select`](/docs/components/input/select/) |
| [`Primitive.Label`](/docs/primitives/input/#primitivelabel) | — | links a name to a control | [`Label`](/docs/components/input/field/), [`Field`](/docs/components/input/field/) |

## Navigation

| Primitive | Parts and hook | State | Styled |
| --- | --- | --- | --- |
| [`Primitive.Navigation`](/docs/primitives/navigation/#primitivenavigation) | `.Link` | current page | — |
| [`Primitive.Breadcrumb`](/docs/primitives/navigation/#primitivebreadcrumb) | `.Item` `.Link` `.Page` `.Separator` `.Ellipsis` | expanded | [`Breadcrumb`](/docs/components/navigation/breadcrumb/) |
| [`Primitive.Pagination`](/docs/primitives/navigation/#primitivepagination) | `.Prev` `.Next` `.Item` `.Ellipsis`; `usePagination` | page | [`Pagination`](/docs/components/navigation/pagination/) |
| [`Primitive.Tabs`](/docs/primitives/navigation/#primitivetabs) | `.List` `.Tab` `.Panel`; `useTabs` | value | [`Tabs`](/docs/components/navigation/tabs/) |

## Overlays

| Primitive | Parts and hook | State | Styled |
| --- | --- | --- | --- |
| [`Primitive.Dialog`](/docs/primitives/overlays/#primitivedialog) | `.Trigger` `.Content` `.Title` `.Description` `.Close`; `useDialog` | open | [`Dialog`](/docs/components/overlays/dialog/) |
| [`Primitive.Menu`](/docs/primitives/overlays/#primitivemenu) | `.Trigger` `.Content` `.Item` `.CheckboxItem`; `useMenu` | open | [`DropdownMenu`](/docs/components/overlays/dropdown-menu/) |
| [`Primitive.Tooltip`](/docs/primitives/overlays/#primitivetooltip) | `.Trigger` `.Content`; `useTooltip` | open | [`Tooltip`](/docs/components/overlays/tooltip/) |

## Data & Display

| Primitive | Parts and hook | State | Styled |
| --- | --- | --- | --- |
| [`Primitive.Table`](/docs/primitives/data-display/#primitivetable) | `.Head` `.Body` `.Row`; `useTable` | sort, selection | [`Table`](/docs/components/data-display/table/) |
| [`Primitive.Tree`](/docs/primitives/data-display/#primitivetree--usetree) | `.Item`; `useTree` | expanded, selection | [`TreeView`](/docs/components/data-display/tree-view/) |

## Accessibility Roles (25 / 25)

The `Primitive` controls cover **100% of `@sunglint/ui`'s 25 `AccessibilityRole`s (including all 8 landmark/container roles with automatic cross-node `parentId` hierarchy), `aria-current`, and all 7 semantic actions** (`press`, `focus`, `increment`, `decrement`, `expand`, `collapse`, `setValue`), so both assistive technologies and LLM agents can operate any built-in or custom-styled control. This table is indexed by role, independently of the sections above.

| Engine Role(s) | Built-in Component | Headless `Primitive` | Guide |
| --- | --- | --- | --- |
| `button` + `expanded` | `Accordion` | `Primitive.Disclosure`, `Primitive.Accordion` | [Disclosure & Accordion](/docs/primitives/basic/#primitivedisclosure--primitiveaccordion) |
| `button` (+ `checked`) | `Button` | `Primitive.Button`, `Primitive.Toggle` | [Button & Toggle](/docs/primitives/basic/#primitivebutton--primitivetoggle) |
| `checkbox` (`"mixed"`) | `Checkbox` | `Primitive.Checkbox` | [Checkbox](/docs/primitives/basic/#primitivecheckbox) |
| `dialog` + `heading` | `Dialog` | `Primitive.Dialog` (`.Trigger`, `.Content`, `.Title`, `.Description`, `.Close`) | [Dialog](/docs/primitives/overlays/#primitivedialog) |
| `menu` + `menuitem` | `DropdownMenu` | `Primitive.Menu` (`.Trigger`, `.Content`, `.Item`, `.CheckboxItem`) | [Menu](/docs/primitives/overlays/#primitivemenu) |
| label association | `Field` / `FieldSet` | `Primitive.Label`, `createControlHandle()` | [Label](/docs/primitives/input/#primitivelabel) |
| `heading` (`level` 1–6) | `Heading` | `Primitive.Heading` | [Heading](/docs/primitives/basic/#primitiveheading) |
| `textbox`, `spinbutton`, `button`, `combobox` + `dialog` + `setValue` | `Input`, `Textarea`, `NumberInput`, `FileInput`, `DatePicker`, `ColorPicker` | `Primitive.Input` (`TextBox`), `Primitive.NumberInput`, `Primitive.FileInput`, `Primitive.DatePicker`, `Primitive.ColorPicker` | [Input](/docs/primitives/input/#primitiveinput) · [NumberInput](/docs/primitives/input/#primitivenumberinput--usenumberinput) · [FileInput](/docs/primitives/input/#primitivefileinput) · [DatePicker](/docs/primitives/input/#primitivedatepicker) · [ColorPicker](/docs/primitives/input/#primitivecolorpicker) |
| `link` (+ `current`) | — | `Primitive.Link` (`as={Row \| Text}`) | [Link](/docs/primitives/basic/#primitivelink) |
| `navigation` (+ `current="page"`), `tablist` + `tab` + `tabpanel` | `Breadcrumb`, `Pagination`, `Tabs` | `Primitive.Navigation`, `Primitive.Breadcrumb`, `Primitive.Pagination`, `Primitive.Tabs` | [Navigation](/docs/primitives/navigation/#primitivenavigation) · [Breadcrumb](/docs/primitives/navigation/#primitivebreadcrumb) · [Pagination](/docs/primitives/navigation/#primitivepagination) · [Tabs](/docs/primitives/navigation/#primitivetabs) |
| `progressbar` | `Progress` | `Primitive.Progress` | [Progress](/docs/primitives/basic/#primitiveprogress) |
| `radiogroup` + `radio` | `RadioGroup` / `Radio` | `Primitive.RadioGroup`, `Primitive.Radio` | [RadioGroup & Radio](/docs/primitives/basic/#primitiveradiogroup--primitiveradio) |
| `combobox` + `listbox` + `option` | `Select` | `Primitive.Select` (`.Trigger`, `.Value`, `.Content`, `.Item`, `.Group`) | [Select](/docs/primitives/input/#primitiveselect) |
| `slider` | `Slider` | `Primitive.Slider`, `useSlider()` | [Slider](/docs/primitives/basic/#primitiveslider--useslider) |
| `switch` | `Switch` | `Primitive.Switch` | [Switch](/docs/primitives/basic/#primitiveswitch) |
| `tree` + `treeitem` | `TreeView` | `Primitive.Tree` (`.Item`), `useTree()` | [Tree](/docs/primitives/data-display/#primitivetree--usetree) |

*(The remaining engine roles `text` and `img` are published natively by `<Text>`, `<Paragraph>`, `<Image>`, `<Svg>`, and `<Icon>` — see [Rendering](/docs/rendering/rect/) and [Text](/docs/text/).)*
