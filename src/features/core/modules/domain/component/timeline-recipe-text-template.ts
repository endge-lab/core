import { parseExpression } from '@babel/parser'

const reference = /\$[a-z_][\w$]*(?:\.[a-z_$][\w$]*)*/i
const templateOpening = /\\\$|\$\{/
const templateToken = new RegExp(`${templateOpening.source}|${reference.source}`, 'gi')
const standaloneReference = new RegExp(`^${reference.source}$`, 'i')

interface TextSource { kind: 'literal' | 'expression' | 'invalid', value: string }
const sources = new Map<string, TextSource>()

function expressionEnd(value: string, start: number): number {
  for (let end = value.indexOf('}', start); end >= 0; end = value.indexOf('}', end + 1)) {
    try {
      parseExpression(`\`\${${value.slice(start, end + 1)}\``, { plugins: ['typescript'] })
      return end
    }
    catch {
      // A brace inside a string, object or nested template cannot end this expression.
    }
  }
  return -1
}

function escapeTemplateLiteral(value: string): string {
  return JSON.stringify(value).slice(1, -1).replace(/`|\$\{/g, '\\$&')
}

function parseTextTemplate(value: string): TextSource {
  const tokens = new RegExp(templateToken)
  let literal = ''
  let expression = ''
  let offset = 0
  for (let match = tokens.exec(value); match; match = tokens.exec(value)) {
    literal += value.slice(offset, match.index)
    offset = tokens.lastIndex
    const token = match[0]
    if (token === '\\$') {
      literal += '$'
      continue
    }

    expression += escapeTemplateLiteral(literal)
    literal = ''
    if (token === '${') {
      const end = expressionEnd(value, offset)
      if (end === -1) {
        return { kind: 'invalid', value }
      }
      expression += `\${${value.slice(offset, end + 1)}`
      offset = tokens.lastIndex = end + 1
    }
    else {
      expression += `\${${token}}`
    }
  }

  literal += value.slice(offset)
  return expression
    ? { kind: 'expression', value: `\`${expression}${escapeTemplateLiteral(literal)}\`` }
    : { kind: 'literal', value: literal }
}

/** Resolve the authored text once per source, before SFC expression compilation. */
export function timelineRecipeTextSource(value: string): TextSource {
  let source = sources.get(value)
  if (source === undefined) {
    source = parseTextTemplate(value)
    if (sources.size >= 256) {
      sources.delete(sources.keys().next().value!)
    }
    sources.set(value, source)
  }
  return source
}

/** Project saved literal text to the editor without activating its dollar signs. */
export function escapeTimelineRecipeText(value: string): string {
  return value.replace(/(?<=\\)\$|\$(?=[a-z_{])/gi, () => '\\$')
}

export function formatTimelineRecipeTextExpression(source: string, fallback: string): string {
  if (!fallback && standaloneReference.test(source)) {
    return source
  }
  return `\${${fallback ? `(${source}) ?? ${JSON.stringify(fallback)}` : source}}`
}
