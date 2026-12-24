// Reads XML with saxes, an established parser that follows the XML and namespace specifications,
// into the same tree as our reader. Only the tests use it.

import { SaxesParser, type SaxesAttributeNS } from 'saxes'
import { element, text, type Element } from './xml.ts'

export function parseWithSaxes(input: string): Element {
  let parser = new SaxesParser({ xmlns: true, position: false })
  let root: Element | null = null
  let stack: Element[] = []

  function append(value: string) {
    let parent = stack[stack.length - 1]
    if (!parent || value === '') return
    let last = parent.nodes[parent.nodes.length - 1]
    if (last?.kind === 'text') last.value += value
    else parent.nodes.push(text(value))
  }

  parser.on('doctype', () => {
    throw new Error('Unexpected <!DOCTYPE>')
  })
  parser.on('opentag', (tag) => {
    let attributes: Record<string, string> = {}
    for (let attribute of Object.values(tag.attributes as Record<string, SaxesAttributeNS>)) {
      attributes[attribute.name] = attribute.value
    }
    let node = element(tag.local!, attributes, [], tag.uri || null, tag.prefix || null)
    if (stack.length > 0) stack[stack.length - 1].nodes.push(node)
    else root = node
    stack.push(node)
  })
  parser.on('closetag', () => stack.pop())
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('error', (error) => {
    throw error
  })

  parser.write(input).close()
  return root!
}
