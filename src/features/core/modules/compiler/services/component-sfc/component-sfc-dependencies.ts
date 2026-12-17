import type {
  RComponentSFC_RuntimeBoundaryDependency,
  RComponentSFC_RuntimeContextDependency,
  RComponentSFC_RuntimeDependencies,
  RComponentSFC_RuntimeDependency,
  RComponentSFC_RuntimeMetaDependency,
  RComponentSFC_RuntimeTableColumnDependency,
  RComponentSFC_RuntimeVocabDependency,
} from '@/features/core/modules/domain/types/component/sfc/dependencies.types'
import type { ComponentSFCExpressionIR } from '@/features/core/modules/domain/types/component/sfc/expression-ir.types'
import type {
  RComponentSFC_IR,
  RComponentSFC_IR_Directives,
  RComponentSFC_IR_ElementNode,
  RComponentSFC_IR_Node,
  RComponentSFC_IR_Read,
  RComponentSFC_IR_Value,
} from '@/features/core/modules/domain/types/component/sfc/ir.types'
import { createEmptyComponentSFCRuntimeDependencies } from '@/features/core/modules/domain/types/component/sfc/dependencies.types'

// Анализирует SFC IR и собирает runtime-зависимости от входных props.
export function analyzeComponentSFCRuntimeDependencies(
  ir: RComponentSFC_IR | null,
): RComponentSFC_RuntimeDependencies {
  const result = createEmptyComponentSFCRuntimeDependencies()
  if (!ir) {
    return result
  }

  const props = new Set(ir.script.props.map(prop => prop.name))
  const seen = new Set<string>()
  const seenContext = new Set<string>()
  const seenVocabs = new Set<string>()
  const timelineData = new Map<string, RComponentSFC_IR_Value>()
  const columnConditions: RComponentSFC_IR_Read[] = []

  for (const call of ir.script.portCalls) {
    collectValueDependencies(call.input, props, result, seen, seenVocabs)
    collectContextValueDependency(call.input, result.context, seenContext)
    collectMetaValueDependencies(call.input, result.meta ??= [], null)
  }

  for (const node of ir.template.roots) {
    collectNodeDependencies(node, props, result, seen, seenVocabs)
    collectRootContextDependencies(node, props, result.context, seenContext)
    collectBoundaryDependencies(node, props, result, timelineData, columnConditions)
    collectMetaNodeDependencies(node, result.meta ??= [], null)
  }

  if (timelineData.size) {
    // A patch must not hide a data change from other expressions in the same component.
    const patchableData = new Set(result.boundaries.flatMap((boundary) => {
      const value = timelineData.get(boundary.id)
      return boundary.kind === 'timeline' && value ? [value] : []
    }))
    const other = createEmptyComponentSFCRuntimeDependencies()
    const seenOther = new Set<string>()
    const seenOtherVocabs = new Set<string>()
    for (const call of ir.script.portCalls) {
      collectValueDependencies(call.input, props, other, seenOther, seenOtherVocabs)
    }
    for (const node of ir.template.roots) {
      collectNodeDependencies(node, props, other, seenOther, seenOtherVocabs, patchableData)
    }
    result.boundaries = result.boundaries.filter(boundary => boundary.kind !== 'timeline' || !other.props.some(dep => (
      dep.prop === boundary.sourceProp
      && dep.path.slice(0, boundary.sourcePath.length).every((part, index) => boundary.sourcePath[index] === part)
    )))
    const boundaries = new Set(result.boundaries.filter(boundary => boundary.kind === 'timeline').map(boundary => boundary.id))
    const rootProps = new Map<string, RComponentSFC_RuntimeDependency>()
    for (const [id, value] of timelineData) {
      if (boundaries.has(id) || value.kind !== 'expression') {
        continue
      }
      for (const read of value.reads) {
        const dependency = normalizePropDependency(read, props)
        if (dependency) {
          rootProps.set(dependency.prop, { ...dependency, path: [] })
        }
      }
    }
    if (rootProps.size) {
      result.rootProps = [...rootProps.values()]

      // A root watch takes precedence over every boundary on that prop.
      result.boundaries = result.boundaries.filter(boundary => boundary.kind !== 'timeline' || !rootProps.has(boundary.sourceProp))
    }
  }

  // A row patch bypasses the SFC render pass that evaluates structural conditions.
  const conditionReads = columnConditions.flatMap(read => normalizePropDependency(read, props) ?? [])
  for (const boundary of result.boundaries) {
    if (boundary.kind === 'table' && conditionReads.some(read => (
      read.prop === boundary.sourceProp
      && read.path.slice(0, boundary.sourcePath.length).every((part, index) => part === boundary.sourcePath[index])
    ))) {
      boundary.requiresRenderOnSourceChange = true
    }
  }

  result.props = prunePrefixDependencies(result.props)
  result.context = pruneContextPrefixDependencies(result.context)

  return result
}

