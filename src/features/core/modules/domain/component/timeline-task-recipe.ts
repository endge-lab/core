import type { TimelineRecipeStyle, TimelineRecipeStyleValues } from './timeline-recipe-style'
import type { TimelineRecipeTooltip } from './timeline-tooltips'
import { evaluateTimelineRecipeExpression, isTimelineRecipeColor, timelineRecipeStyleExpressions, validateTimelineRecipeStyle } from './timeline-recipe-style'
import { timelineRecipeTextSource } from './timeline-recipe-text-template'

export type TimelineRecipeAlign = 'left' | 'center' | 'right'

export type TimelineRecipeFill
  = | string
    | { type: 'stripe', background: string, color: string, width: number, angle: number }
    | { type: 'linear-gradient', from: string, to: string, angle: number }

export interface TimelineRecipeBorder {
  color: string
  width: number
  style: 'solid' | 'dashed'
}

const iconShapeAttributes = {
  path: ['d'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
} as const

export interface TimelineRecipeIconShape {
  tag: keyof typeof iconShapeAttributes
  attrs: Record<string, string>
}

export interface TimelineRecipeContent {
  type: 'text' | 'icon'
  align: TimelineRecipeAlign
  value: string
  format?: 'text' | 'markdown'
  template?: true
  when?: string
  field?: string
  expression?: string
  textStyle?: TimelineRecipeTextStyle
  iconSource?: 'asset' | 'lucide'
  iconShapes?: TimelineRecipeIconShape[]
  iconVariants?: { name: string, shapes: TimelineRecipeIconShape[] }[]
  iconColor?: string
}

export interface TimelineRecipeTextStyle {
  family?: string
  size?: number
  color?: string
  bold?: boolean
  italic?: boolean
  vertical?: 'top' | 'middle' | 'bottom'
  ellipsis?: boolean
  clip?: boolean
  lineHeight?: number
  paddingX?: number
  minWidth?: number
  minHeight?: number
}

export type TimelineRecipeEdge = 'start' | 'end'

export type TimelineRecipeBoundary
  = ({ mode: 'ratio', edge?: TimelineRecipeEdge }
    | { mode: 'px', edge: TimelineRecipeEdge }
    | { mode: 'time', field: string, anchorExpression?: string, offsetField?: string, subtract?: boolean })
  & { offset: number, offsetExpression?: string }

export type TimelineRecipeFlowAlignment = 'start' | 'center' | 'end'
export type TimelineRecipeFlowDistribution = 'space-between' | 'space-around' | 'space-evenly'

export interface TimelineRecipeFlow {
  direction: 'row' | 'column'
  alignX?: TimelineRecipeFlowAlignment
  alignY?: TimelineRecipeFlowAlignment
  distribution?: TimelineRecipeFlowDistribution
  crossAlignment?: 'stretch' | 'baseline'
  gap?: number
  padding?: number
}

export interface TimelineRecipeRect {
  id: string
  blockId?: string
  type: 'rect'
  fill: TimelineRecipeFill
  border?: TimelineRecipeBorder
  opacity?: number
  radius?: number
  visible?: boolean
  content?: TimelineRecipeContent
  appearance?: TimelineRecipeStyle
  flow?: TimelineRecipeFlow
}

export interface TimelineRecipeSplit {
  id: string
  type: 'split'
  axis: 'x' | 'y'
  at: TimelineRecipeBoundary
  first: TimelineRecipeNode
  second: TimelineRecipeNode
}

export type TimelineRecipeNode = TimelineRecipeRect | TimelineRecipeSplit

export interface TimelineRecipeOverlay extends TimelineRecipeRect {
  top: number
  height: number
  from?: TimelineRecipeBoundary
  to?: TimelineRecipeBoundary
}

export type TimelineRecipeShape = 'rect' | 'circle' | 'diamond' | 'triangle'

export type TimelineRecipeElementX = TimelineRecipeBoundary | {
  mode: 'time-offset'
  edge: TimelineRecipeEdge
  offset: number
  offsetExpression?: string
}

export interface TimelineRecipeElement extends TimelineRecipeRect {
  shape: TimelineRecipeShape
  position: {
    blockId?: string
    mode?: 'free' | 'flow'
    x: TimelineRecipeElementX
    y: Exclude<TimelineRecipeBoundary, { mode: 'time' }>
    width: number
    height: number
    flowFill?: true
  }
}

export interface TimelineRecipeLayout {
  backdrop?: Omit<TimelineRecipeRect, 'content'>
  layout: TimelineRecipeNode
  overlays?: TimelineRecipeOverlay[]
  elements?: TimelineRecipeElement[]
  basePaused?: boolean
  tooltip?: TimelineRecipeTooltip
  baseTooltip?: TimelineRecipeTooltip
  variants?: TimelineRecipeLayoutVariant[]
}

export interface TimelineRecipeLayoutVariant {
  id: string
  name: string
  paused?: boolean
  when?: string
  minWidthPx?: number
  maxWidthPx?: number
  tooltip?: TimelineRecipeTooltip
  recipe: Omit<TimelineRecipeLayout, 'variants' | 'basePaused' | 'tooltip' | 'baseTooltip'>
}

export interface TimelineRecipeBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface TimelineRecipeGeometry {
  rectangles: Record<string, TimelineRecipeBounds>
  dividers: Record<string, { bounds: TimelineRecipeBounds, position: number, axis: 'x' | 'y', invalid: boolean }>
  elementClips?: Record<string, TimelineRecipeBounds>
  frames?: Record<string, TimelineRecipeBounds>
}

interface TimelineRecipeGeometryInput {
  bounds: TimelineRecipeBounds
  insets?: Readonly<Record<string, number>>
  task: object
  timeToPx: (time: number) => number
  pxPerMs?: number
  measureBaseline?: (element: TimelineRecipeElement, width: number, height: number) => number | undefined
  evaluate?: (expression: string) => unknown
  styles?: Readonly<Record<string, Partial<TimelineRecipeStyleValues>>>
}

export function createTimelineRecipeLayout(): TimelineRecipeLayout {
  return {
    backdrop: { id: 'backdrop', type: 'rect', fill: 'transparent' },
    layout: { id: 'body', type: 'rect', fill: 'transparent' },
  }
}

export function isTimelineRecipeContentOnly(rect: TimelineRecipeRect): boolean {
  const style = rect.appearance
  const paintsBackground = style?.expressions?.fill || style?.expressions?.borderVisible || style?.colors?.fill?.length
    || style?.rules?.some(rule => rule.texture || rule.values.fill !== undefined || rule.values.borderVisible !== undefined)
  return Boolean(rect.content && rect.fill === 'transparent' && !rect.border && !paintsBackground)
}

/** Moves a saved, full-size label into the backdrop flow, keeping its ID and content. */
export function timelineRecipeWithFlowContent(
  recipe: TimelineRecipeLayout,
  framedIds?: Readonly<Record<string, unknown>>,
): TimelineRecipeLayout {
  const { backdrop, layout, elements } = recipe
  if (!backdrop?.flow || layout.type !== 'rect'
    || !isTimelineRecipeContentOnly(layout) || framedIds?.[layout.id]
    || elements?.some(item => item.position.blockId === layout.id)) {
    return recipe
  }
  const ids = new Set(timelineRecipeRects(recipe).map(rect => rect.id))
  let bodyId = `${layout.id}-layout`
  while (ids.has(bodyId)) {
    bodyId += '-'
  }
  const center = { mode: 'ratio', offset: 0.5 } as const
  const textStyle = layout.content?.textStyle
  const content: TimelineRecipeElement = {
    ...layout,
    // Older editors allowed setting a flow on the label itself even when it had no children.
    flow: undefined,
    shape: 'rect',
    position: {
      blockId: backdrop.id,
      mode: 'flow',
      x: center,
      y: center,
      width: 72,
      height: Math.max(14, textStyle?.lineHeight ?? 0, textStyle?.minHeight ?? 0, Math.ceil((textStyle?.size ?? 11) * 1.25)),
      flowFill: true,
    },
  }
  return { ...recipe, layout: { id: bodyId, type: 'rect', fill: 'transparent' }, elements: [...(elements ?? []), content] }
}

export function timelineRecipeIconSvg(shapes: readonly TimelineRecipeIconShape[], color = '#fff'): string {
  const paint = isTimelineRecipeColor(color) ? color.trim() : '#fff'
  const geometry = shapes.map(({ tag, attrs }) => {
    if (!Object.hasOwn(iconShapeAttributes, tag)) {
      throw new Error('Некорректная фигура SVG-иконки.')
    }
    const allowed: readonly string[] = iconShapeAttributes[tag]
    const attributes = Object.entries(attrs).map(([name, value]) => {
      if (name === 'fill' && value === 'currentColor') {
        return ' fill="currentColor"'
      }
      if (!allowed.includes(name) || typeof value !== 'string' || value.length > 2048
        || !(name === 'd' ? /^[MZLHVCSQTAE\d\s.,+-]+$/i : /^[E\d\s.,+-]+$/i).test(value)) {
        throw new Error('Некорректный атрибут SVG-иконки.')
      }
      return ` ${name}="${value}"`
    })
    return `<${tag}${attributes.join('')}/>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" color="${paint}" fill="none" stroke="${paint}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${geometry.join('')}</svg>`
}

export function timelineRecipeField(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (
    key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
    && value != null && typeof value === 'object' && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined
  ), source)
}

export function timelineRecipeTaskPath(path: string): string {
  return `$task${path.split('.').map(key => /^[a-z_$][\w$]*$/i.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`).join('')}`
}

export function readTimelineRecipeText(content: TimelineRecipeContent, task: object, evaluate?: (expression: string) => unknown): string {
  if (content.template) {
    const source = timelineRecipeTextSource(content.value)
    if (source.kind !== 'expression') {
      return source.value
    }
    const value = evaluateTimelineRecipeExpression(source.value, evaluate)
    return typeof value === 'string' ? value : ''
  }
  const value = content.expression ? evaluateTimelineRecipeExpression(content.expression, evaluate) : content.field ? timelineRecipeField(task, content.field) : undefined
  try {
    return String(value ?? content.value)
  }
  catch {
    return content.value
  }
}

export function isTimelineRecipeContentVisible(content: TimelineRecipeContent, evaluate?: (expression: string) => unknown): boolean {
  return content.when === undefined || Boolean(evaluateTimelineRecipeExpression(content.when, evaluate))
}

export const TIMELINE_RECIPE_EXPRESSION_PREFIX = 'recipeExpression:'

export function timelineRecipeExpressions(recipe: TimelineRecipeLayout): string[] {
  const expressions = new Set<string>()
  function add(source: string | undefined): void {
    if (source) {
      expressions.add(source)
    }
  }
  function boundary(at: TimelineRecipeElementX | undefined): void {
    add(at?.offsetExpression)
    if (at?.mode === 'time') {
      add(at.anchorExpression)
    }
  }
  function visit(node: TimelineRecipeNode): void {
    if (node.type === 'split') {
      boundary(node.at)
      visit(node.first)
      visit(node.second)
    }
    else {
      const content = node.content
      if (content?.template) {
        const source = timelineRecipeTextSource(content.value)
        if (source.kind === 'expression') {
          add(source.value)
        }
      }
      else {
        add(content?.expression)
      }
      add(node.content?.when)
      if (node.appearance) {
        for (const expression of timelineRecipeStyleExpressions(node.appearance)) {
          add(expression)
        }
      }
    }
  }
  if (recipe.backdrop) {
    visit(recipe.backdrop)
  }
  visit(recipe.layout)
  for (const overlay of recipe.overlays ?? []) {
    visit(overlay)
    boundary(overlay.from)
    boundary(overlay.to)
  }
  for (const element of recipe.elements ?? []) {
    visit(element)
    boundary(element.position.x)
    boundary(element.position.y)
  }
  for (const variant of recipe.variants ?? []) {
    add(variant.when)
    for (const expression of timelineRecipeExpressions(variant.recipe)) {
      add(expression)
    }
  }
  return [...expressions]
}

export function timelineRecipeInstant(value: unknown): number {
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'string' && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    return Date.parse(value)
  }
  return Number.NaN
}

const startTimeEdge = 1
const endTimeEdge = 2

function splitTimeEdges(node: TimelineRecipeSplit, inherited: number, second: boolean, valid: boolean): number {
  if (node.axis === 'y') {
    return inherited
  }
  const dividerHasTime = node.at.mode === 'time' && valid
  return second
    ? (inherited & endTimeEdge) | (dividerHasTime ? startTimeEdge : 0)
    : (inherited & startTimeEdge) | (dividerHasTime ? endTimeEdge : 0)
}

export function timelineRecipeBlockTimeEdges(root: TimelineRecipeNode, id: string): { start: boolean, end: boolean } {
  function find(node: TimelineRecipeNode, edges: number): number | undefined {
    if (node.type === 'rect') {
      return node.id === id ? edges : undefined
    }
    return find(node.first, splitTimeEdges(node, edges, false, true))
      ?? find(node.second, splitTimeEdges(node, edges, true, true))
  }
  const edges = find(root, 0) ?? 0
  return { start: Boolean(edges & startTimeEdge), end: Boolean(edges & endTimeEdge) }
}

function boundaryPosition(
  boundary: TimelineRecipeElementX,
  start: number,
  size: number,
  input: TimelineRecipeGeometryInput,
  timeEdges = 0,
): number {
  const offset = boundary.offsetExpression ? evaluateTimelineRecipeExpression(boundary.offsetExpression, input.evaluate) : boundary.offset
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    return Number.NaN
  }
  if (boundary.mode === 'px') {
    return boundary.edge === 'end' ? start + size - offset : start + offset
  }
  if (boundary.mode === 'ratio') {
    const ratio = boundary.offsetExpression ? offset / 100 : offset
    return start + size * (boundary.edge === 'end' ? 1 - ratio : ratio)
  }
  if (boundary.mode === 'time-offset') {
    const fromEnd = boundary.edge === 'end'
    if (!(timeEdges & (fromEnd ? endTimeEdge : startTimeEdge)) || input.pxPerMs === undefined) {
      return Number.NaN
    }
    const delta = offset * input.pxPerMs
    return fromEnd ? start + size - delta : start + delta
  }
  const timestamp = timelineRecipeInstant(boundary.anchorExpression
    ? evaluateTimelineRecipeExpression(boundary.anchorExpression, input.evaluate)
    : timelineRecipeField(input.task, boundary.field))
  const delta = !boundary.offsetExpression && boundary.offsetField ? timelineRecipeField(input.task, boundary.offsetField) : 0
  return typeof delta === 'number'
    ? input.timeToPx(timestamp + offset + (boundary.subtract ? -delta : delta))
    : Number.NaN
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function flowOffset(available: number, occupied: number, alignment?: TimelineRecipeFlowAlignment): number {
  if (alignment === 'center') {
    return (available - occupied) / 2
  }
  return alignment === 'end' ? available - occupied : 0
}

export function measureTimelineRecipe(recipe: TimelineRecipeLayout, input: TimelineRecipeGeometryInput): TimelineRecipeGeometry {
  const rectangles: TimelineRecipeGeometry['rectangles'] = Object.create(null)
  const dividers: TimelineRecipeGeometry['dividers'] = Object.create(null)
  const elementClips: NonNullable<TimelineRecipeGeometry['elementClips']> | undefined = recipe.elements?.length ? Object.create(null) : undefined
  const frames: TimelineRecipeGeometry['frames'] = input.insets && Object.create(null)
  const children = new Map<string | undefined, TimelineRecipeElement[]>()
  for (const element of recipe.elements ?? []) {
    const id = element.position.blockId
    const siblings = children.get(id)
    if (siblings) {
      siblings.push(element)
    }
    else {
      children.set(id, [element])
    }
  }

  function placeChildren(parent: TimelineRecipeBounds, clip: TimelineRecipeBounds, container?: TimelineRecipeRect, timeEdges = 0) {
    const siblings = children.get(container?.id)
    if (!elementClips || !siblings || (container && (input.styles?.[container.id]?.visible ?? container.visible) === false)) {
      return
    }
    const flow = container?.flow
    const horizontal = flow?.direction === 'row'
    const flowStyle = flow && container ? input.styles?.[container.id] : undefined
    const gap = flowStyle?.flowGap ?? flow?.gap ?? 0
    const padding = flowStyle?.flowPadding ?? flow?.padding ?? 0
    const paddingX = Math.min(padding, parent.width / 2)
    const paddingY = Math.min(padding, parent.height / 2)
    const innerWidth = parent.width - 2 * paddingX
    const innerHeight = parent.height - 2 * paddingY
    const cross = flow?.crossAlignment
    const useBaseline = horizontal && cross === 'baseline'
    const mainSize = horizontal ? innerWidth : innerHeight
    let occupied = 0
    let count = 0
    let fillCount = 0
    const parts = siblings.map((element) => {
      const style = input.styles?.[element.id]
      const hidden = (style?.visible ?? element.visible) === false
      const inFlow = flow && element.position.mode === 'flow'
      const stretch = inFlow && cross === 'stretch' && element.shape !== 'circle'
      const fill = Boolean(inFlow && element.position.flowFill && style?.layerWidth === undefined)
      const width = !horizontal && (stretch || fill) ? innerWidth : style?.layerWidth ?? element.position.width
      const height = element.shape === 'circle' ? width : stretch && horizontal ? innerHeight : style?.layerHeight ?? element.position.height
      if (inFlow && !hidden) {
        occupied += (horizontal ? (fill ? 0 : width) : height) + (count ? gap : 0)
        count++
        if (horizontal && fill) {
          fillCount++
        }
      }
      return { element, width, height, hidden, fill, inFlow, baseline: 0 }
    })
    const free = Math.max(0, mainSize - occupied)
    if (fillCount) {
      const space = free / fillCount
      for (const part of parts) {
        if (part.fill) {
          part.width = space
        }
      }
      occupied += free
    }
    let maxBaseline = 0
    if (useBaseline) {
      for (const part of parts) {
        if (part.inFlow && !part.hidden) {
          part.baseline = input.measureBaseline?.(part.element, part.width, part.height) ?? part.height
          maxBaseline = Math.max(maxBaseline, part.baseline)
        }
      }
    }
    const remaining = Math.max(0, mainSize - occupied)
    let leading = 0
    let extraGap = 0
    if (flow?.distribution === 'space-between') {
      extraGap = count > 1 ? remaining / (count - 1) : 0
    }
    else if (flow?.distribution === 'space-around' && count) {
      extraGap = remaining / count
      leading = extraGap / 2
    }
    else if (flow?.distribution === 'space-evenly') {
      extraGap = remaining / (count + 1)
      leading = extraGap
    }
    else {
      leading = flowOffset(mainSize, occupied, horizontal ? flow?.alignX : flow?.alignY)
    }
    let cursor = (horizontal ? parent.x + paddingX : parent.y + paddingY) + leading
    const across = cross === 'stretch' ? 'center' : horizontal ? flow?.alignY : flow?.alignX
    for (const { element, width, height, hidden, baseline } of parts) {
      let left: number
      let top: number
      const inFlow = flow && element.position.mode === 'flow'
      if (inFlow) {
        if (hidden) {
          continue
        }
        left = horizontal ? cursor : parent.x + paddingX + flowOffset(innerWidth, width, across)
        const verticalOffset = useBaseline ? maxBaseline - baseline : flowOffset(innerHeight, height, across)
        top = horizontal ? parent.y + paddingY + verticalOffset : cursor
        cursor += (horizontal ? width : height) + gap + extraGap
      }
      else {
        left = boundaryPosition(element.position.x, parent.x, parent.width, input, timeEdges) - width / 2
        top = boundaryPosition(element.position.y, parent.y, parent.height, input) - height / 2
      }
      if (!Number.isFinite(left) || !Number.isFinite(top) || width <= 0 || height <= 0) {
        continue
      }
      const x = Math.max(left, clip.x, inFlow ? parent.x + paddingX : clip.x)
      const y = Math.max(top, clip.y, inFlow ? parent.y + paddingY : clip.y)
      const clipWidth = Math.min(left + width, clip.x + clip.width, inFlow ? parent.x + parent.width - paddingX : clip.x + clip.width) - x
      const clipHeight = Math.min(top + height, clip.y + clip.height, inFlow ? parent.y + parent.height - paddingY : clip.y + clip.height) - y
      if (clipWidth > 0 && clipHeight > 0) {
        const bounds = { x: left, y: top, width, height }
        const intersection = { x, y, width: clipWidth, height: clipHeight }
        rectangles[element.id] = bounds
        elementClips[element.id] = intersection
        placeChildren(bounds, intersection, element)
      }
    }
  }

  function visit(node: TimelineRecipeNode, bounds: TimelineRecipeBounds, timeEdges = 0) {
    const inset = input.insets?.[node.id] ?? 0
    if (frames && input.insets?.[node.id] !== undefined) {
      frames[node.id] = bounds
    }
    const paddingX = Math.min(inset, Math.max(0, (bounds.width - 12) / 2))
    const paddingY = Math.min(inset, bounds.height / 2)
    const inner = inset
      ? {
          x: bounds.x + paddingX,
          y: bounds.y + paddingY,
          width: bounds.width - 2 * paddingX,
          height: bounds.height - 2 * paddingY,
        }
      : bounds
    if (paddingX > 0) {
      timeEdges = 0
    }
    if (node.type === 'rect') {
      rectangles[node.id] = bounds
      placeChildren(inner, inner, node, timeEdges)
      return
    }
    bounds = inner
    const horizontal = node.axis === 'x'
    const start = horizontal ? bounds.x : bounds.y
    const size = horizontal ? bounds.width : bounds.height
    const point = boundaryPosition(node.at, start, size, input)
    const valid = Number.isFinite(point)
    const position = valid ? clamp(point, start, start + size) : start + size / 2
    const first = position - start
    dividers[node.id] = { bounds, position, axis: node.axis, invalid: !valid }
    visit(
      node.first,
      horizontal ? { ...bounds, width: first } : { ...bounds, height: first },
      splitTimeEdges(node, timeEdges, false, valid),
    )
    visit(
      node.second,
      horizontal ? { ...bounds, x: position, width: size - first } : { ...bounds, y: position, height: size - first },
      splitTimeEdges(node, timeEdges, true, valid),
    )
  }
  if (recipe.backdrop) {
    rectangles[recipe.backdrop.id] = input.bounds
    placeChildren(input.bounds, input.bounds, recipe.backdrop, startTimeEdge | endTimeEdge)
  }
  visit(recipe.layout, input.bounds)
  const { x, y, width, height } = input.bounds
  for (const overlay of recipe.overlays ?? []) {
    const style = input.styles?.[overlay.id]
    const top = style?.layerTop ?? overlay.top
    const layerHeight = style?.layerHeight ?? overlay.height
    const from = overlay.from ? boundaryPosition(overlay.from, x, width, input) : x
    const to = overlay.to ? boundaryPosition(overlay.to, x, width, input) : x + width
    if (Number.isFinite(from) && Number.isFinite(to) && from < to) {
      const left = clamp(from, x, x + width)
      rectangles[overlay.id] = {
        x: left,
        y: y + Math.min(top, height),
        width: clamp(to, left, x + width) - left,
        height: clamp(layerHeight, 0, Math.max(0, height - top)),
      }
    }
  }
  placeChildren(input.bounds, input.bounds, undefined, startTimeEdge | endTimeEdge)
  return { rectangles, dividers, ...(elementClips ? { elementClips } : {}), ...(frames ? { frames } : {}) }
}

export function timelineRecipeRects(recipe: TimelineRecipeLayout): TimelineRecipeRect[] {
  const rects: TimelineRecipeRect[] = []
  function collect(node: TimelineRecipeNode) {
    if (node.type === 'rect') {
      rects.push(node)
    }
    else {
      collect(node.first)
      collect(node.second)
    }
  }
  if (recipe.backdrop) {
    rects.push(recipe.backdrop)
  }
  collect(recipe.layout)
  rects.push(...(recipe.overlays ?? []))
  const elements = new Map(recipe.elements?.map(item => [item.id, item]))
  function collectElement(element: TimelineRecipeElement) {
    if (!elements.delete(element.id)) {
      return
    }
    const parent = element.position.blockId && elements.get(element.position.blockId)
    if (parent) {
      collectElement(parent)
    }
    rects.push(element)
  }
  elements.forEach(collectElement)
  return rects
}

export function validateTimelineRecipeLayout(value: unknown, options?: { tooltip?: boolean, cell?: boolean }): asserts value is TimelineRecipeLayout {
  const spatial = options?.tooltip || options?.cell
  const pointerIds = new Set<string>()
  function iconShapes(value: unknown): void {
    if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
      throw new Error('Выберите иконку из каталога Lucide.')
    }
    for (const shape of value as unknown[]) {
      record(record(shape).attrs)
    }
    timelineRecipeIconSvg(value as TimelineRecipeIconShape[])
  }
  function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Ожидается объект рецепта.')
    }
    return value as Record<string, unknown>
  }
  function number(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
  }
  function color(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0
  }
  function fill(value: unknown): void {
    if (color(value)) {
      return
    }
    const style = record(value)
    const paint = (value: unknown) => color(value) && /^(?:transparent|#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8}))$/i.test(value)
    if (number(style.angle) && (
      (style.type === 'linear-gradient' && paint(style.from) && paint(style.to))
      || (style.type === 'stripe' && paint(style.background) && paint(style.color)
        && number(style.width) && style.width >= 1 && style.width <= (options?.tooltip ? 128 : 16))
    )) {
      return
    }
    throw new Error('Проверьте тип и параметры заливки блока.')
  }
  function boundary(raw: unknown, allowTime: boolean, allowRatio = allowTime, allowTimeOffset = false) {
    const at = record(raw)
    if (!number(at.offset) || (at.offsetExpression !== undefined && !color(at.offsetExpression))) {
      throw new Error('Смещение границы должно быть числом.')
    }
    if (at.mode === 'px' && (at.edge === 'start' || at.edge === 'end')) {
      return
    }
    if (allowRatio && at.mode === 'ratio' && at.offset >= 0 && at.offset <= 1
      && (at.edge === undefined || at.edge === 'start' || at.edge === 'end')) {
      return
    }
    if (allowTimeOffset && !spatial && at.mode === 'time-offset' && (at.edge === 'start' || at.edge === 'end')) {
      return
    }
    if (allowTime && !spatial && at.mode === 'time' && typeof at.field === 'string' && at.field.length > 0
      && (at.anchorExpression === undefined || color(at.anchorExpression))
      && (at.offsetField === undefined || typeof at.offsetField === 'string')
      && (at.subtract === undefined || typeof at.subtract === 'boolean')) {
      return
    }
    throw new Error('Некорректная привязка границы.')
  }
  const ids = new Set<string>()
  const blockIds = new Set<string>()
  function validateFlow(value: unknown) {
    const flow = record(value)
    const alignments: unknown[] = ['start', 'center', 'end']
    const distributions: unknown[] = ['space-between', 'space-around', 'space-evenly']
    if ((flow.direction !== 'row' && flow.direction !== 'column')
      || [flow.alignX, flow.alignY].some(value => value !== undefined && !alignments.includes(value))
      || (flow.distribution !== undefined && !distributions.includes(flow.distribution))
      || (flow.crossAlignment !== undefined && flow.crossAlignment !== 'stretch' && !(flow.crossAlignment === 'baseline' && flow.direction === 'row'))
      || [flow.gap, flow.padding].some(value => value !== undefined && (!number(value) || value < 0))) {
      throw new Error('Проверьте направление, выравнивание, интервал и отступ компоновки.')
    }
  }
  function node(value: unknown, depth: number, layoutNode = false): Record<string, unknown> {
    const item = record(value)
    if (depth > 16 || ids.size >= (options?.tooltip ? 512 : 256) || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id)) {
      throw new Error('У каждого блока должен быть уникальный ID. Проверьте глубину и количество блоков.')
    }
    ids.add(item.id)
    if (item.type === 'split') {
      if ((item.axis !== 'x' && item.axis !== 'y') || item.flow !== undefined) {
        throw new Error('Для деления нужна ось X или Y.')
      }
      boundary(item.at, item.axis === 'x', item.axis === 'x' || spatial)
      node(item.first, depth + 1, layoutNode)
      node(item.second, depth + 1, layoutNode)
      return item
    }
    if (item.type !== 'rect') {
      throw new Error('Ожидается прямоугольник рецепта.')
    }
    if (item.blockId !== undefined) {
      if (typeof item.blockId !== 'string' || !item.blockId.trim() || item.blockId !== item.blockId.trim() || pointerIds.has(item.blockId)) {
        throw new Error('Укажите уникальный ID блока в пределах макета.')
      }
      pointerIds.add(item.blockId)
    }
    if (layoutNode) {
      blockIds.add(item.id)
    }
    if (item.flow !== undefined) {
      validateFlow(item.flow)
    }
    fill(item.fill)
    if (item.visible !== undefined && typeof item.visible !== 'boolean') {
      throw new TypeError('Видимость блока должна быть логическим значением.')
    }
    if (item.appearance !== undefined) {
      validateTimelineRecipeStyle(item.appearance, item.fill, fill)
    }
    if (item.opacity !== undefined && (!number(item.opacity) || item.opacity < 0 || item.opacity > 1)) {
      throw new Error('Прозрачность должна быть числом от 0 до 1.')
    }
    if (item.radius !== undefined && (!number(item.radius) || item.radius < 0)) {
      throw new Error('Скругление должно быть неотрицательным числом.')
    }
    if (!options?.tooltip && typeof item.fill !== 'string' && (item.opacity !== undefined || item.radius !== undefined)) {
      throw new Error('Прозрачность и скругление доступны для сплошной заливки.')
    }
    if (item.border !== undefined) {
      const border = record(item.border)
      if (!color(border.color) || !number(border.width) || border.width <= 0 || border.width > 16
        || (border.style !== 'solid' && border.style !== 'dashed')) {
        throw new Error('Проверьте цвет, толщину и стиль рамки.')
      }
    }
    if (item.content !== undefined) {
      const content = record(item.content)
      if ((content.type !== 'text' && content.type !== 'icon') || typeof content.value !== 'string'
        || (content.format !== undefined && (content.type !== 'text' || (content.format !== 'text' && content.format !== 'markdown')))
        || (content.field !== undefined && typeof content.field !== 'string')
        || (content.align !== 'left' && content.align !== 'center' && content.align !== 'right')) {
        throw new Error('Проверьте содержимое прямоугольника и выравнивание.')
      }
      if (content.expression !== undefined && (content.type !== 'text' || !color(content.expression))) {
        throw new Error('Для текста нужно непустое выражение.')
      }
      if (content.template !== undefined
        && (content.type !== 'text' || content.template !== true || content.expression !== undefined || content.field !== undefined
          || timelineRecipeTextSource(content.value).kind === 'invalid')) {
        throw new Error('Проверьте выражения в шаблоне текста.')
      }
      if (content.when !== undefined && !color(content.when)) {
        throw new Error('Условие видимости содержимого должно быть непустым выражением.')
      }
      if (content.textStyle !== undefined) {
        const style = record(content.textStyle)
        if (content.type !== 'text'
          || ['family', 'color'].some(key => style[key] !== undefined && !color(style[key]))
          || ['bold', 'italic', 'clip', 'ellipsis'].some(key => style[key] !== undefined && typeof style[key] !== 'boolean')
          || (style.vertical !== undefined && !['top', 'middle', 'bottom'].includes(String(style.vertical)))
          || ['size', 'lineHeight', 'paddingX', 'minWidth', 'minHeight'].some((key) => {
            const value = style[key]
            return value !== undefined && (!number(value) || value < (key === 'size' || key === 'lineHeight' ? 1 : 0))
          })) {
          throw new Error('Проверьте параметры оформления текста.')
        }
      }
      if (content.iconSource !== undefined) {
        if (content.type !== 'icon' || (content.iconSource !== 'asset' && content.iconSource !== 'lucide')) {
          throw new Error('Проверьте источник иконки.')
        }
        if (content.iconSource === 'lucide') {
          if (!content.value.trim()) {
            throw new Error('Выберите иконку из каталога Lucide.')
          }
          iconShapes(content.iconShapes)
        }
      }
      if (content.iconColor !== undefined && (content.type !== 'icon' || !isTimelineRecipeColor(content.iconColor))) {
        throw new Error('Проверьте цвет иконки.')
      }
      if (content.iconVariants !== undefined) {
        if (content.iconSource !== 'lucide' || !Array.isArray(content.iconVariants) || content.iconVariants.length > 32) {
          throw new Error('Проверьте варианты иконки из каталога Lucide.')
        }
        const names = new Set<string>()
        for (const entry of content.iconVariants as unknown[]) {
          const { name, shapes } = record(entry)
          if (typeof name !== 'string' || !name.trim() || names.has(name)) {
            throw new Error('Укажите уникальные названия вариантов иконки.')
          }
          names.add(name)
          iconShapes(shapes)
        }
      }
    }
    return item
  }
  const recipe = record(value)
  if ((options?.tooltip && (recipe.tooltip !== undefined || recipe.baseTooltip !== undefined))
    || (recipe.baseTooltip !== undefined && (!Array.isArray(recipe.variants) || !recipe.variants.length))) {
    throw new TypeError('Переопределение тултипа доступно у рецепта балки, а основной макет должен иметь варианты.')
  }
  if (recipe.basePaused !== undefined && (typeof recipe.basePaused !== 'boolean'
    || options?.tooltip || !Array.isArray(recipe.variants) || !recipe.variants.length)) {
    throw new TypeError('Пауза основного макета доступна у рецепта с вариантами.')
  }
  if (recipe.variants !== undefined) {
    if (options?.tooltip || !Array.isArray(recipe.variants) || recipe.variants.length > 32) {
      throw new TypeError('Укажите до 32 вариантов макета балки.')
    }
    const variantIds = new Set<string>()
    for (const raw of recipe.variants) {
      const { id, name, paused, when, minWidthPx, maxWidthPx, recipe: layout } = record(raw)
      if (!color(id) || variantIds.has(id as string) || !color(name)
        || (paused !== undefined && typeof paused !== 'boolean')
        || (when !== undefined && !color(when))
        || (minWidthPx !== undefined && (!number(minWidthPx) || minWidthPx < 0))
        || (maxWidthPx !== undefined && (!number(maxWidthPx) || maxWidthPx < 0))
        || (number(minWidthPx) && number(maxWidthPx) && maxWidthPx < minWidthPx)
        || record(layout).variants !== undefined || record(layout).basePaused !== undefined
        || record(layout).tooltip !== undefined || record(layout).baseTooltip !== undefined) {
        throw new TypeError('Проверьте ID, название и условие варианта макета.')
      }
      variantIds.add(id as string)
      validateTimelineRecipeLayout(layout, options)
    }
  }
  if (recipe.backdrop !== undefined) {
    const backdrop = record(recipe.backdrop)
    if (backdrop.type !== 'rect' || backdrop.content !== undefined) {
      throw new TypeError('Подложка должна быть прямоугольником. Добавьте содержимое отдельным блоком.')
    }
    node(backdrop, 0, true)
  }
  node(recipe.layout, 0, true)
  const overlays = recipe.overlays === undefined ? [] : recipe.overlays
  if (!Array.isArray(overlays)) {
    throw new TypeError('Слои должны быть массивом.')
  }
  for (const value of overlays) {
    const item = node(value, 0)
    if (item.type !== 'rect' || item.flow !== undefined || !number(item.top) || item.top < 0 || !number(item.height) || item.height <= 0) {
      throw new Error('Слою нужны положительная высота и отступ от верха.')
    }
    if (item.opacity !== undefined || item.radius !== undefined) {
      throw new Error('Прозрачность и скругление доступны для основных блоков.')
    }
    if (item.from !== undefined) {
      boundary(item.from, true)
    }
    if (item.to !== undefined) {
      boundary(item.to, true)
    }
  }
  if (recipe.elements !== undefined) {
    if (!Array.isArray(recipe.elements)) {
      throw new TypeError('Примитивы должны быть массивом.')
    }
    const elementParents = new Map<string, string | undefined>()
    for (const value of recipe.elements) {
      const item = node(value, 0)
      const position = record(item.position)
      if (item.type !== 'rect' || (typeof item.shape !== 'string' || !['rect', 'circle', 'diamond', 'triangle'].includes(item.shape))
        || (item.flow !== undefined && item.shape !== 'rect')
        || (position.blockId !== undefined && typeof position.blockId !== 'string')
        || (position.mode !== undefined && position.mode !== 'free' && position.mode !== 'flow')
        || (position.mode === 'flow' && !position.blockId)
        || (position.flowFill !== undefined && (position.flowFill !== true || item.shape !== 'rect'))
        || !number(position.width) || position.width <= 0 || !number(position.height) || position.height <= 0) {
        throw new Error('Проверьте форму, блок привязки и размеры примитива.')
      }
      boundary(position.x, true, true, true)
      boundary(position.y, false, true)
      const id = item.id as string
      if (item.shape === 'rect') {
        blockIds.add(id)
      }
      elementParents.set(id, position.blockId)
    }
    for (const [id, blockId] of elementParents) {
      const ancestors = new Set([id])
      let parent = blockId
      while (parent !== undefined) {
        if (!blockIds.has(parent) || ancestors.has(parent) || ancestors.size > 16) {
          throw new Error('Проверьте блок привязки. Вложенность не должна превышать 16 уровней или образовывать цикл.')
        }
        ancestors.add(parent)
        parent = elementParents.get(parent)
      }
    }
  }
}

export type TimelineRecipeTarget = 'task' | 'summary' | 'background'

export function isTimelineRecipeTarget(value: unknown): value is TimelineRecipeTarget {
  return value === 'task' || value === 'summary' || value === 'background'
}

/** Classifies intervals in both props.timeline.tasks and props.timeline.backgrounds. */
export function timelineIntervalRecipeTarget(interval: { type?: string, showWhenGroup?: string }): TimelineRecipeTarget | undefined {
  if (interval.type === 'task-group') {
    return undefined
  }
  if (interval.type === 'background') {
    return 'background'
  }
  return interval.showWhenGroup === 'collapsed' ? 'summary' : 'task'
}
