import type { TimelineRecipeElement, TimelineRecipeFlow, TimelineRecipeLayout } from '@/features/core/modules/domain/component/timeline-task-recipe'
import { describe, expect, it } from 'vitest'
import { measureTimelineRecipe, timelineRecipeExpressions, timelineRecipeWithFlowContent, validateTimelineRecipeLayout } from '@/features/core/modules/domain/component/timeline-task-recipe'

const center = { mode: 'ratio', offset: 0.5 } as const
const dot: TimelineRecipeElement = {
  id: 'dot',
  type: 'rect',
  shape: 'circle',
  fill: '#facc15',
  position: { blockId: 'backdrop', mode: 'flow', x: center, y: center, width: 14, height: 14 },
}

function layout(flow: TimelineRecipeFlow = { direction: 'row', alignY: 'center', gap: 3, padding: 3 }): TimelineRecipeLayout {
  return {
    backdrop: { id: 'backdrop', type: 'rect', fill: 'transparent', flow },
    layout: { id: 'body', type: 'rect', fill: 'transparent', content: { type: 'text', align: 'left', value: '$group.displayName', template: true } },
    elements: [dot],
  }
}

function measure(recipe: TimelineRecipeLayout, width: number, height = 36, input?: Partial<Parameters<typeof measureTimelineRecipe>[1]>) {
  return measureTimelineRecipe(recipe, {
    bounds: { x: 0, y: 0, width, height },
    task: {},
    timeToPx: time => time,
    ...input,
  })
}