function collectMetaNodeDependencies(
  node: RComponentSFC_IR_Node,
  result: RComponentSFC_RuntimeMetaDependency[],
  inheritedBoundaryId: string | null,
): void {
  if (node.kind === 'expression') {
    collectMetaValueDependencies(node.value, result, inheritedBoundaryId)
    return
  }
  if (node.kind !== 'element') {
    return
  }

  const boundaryId = node.tag === 'Table' ? node.id : inheritedBoundaryId
  for (const value of Object.values(node.props)) {
    collectMetaValueDependencies(value, result, boundaryId)
  }
  for (const value of [
    node.directives.if,
    node.directives.elseIf,
    node.directives.key,
    node.directives.for?.source,
    node.editable?.value,
    node.editable?.triggers,
  ]) {
    collectMetaValueDependencies(value, result, boundaryId)
  }
  for (const group of node.interactions ?? []) {
    for (const rule of group.rules) {
      collectMetaValueDependencies(rule.trigger, result, boundaryId)
    }
  }
  for (const child of node.children) {
    collectMetaNodeDependencies(child, result, boundaryId)
  }
}

function collectMetaValueDependencies(
  value: RComponentSFC_IR_Value | undefined,
  result: RComponentSFC_RuntimeMetaDependency[],
  boundaryId: string | null,
): void {
  if (!value || value.kind !== 'expression') {
    return
  }
  for (const read of value.dataMetaReads ?? []) {
    const resolvedBoundaryId = read.reference.kind === 'table-row' ? boundaryId : null
    const key = `${resolvedBoundaryId ?? ''}\u0000${JSON.stringify(read.reference)}\u0000${read.namespace ?? ''}`
    if (result.some(item => `${item.boundaryId ?? ''}\u0000${JSON.stringify(item.reference)}\u0000${item.namespace ?? ''}` === key)) {
      continue
    }
    result.push({ ...read, boundaryId: resolvedBoundaryId })
  }
}

function collectRootContextDependencies(
  node: RComponentSFC_IR_Node,
  props: Set<string>,
  result: RComponentSFC_RuntimeContextDependency[],
  seen: Set<string>,
): void {
  if (node.kind === 'expression') {
    collectContextValueDependency(node.value, result, seen)
    return
  }
  if (node.kind !== 'element') {
    return
  }

  if (node.tag === 'Table' && normalizePropBinding(node.props.rows, props)) {
    return
  }

  collectElementContextValues(node, value => collectContextValueDependency(value, result, seen))
  for (const child of node.children) {
    collectRootContextDependencies(child, props, result, seen)
  }
}

function collectContextValueDependency(
  value: RComponentSFC_IR_Value | undefined,
  result: RComponentSFC_RuntimeContextDependency[],
  seen: Set<string>,
): void {
  if (!value || value.kind !== 'expression') {
    return
  }

  for (const read of value.reads) {
    if (read.source !== 'context') {
      continue
    }
    const path = read.path[0] === '$context' ? read.path.slice(1) : [...read.path]
    const key = path.join('.')
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push({ source: 'context', path, raw: read.raw, read })
  }
}

