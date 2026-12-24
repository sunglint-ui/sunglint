---
title: "Navigation Primitives"
description: Headless navigation landmark, breadcrumb, pagination and tabs.
sidebar: { label: "Navigation", order: 5 }
---

Behaviour and accessibility with no styling. See [Using Primitives](/docs/primitives/guide/) for hosts, render-prop state and controlled values.

## `Primitive.Navigation`

`Primitive.Navigation` renders a zero-style polymorphic container (`as={Row | Col | Rect | Layers}`) that publishes `role="navigation"` with a descriptive `ariaLabel` (default `"Navigation"`). Every descendant link or button automatically receives `parentId` pointing to the navigation landmark across Web ARIA (`aria-owns`), macOS (`AXLandmarkNavigation` / `AXChildren`), Windows UIA, and `@sunglint/testing` (`within` queries).

Use `<Primitive.Navigation.Link>` with `active` (shorthand for `current="page"`) or `current="step" | "location" | "date" | "time"` to announce the user's current position cleanly without relying on visual highlight colors.

[Primitive.Navigation — Landmark & Active Route Links](./_demos/primitive-navigation.tsx "live group=navigation-primitive-demo tab='Primitive.Navigation' mode=split")

```api-props @sunglint/components#PrimitiveNavigationOwnProps @sunglint/components#PrimitiveNavigationLinkOwnProps
```

## `Primitive.Breadcrumb`

Build custom path trails with `<Primitive.Breadcrumb>` (`role="navigation"`), `<Primitive.Breadcrumb.Link>` (`role="link"`), `<Primitive.Breadcrumb.Page>` (`role="text"` + `current="page"`), `<Primitive.Breadcrumb.Separator>` (hidden from accessibility), and `<Primitive.Breadcrumb.Ellipsis>` (`role="button"` + `expanded`/`onExpand`):

[Primitive.Breadcrumb — Zero-Style Path Trail](./_demos/primitive-breadcrumb.tsx "live group=breadcrumb-primitive-demo tab='Primitive.Breadcrumb' mode=split")

Ready-made: [`Breadcrumb`](/docs/components/navigation/breadcrumb/).

```api-props @sunglint/components#PrimitiveBreadcrumbOwnProps @sunglint/components#PrimitiveBreadcrumbPageOwnProps
```

## `Primitive.Pagination`

Build classic numbered pagination bars with automatic sibling/boundary ellipsis tokens, `role="navigation"` landmark ownership, `current="page"`, and `ArrowLeft` / `ArrowRight` / `Home` / `End` keyboard navigation using `<Primitive.Pagination>`, `.Prev`, `.Next`, `.Item`, and `.Ellipsis`:

[Primitive.Pagination — Zero-Style Numbered Pagination](./_demos/primitive-pagination.tsx "live group=pagination-primitive-demo tab='Primitive.Pagination' mode=split")

### Without the parts

[createPagination()](sym:@sunglint/components#createPagination) holds the same page state for a structure of your own:

[Custom Headless Pagination Built Purely with createPagination()](./_demos/pagination-headless-hook.tsx "live group=pagination-demo tab='Headless Hook' mode=split")

Ready-made: [`Pagination`](/docs/components/navigation/pagination/).

```api-props @sunglint/components#PrimitivePaginationOwnProps @sunglint/components#PrimitivePaginationItemOwnProps @sunglint/components#CreatePaginationOptions @sunglint/components#PaginationController
```

## `Primitive.Tabs`

Build custom segmented controls, sidebars, or tab strips with `<Primitive.Tabs>`, `<Primitive.Tabs.List>` (`role="tablist"`), `<Primitive.Tabs.Tab>` (`role="tab"`, `selected`, roving focus), and `<Primitive.Tabs.Panel>` (`role="tabpanel"`):

[Primitive.Tabs — Zero-Style Tab List & Panels](./_demos/primitive-tabs.tsx "live group=tabs-primitive-demo tab='Primitive.Tabs' mode=split")

Ready-made: [`Tabs`](/docs/components/navigation/tabs/).

```api-props @sunglint/components#PrimitiveTabsOwnProps @sunglint/components#PrimitiveTabOwnProps
```