describe('timeline recipe flow', () => {
  it.each([90, 155, 240])('places the saved label after the circle with a 3 px gap at width %i', (width) => {
    const source = layout()
    const prepared = timelineRecipeWithFlowContent(source)
    const { rectangles, elementClips } = measure(prepared, width)
    expect(timelineRecipeWithFlowContent(prepared)).toBe(prepared)
    expect(timelineRecipeExpressions(prepared)).toEqual(timelineRecipeExpressions(source))
    expect(source.layout.id).toBe('body')
    expect(source.elements).toEqual([dot])
    expect(prepared.elements?.map(item => item.id)).toEqual(['dot', 'body'])
    expect(() => validateTimelineRecipeLayout(prepared, { cell: true })).not.toThrow()
    expect(rectangles.dot).toEqual({ x: 3, y: 11, width: 14, height: 14 })
    expect(rectangles.body).toEqual({ x: 20, y: 11, width: width - 23, height: 14 })
    expect(elementClips?.body).toEqual(rectangles.body)
  })

  it('fits the label to the width of a column while keeping its flow height', () => {
    const recipe = timelineRecipeWithFlowContent(layout({ direction: 'column', padding: 3, gap: 3 }))
    expect(measure(recipe, 155, 50).rectangles).toMatchObject({
      dot: { x: 3, y: 3, width: 14, height: 14 },
      body: { x: 3, y: 20, width: 149, height: 14 },
    })
  })

  it('releases space of hidden blocks and respects authored widths from conditions', () => {
    const recipe = timelineRecipeWithFlowContent(layout())
    const hidden = measure(recipe, 155, 36, { styles: { dot: { visible: false } } })
    expect(hidden.rectangles.dot).toBeUndefined()
    expect(hidden.rectangles.body).toMatchObject({ x: 3, width: 149 })
    const fixed = measure(recipe, 155, 36, { styles: { body: { layerWidth: 36 } } })
    expect(fixed.rectangles.body).toMatchObject({ x: 20, width: 36 })
  })

  it('keeps the padding at a narrow width and skips an automatic label with no available space', () => {
    const recipe = timelineRecipeWithFlowContent(layout())
    const { rectangles, elementClips } = measure(recipe, 18)
    expect(rectangles.body).toBeUndefined()
    expect(elementClips?.dot).toEqual({ x: 3, y: 11, width: 12, height: 14 })
  })

  it('shares the remainder across flexible siblings and measures the baseline after sizing', () => {
    const recipe = timelineRecipeWithFlowContent(layout({ direction: 'row', padding: 3, gap: 3, crossAlignment: 'baseline' }))
    const body = recipe.elements!.find(item => item.id === 'body')!
    recipe.elements = [...recipe.elements!, { ...body, id: 'extra' }]
    const measureBaseline = (item: TimelineRecipeElement, width: number) => item.id === 'dot' ? 14 : width / 10
    const rects = measure(recipe, 160, 36, { measureBaseline }).rectangles
    expect(rects.body).toMatchObject({ x: 20, width: 67 })
    expect(rects.extra).toMatchObject({ x: 90, width: 67 })
    expect(rects.body.y + 6.7).toBeCloseTo(rects.dot.y + 14)
  })

  it('keeps structural, framed and already parented labels in the layout tree', () => {
    const source = layout()
    const root = source.layout
    if (root.type !== 'rect') {
      throw new TypeError('Expected a recipe rectangle')
    }
    const painted = { ...source, layout: { ...root, fill: '#ffffff' } }
    const namedContainer = { ...source, layout: { ...root, flow: { direction: 'row' as const } } }
    const withChild = { ...namedContainer, elements: [{ ...dot, position: { ...dot.position, blockId: 'body' } }] }
    const withoutFlow = { ...source, backdrop: undefined }
    expect(timelineRecipeWithFlowContent(painted)).toBe(painted)
    expect(timelineRecipeWithFlowContent(withChild)).toBe(withChild)
    expect(timelineRecipeWithFlowContent(withoutFlow)).toBe(withoutFlow)
    expect(timelineRecipeWithFlowContent(source, { body: { padding: 4 } })).toBe(source)
  })

  it('discards an empty flow previously assigned to the label itself', () => {
    const source = layout()
    if (source.layout.type !== 'rect') {
      throw new TypeError('Expected a recipe rectangle')
    }
    source.layout.flow = { direction: 'column', alignX: 'center', alignY: 'center' }
    const prepared = timelineRecipeWithFlowContent(source)
    expect(prepared.elements?.find(item => item.id === 'body')?.flow).toBeUndefined()
    expect(measure(prepared, 155).rectangles.body.x).toBe(20)
    expect(source.layout.flow.direction).toBe('column')
  })

  it.each(['row', 'column'] as const)('lays out nested %s children without counting freely positioned blocks', (direction) => {
    const recipe = layout()
    const container: TimelineRecipeElement = {
      ...dot,
      id: 'container',
      shape: 'rect',
      flow: { direction, gap: 3, padding: 3 },
      position: { ...dot.position, width: 56, height: 56 },
    }
    const child = { ...dot, id: 'first', position: { ...dot.position, blockId: container.id } }
    const free = { ...child, id: 'free', position: { ...child.position, mode: 'free' as const } }
    recipe.elements = [container, child, free, { ...child, id: 'second' }]
    const { rectangles } = measure(timelineRecipeWithFlowContent(recipe), 140, 65)
    const axis = direction === 'row' ? 'x' : 'y'
    expect(rectangles.first[axis]).toBe(rectangles.container[axis] + 3)
    expect(rectangles.second[axis] - rectangles.first[axis]).toBe(17)
    expect(rectangles.free.x).toBe(rectangles.container.x + 21)
    expect(rectangles.free.y).toBe(rectangles.container.y + 21)
  })

  const flowCases = (['row', 'column'] as const).flatMap(direction =>
    ([undefined, 'space-between', 'space-around', 'space-evenly'] as const).flatMap(distribution =>
      (['start', 'center', 'end'] as const).map(alignment => ({ direction, distribution, alignment }))))

  it.each(flowCases)('maintains padding and order with $direction, $alignment and $distribution', ({ direction, distribution, alignment }) => {
    const recipe = layout({ direction, distribution, alignX: alignment, alignY: alignment, gap: 3, padding: 3 })
    recipe.elements = [dot, { ...dot, id: 'second' }, { ...dot, id: 'third' }]
    const { rectangles } = measure(timelineRecipeWithFlowContent(recipe), 156, 156)
    const axis = direction === 'row' ? 'x' : 'y'
    const extent = direction === 'row' ? 'width' : 'height'
    const sequence = ['dot', 'second', 'third', 'body'].map(id => rectangles[id])
    for (const [index, rect] of sequence.entries()) {
      expect(rect[axis]).toBeGreaterThanOrEqual(3)
      expect(rect[axis] + rect[extent]).toBeLessThanOrEqual(153)
      if (index) {
        const previous = sequence[index - 1]
        expect(rect[axis] - (previous[axis] + previous[extent])).toBeGreaterThanOrEqual(3)
      }
    }
  })
})