function collectElementContextValues(
  node: RComponentSFC_IR_ElementNode,
  collect: (value: RComponentSFC_IR_Value | undefined) => void,
): void {
  for (const value of Object.values(node.props)) {
    collect(value)
  }
  collect(node.directives.if)
  collect(node.directives.elseIf)
  collect(node.directives.key)
  collect(node.directives.for?.source)
  collect(node.editable?.value)
  collect(node.editable?.triggers)
  for (const group of node.interactions ?? []) {
    for (const rule of group.rules) {
      collect(rule.trigger)
    }
  }
}

function collectNodeDependencies(
  node: RComponentSFC_IR_Node,
  props: Set<string>,
  result: RComponentSFC_RuntimeDependencies,
  seen: Set<string>,
  seenVocabs: Set<string>,
  skipValues?: ReadonlySet<RComponentSFC_IR_Value>,
): void {
  if (node.kind === 'expression') {
    collectValueDependencies(node.value, props, result, seen, seenVocabs)
    return
  }

  if (node.kind !== 'element') {
    return
  }

  for (const value of Object.values(node.props)) {
    if (!skipValues?.has(value)) {
      collectValueDependencies(value, props, result, seen, seenVocabs)
    }
  }

  collectDirectiveDependencies(node.directives, props, result, seen, seenVocabs)
  collectValueDependencies(node.editable?.value, props, result, seen, seenVocabs)
  collectValueDependencies(node.editable?.triggers, props, result, seen, seenVocabs)
  for (const group of node.interactions ?? []) {
    for (const rule of group.rules) {
      collectValueDependencies(rule.trigger, props, result, seen, seenVocabs)
    }
  }

  for (const child of node.children) {
    collectNodeDependencies(child, props, result, seen, seenVocabs, skipValues)
  }
}

function collectDirectiveDependencies(
  directives: RComponentSFC_IR_Directives,
  props: Set<string>,
  result: RComponentSFC_RuntimeDependencies,
  seen: Set<string>,
  seenVocabs: Set<string>,
): void {
  collectValueDependencies(directives.if, props, result, seen, seenVocabs)
  collectValueDependencies(directives.elseIf, props, result, seen, seenVocabs)
  collectValueDependencies(directives.key, props, result, seen, seenVocabs)
  collectValueDependencies(directives.for?.source, props, result, seen, seenVocabs)
}

function collectValueDependencies(
  value: RComponentSFC_IR_Value | undefined,
  props: Set<string>,
  result: RComponentSFC_RuntimeDependencies,
  seen: Set<string>,
  seenVocabs: Set<string>,
): void {
  if (!value || value.kind !== 'expression') {
    return
  }

  for (const read of value.reads) {
    const dependency = normalizePropDependency(read, props)
    if (!dependency) {
      continue
    }

    const key = `${dependency.prop}.${dependency.path.join('.')}`
    if (seen.has(key)) {
      continue
    }

    seen.add(key)
    result.props.push(dependency)
  }

  for (const read of value.vocabReads ?? []) {
    const dependency: RComponentSFC_RuntimeVocabDependency = { ...read }
    const key = `${dependency.alias}\u0000${dependency.valuePath}\u0000${dependency.labelPath}`
    if (seenVocabs.has(key)) {
      continue
    }

    seenVocabs.add(key)
    result.vocabs ??= []
    result.vocabs.push(dependency)
  }
}

function normalizePropDependency(
  read: RComponentSFC_IR_Read,
  props: Set<string>,
): RComponentSFC_RuntimeDependency | null {
  if (read.source !== 'props') {
    return null
  }

  const path = [...read.path]
  if (path[0] === 'props') {
    path.shift()
  }

  const prop = path.shift()
  if (!prop || !props.has(prop)) {
    return null
  }

  return {
    source: 'props',
    prop,
    path,
    raw: read.raw,
    read,
  }
}

