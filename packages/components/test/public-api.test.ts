import { expect, test } from "bun:test"
import { Glob } from "bun"
import { join } from "node:path"

const root = join(import.meta.dir, "../src"), docsRoot = join(import.meta.dir, "../../../docs")
const read = async (directory: string, pattern: string) => new Map(await Promise.all(
  [...new Glob(pattern).scanSync(directory)].map(async file => [join(directory, file), await Bun.file(join(directory, file)).text()] as const)))
const sources = await read(root, "**/*.{ts,tsx}"), docs = [...(await read(docsRoot, "**/*.md")).values()].join("\n")

interface Entry { readonly name: string; readonly isType: boolean }

function entries(file: string): Entry[] {
  return [...sources.get(file)!.matchAll(/export (type )?\{([^}]*)\} from "[^"]+"/g)].flatMap(([, type, names]) =>
    names.split(",").map(name => name.trim()).filter(Boolean)
      .map(name => ({ name: name.replace(/^type /, ""), isType: Boolean(type) || name.startsWith("type ") })))
}

/** Public since 0.1.0 without a word in the docs. Take a name out when it is documented; add none. */
const undocumented = `
  AccordionContent AccordionItem ActiveRowHighlight BreadcrumbEllipsis BreadcrumbItem BreadcrumbSeparator
  ChartRootContext ChartSubplotContext ContextMenuContent ContextMenuItem ContextMenuTrigger DropdownMenuContent
  DropdownMenuItem DropdownMenuTrigger HorizontalScrollbar InputGroupContext LazyMarkdownView MarkdownView
  PrimitiveAccordion PrimitiveAccordionContent PrimitiveAccordionItem PrimitiveAccordionTrigger
  PrimitiveBreadcrumbEllipsis PrimitiveBreadcrumbItem PrimitiveBreadcrumbLink PrimitiveBreadcrumbPage
  PrimitiveBreadcrumbSeparator PrimitiveColorPickerContent PrimitiveColorPickerSwatch PrimitiveColorPickerTrigger
  PrimitiveDatePickerCell PrimitiveDatePickerContent PrimitiveDatePickerTrigger PrimitiveDialogClose
  PrimitiveDialogContent PrimitiveDialogDescription PrimitiveDialogTitle PrimitiveDialogTrigger PrimitiveDisclosure
  PrimitiveDisclosureContent PrimitiveDisclosureTrigger PrimitiveMenu PrimitiveMenuCheckboxItem PrimitiveMenuContent
  PrimitiveMenuItem PrimitiveMenuTrigger PrimitiveNavigation PrimitiveNavigationLink PrimitivePagination
  PrimitivePaginationEllipsis PrimitivePaginationItem PrimitivePaginationNext PrimitivePaginationPrev
  PrimitiveSelect PrimitiveSelectContent PrimitiveSelectGroup PrimitiveSelectItem PrimitiveSelectTrigger
  PrimitiveSelectValue PrimitiveTab PrimitiveTabPanel PrimitiveTable PrimitiveTableBody PrimitiveTableHead
  PrimitiveTableRow PrimitiveTabs PrimitiveTabsList PrimitiveTooltipContent PrimitiveTooltipTrigger PrimitiveTree
  PrimitiveTreeItem TabsContent TabsList TabsTrigger VerticalScrollbar activeRowHighlightVariants
  anchoredOverlayTransition autoIndentNewline buildChartPlot buildSplitDiffRows chartBrushVariants
  chartLegendItemVariants chartReferenceAreaVariants chartReferenceLabelVariants chartSubplotHeaderVariants
  chartTooltipLabelVariants chartTooltipTitleVariants chartTooltipValueVariants codeCopyButtonLabelVariants
  codeCopyButtonVariants codeDiffEmptyVariants codeDiffFilenameVariants codeDiffFoldVariants codeDiffHeaderVariants
  codeDiffLanguageVariants codeDiffSplitHeaderVariants codeDiffSplitPaneLabelVariants codeDiffStatVariants
  codeDiffToggleButtonLabelVariants codeDiffToggleButtonVariants codeDiffToggleGroupVariants codeDiffVariants
  codeEditorVariants codeFilenameVariants codeHeaderVariants codeLanguageVariants codeVariants
  collapseBreadcrumbItems collapseDiffRows computeInlineDiff computeLineDiff connectPressableTarget
  connectTrackTarget createAnimatedNumber createChartBandScale createChartDataLayout createChartLinearScale
  createChartLogScale createChartPlot createChartScale createChartStackLayout createChartTimeScale createImpactPulse
  createModalityTracker createPressableState createSpringTicker createSubplotFrameLayout createTopicBus
  createTrackState defaultChartInset estimateAxisGutterWidth flattenTree formatFileSize formatHexColor
  globalModality hsvToRgb iconifyToSvg indentCodeSelection isIconNode isIconSource isIconifyIcon
  kbdSeparatorVariants markdownViewVariants motionPresets normalizePointerPressure normalizeSvgMarkup
  offsetToLineColumn overlayVariants parseHexColor prefersReducedMotion prepareChartWindow projectDataRegion
  reduceSeriesMinMax resetTooltipWarmup resolveChartInset resolveMotion resolveReductionOptions
  resolveTableColumnTrack resolveYDomain rgbToHsv scrollbarVariants sharedTicker shouldReduceViewport
  slidingHighlightTransition stepDampedSpring toggleLineComment useChartRoot useChartSubplot useIconContext
  useInputGroup useLabelContext useOptionalChartSubplot useRadioGroup useReducedMotion visibleSlice
`.trim().split(/\s+/)

/** Types that 0.1.0 used in a public type without exporting them. */
const unnamed = ["ButtonProps ButtonChild", "ChartPlotHandle ChartPlotBinding", "ChartWindow ChartVisibleSlice",
  "LabelProps LabelChild", "UseSelectOptions SelectStaticOption", "UseSliderOptions MaybeAccessor"]

const index = entries(join(root, "index.ts")), known = new Set(index.map(({ name }) => name))

test("a new public function or component is documented", () => {
  const missing = index.filter(({ name, isType }) => !isType && !new RegExp(`\\b${name}\\b`).test(docs)).map(({ name }) => name)
  expect(missing.sort()).toEqual(undocumented.sort())
})

test("the docs link only to public names", () => {
  const linked = [...docs.matchAll(/@sunglint\/components#(\w+)/g)].map(([, name]) => name)
  expect(linked.length).toBeGreaterThan(50)
  expect([...new Set(linked)].filter(name => !known.has(name))).toEqual([])
})

test("an app can name every type that a public type is made of", () => {
  const declaration = /^export (?:interface|type) (\w+)[\s\S]*?(?=^(?:export|function|const|let|class|interface|type|\/\*\*|\/\/)|(?![\s\S]))/gm
  const declared = new Map([...sources.values()].flatMap(source => [...source.matchAll(declaration)].map(match => [match[1], match[0]] as const)))
  const comments = /\/\*[\s\S]*?\*\/|\/\/.*|"[^"]*"/g
  const missing = index.filter(({ isType }) => isType).flatMap(({ name }) =>
    [...new Set((declared.get(name) ?? "").replace(comments, "").match(/\b[A-Z]\w+\b/g))]
      .filter(used => declared.has(used) && !known.has(used)).map(used => `${name} ${used}`))
  expect(missing.sort()).toEqual(unnamed)
})