function prunePrefixDependencies(
  dependencies: RComponentSFC_RuntimeDependency[],
): RComponentSFC_RuntimeDependency[] {
  return dependencies.filter((candidate) => {
    return !dependencies.some((other) => {
      if (candidate === other || candidate.prop !== other.prop) {
        return false
      }

      return candidate.path.length < other.path.length
        && candidate.path.every((part, index) => part === other.path[index])
    })
  })
}

function pruneContextPrefixDependencies(
  dependencies: RComponentSFC_RuntimeContextDependency[],
): RComponentSFC_RuntimeContextDependency[] {
  return dependencies.filter((candidate) => {
    return !dependencies.some((other) => {
      if (candidate === other) {
        return false
      }
      return candidate.path.length < other.path.length
        && candidate.path.every((part, index) => part === other.path[index])
    })
  })
}

function collectBoundaryDependencies(
  node: RComponentSFC_IR_Node,
  props: Set<string>,
  result: RComponentSFC_RuntimeDependencies,
  timelineData: Map<string, RComponentSFC_IR_Value>,
  columnConditions: RComponentSFC_IR_Read[],
  repeated = false,
): void {
  if (node.kind !== 'element') {
    return
  }

  const insideLoop = repeated || Boolean(node.directives.for)
  if (node.tag === 'Table') {
    for (const child of node.children) {
      if (child.kind === 'element' && child.tag === 'Column' && child.directives.if?.kind === 'expression') {
        columnConditions.push(...child.directives.if.reads)
      }
    }
    const boundary = createTableBoundaryDependency(node, props)
    if (boundary) {
      result.boundaries.push(boundary)
    }
  }
  else if (node.tag === 'TimelineChart') {
    const data = node.props.data
    if (data?.kind === 'expression') {
      timelineData.set(node.id, data)
    }
    const [sourceProp, ...sourcePath] = !insideLoop && data?.kind === 'expression' ? readDirectPropPath(data.expression) ?? [] : []
    if (sourceProp && props.has(sourceProp)) {
      result.boundaries.push({
        id: node.id,
        kind: 'timeline',
        sourceProp,
        sourcePath,
        rowKey: null,
        contextReads: [],
        columns: [],
      })
    }
  }

  for (const child of node.children) {
    collectBoundaryDependencies(child, props, result, timelineData, columnConditions, insideLoop)
  }
}

function readDirectPropPath(expression: ComponentSFCExpressionIR): string[] | null {
  if (expression.kind === 'read') {
    return expression.name === 'props' ? [] : [expression.name]
  }
  if (expression.kind === 'member') {
    const { property } = expression
    const name = !expression.computed && property.kind === 'read'
      ? property.name
      : property.kind === 'literal' && typeof property.value === 'string' ? property.value : null
    if (name && /^[\w$-]+$/.test(name)) {
      const path = readDirectPropPath(expression.object)
      return path && [...path, name]
    }
  }
  return null
}

function createTableBoundaryDependency(
  node: RComponentSFC_IR_ElementNode,
  props: Set<string>,
): RComponentSFC_RuntimeBoundaryDependency | null {
  const rows = normalizePropBinding(node.props.rows, props)
  if (!rows) {
    return null
  }

  return {
    id: node.id,
    kind: 'table',
    sourceProp: rows.prop,
    sourcePath: rows.path,
    rowKey: normalizeLiteralString(node.props['row-key'] ?? node.props.rowKey),
    contextReads: collectBoundaryContextReads(node),
    columns: collectTableColumnDependencies(node),
  }
}

function collectBoundaryContextReads(tableNode: RComponentSFC_IR_ElementNode): string[][] {
  const dependencies: RComponentSFC_RuntimeContextDependency[] = []
  const seen = new Set<string>()
  const visit = (node: RComponentSFC_IR_Node, isRoot = false): void => {
    if (node.kind === 'expression') {
      collectContextValueDependency(node.value, dependencies, seen)
      return
    }
    if (node.kind !== 'element') {
      return
    }
    if (!isRoot && node.tag === 'Table') {
      return
    }
    collectElementContextValues(node, value => collectContextValueDependency(value, dependencies, seen))
    for (const child of node.children) {
      visit(child)
    }
  }
  visit(tableNode, true)
  return pruneContextPrefixDependencies(dependencies).map(dependency => dependency.path)
}

function collectTableColumnDependencies(
  tableNode: RComponentSFC_IR_ElementNode,
): RComponentSFC_RuntimeTableColumnDependency[] {
  let visibleIndex = 0
  const columns: RComponentSFC_RuntimeTableColumnDependency[] = []

  for (const child of tableNode.children) {
    if (child.kind !== 'element' || child.tag !== 'Column') {
      continue
    }

    const key = normalizeLiteralString(child.props.key ?? child.directives.key) ?? `column_${visibleIndex}`
    columns.push({
      id: child.id,
      key,
      index: visibleIndex,
      rowReads: collectRowReads(resolveCellNodes(child), key),
    })
    visibleIndex++
  }

  return columns
}

function resolveCellNodes(columnNode: RComponentSFC_IR_ElementNode): RComponentSFC_IR_Node[] {
  const cell = columnNode.children
    .filter((node): node is RComponentSFC_IR_ElementNode => node.kind === 'element')
    .find(node => node.tag === 'Cell')

  return cell?.children ?? columnNode.children
}

function collectRowReads(nodes: RComponentSFC_IR_Node[], columnKey: string): string[] {
  const result = new Set<string>()

  for (const node of nodes) {
    collectRowReadsFromNode(node, result, columnKey)
  }

  return [...result]
}

function collectRowReadsFromNode(
  node: RComponentSFC_IR_Node,
  result: Set<string>,
  columnKey: string,
): void {
  if (node.kind === 'expression') {
    if (node.value.kind === 'expression') {
      collectRowReadsFromSource(node.value.source, result, columnKey)
    }
    return
  }

  if (node.kind !== 'element') {
    return
  }

  for (const value of Object.values(node.props)) {
    if (value.kind === 'expression') {
      collectRowReadsFromSource(value.source, result, columnKey)
    }
  }

  for (const value of [
    node.directives.if,
    node.directives.elseIf,
    node.directives.key,
    node.directives.for?.source,
  ]) {
    if (value?.kind === 'expression') {
      collectRowReadsFromSource(value.source, result, columnKey)
    }
  }

  for (const child of node.children) {
    collectRowReadsFromNode(child, result, columnKey)
  }
}

function collectRowReadsFromSource(source: string, result: Set<string>, columnKey: string): void {
  const rowFieldPattern = /\brow\.([A-Za-z_$][\w$]*)/g
  for (let match = rowFieldPattern.exec(source); match !== null; match = rowFieldPattern.exec(source)) {
    result.add(match[1])
  }

  if (/\bvalue\b/.test(source)) {
    result.add(columnKey)
  }
}

function normalizePropBinding(
  value: RComponentSFC_IR_Value | undefined,
  props: Set<string>,
): { prop: string, path: string[] } | null {
  if (!value || value.kind !== 'expression') {
    return null
  }

  for (const read of value.reads) {
    const dependency = normalizePropDependency(read, props)
    if (dependency) {
      return {
        prop: dependency.prop,
        path: dependency.path,
      }
    }
  }

  return null
}

function normalizeLiteralString(value: RComponentSFC_IR_Value | undefined): string | null {
  if (!value) {
    return null
  }

  const source = value.kind === 'literal'
    ? String(value.value ?? '').trim()
    : value.reads.length === 0
      ? value.source.trim().replace(/^['"]|['"]$/g, '')
      : ''

  return source || null
}
