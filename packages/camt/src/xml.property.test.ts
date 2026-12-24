import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { parseWithSaxes } from './reference-parser.ts'
import { element, parse, stringify, text, type Element, type Node } from './xml.ts'

// Names from the ranges of `[4] NameStartChar` and `[4a] NameChar`, without colons. Names that
// start with "xml" are reserved.
let name = fc
  .tuple(
    fc.constantFrom('a', 'Z', '_', 'é', 'Ω', '中', '𐀀'),
    fc.array(fc.constantFrom('b', '0', '-', '.', '·', '́', '‿', 'ñ', '𐀀'), { maxLength: 6 })
  )
  .map(([first, rest]) => first + rest.join(''))

// `[2] Char`, with more of the characters that need escaping
let char = fc.oneof(
  fc.constantFrom('<', '>', '&', '"', "'", ']', '\r', '\n', '\r\n', '\t', ' ', '-', '?'),
  fc.constantFrom('a', 'é', '€', '中', '💶', '\u{10FFFF}', '�', '\u{E000}')
)
let value = fc.array(char, { maxLength: 12 }).map((chars) => chars.join(''))

let NAMESPACES = ['urn:a', 'urn:b', 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08']

// Every element may declare the default namespace and the `p` prefix, and uses the prefix when it's
// declared in its scope.
let { tree } = fc.letrec((tie) => ({
  tree: fc.record({
    name,
    attributes: fc.uniqueArray(fc.record({ name, value, prefixed: fc.boolean() }), {
      maxLength: 3,
      selector: (attribute) => attribute.name,
    }),
    defaultNamespace: fc.option(fc.constantFrom('', ...NAMESPACES)),
    prefixNamespace: fc.option(fc.constantFrom(...NAMESPACES)),
    prefixed: fc.boolean(),
    nodes: fc.array(fc.oneof({ depthSize: 'small' }, value, tie('tree')), { maxLength: 4 }),
  }),
}))

type Tree = typeof tree extends fc.Arbitrary<infer T> ? T : never

// Works out the namespaces from the declarations, as 6.1 and 6.2 of the namespaces specification
// describe, and merges adjacent text, which reads as one text node.
function toElement(input: Tree, parent: { default: string; p: string | null }): Element {
  let attributes: Record<string, string> = {}
  if (input.defaultNamespace !== null) attributes.xmlns = input.defaultNamespace
  if (input.prefixNamespace !== null) attributes['xmlns:p'] = input.prefixNamespace
  let scope = {
    default: input.defaultNamespace ?? parent.default,
    p: input.prefixNamespace ?? parent.p,
  }
  for (let attribute of input.attributes) {
    attributes[attribute.prefixed && scope.p ? `p:${attribute.name}` : attribute.name] =
      attribute.value
  }

  let nodes: Node[] = []
  for (let node of input.nodes) {
    if (typeof node !== 'string') {
      nodes.push(toElement(node as Tree, scope))
      continue
    }
    if (node === '') continue
    let last = nodes[nodes.length - 1]
    if (last?.kind === 'text') last.value += node
    else nodes.push(text(node))
  }

  let prefixed = input.prefixed && scope.p !== null
  return element(
    input.name,
    attributes,
    nodes,
    prefixed ? scope.p : scope.default || null,
    prefixed ? 'p' : null
  )
}

let document = tree.map((input) => toElement(input, { default: '', p: null }))

it('reads what it writes', async () => {
  await fc.assert(
    fc.property(document, (tree) => {
      expect(parse(stringify(tree))).toEqual(tree)
    })
  )
})

it('writes what an established XML parser reads the same', async () => {
  await fc.assert(
    fc.property(document, (tree) => {
      expect(parseWithSaxes(stringify(tree))).toEqual(tree)
    })
  )
})

// Writes XML with every syntax the reader has to handle: both quotes, white space in tags,
// references, CDATA sections, comments, processing instructions and line breaks of one or two
// characters.
let space = fc.constantFrom('', ' ', '\n', '\r\n', '\t ')
let reference = fc.constantFrom(
  '&lt;',
  '&gt;',
  '&amp;',
  '&apos;',
  '&quot;',
  '&#38;',
  '&#x1F4B6;',
  '&#xa;',
  '&#13;'
)
let misc = fc.oneof(
  value.map((value) => `<!--${value.replace(/-/g, '')}-->`),
  fc.tuple(name, value).map(([target, data]) => `<?${target} ${data.replace(/\?/g, '')}?>`)
)
let content = fc
  .array(
    fc.oneof(
      fc.constantFrom('a', ' ', '\r\n', '\r', '>', ']', '"', "'", '€', '💶'),
      reference,
      value.map((value) => `<![CDATA[${value.replace(/]]>/g, '')}]]>`),
      misc
    ),
    { maxLength: 8 }
  )
  .map((parts) => parts.join(''))
let attributeValue = fc
  .tuple(
    fc.constantFrom('"', "'"),
    fc.array(fc.oneof(fc.constantFrom('a', ' ', '\t', '\r\n', '>', '€'), reference), {
      maxLength: 6,
    })
  )
  .map(([quote, parts]) => `${quote}${parts.join('')}${quote}`)
let attribute = fc
  .tuple(
    fc.oneof(
      name,
      name.map((name) => `p:${name}`)
    ),
    space,
    space,
    attributeValue
  )
  .map(([name, before, after, value]) => `${name}${before}=${after}${value}`)

let { markup } = fc.letrec((tie) => ({
  markup: fc
    .record({
      name: fc.oneof(
        name,
        name.map((name) => `p:${name}`)
      ),
      // Fixed namespaces, because saxes trims white space around them, which the specification
      // doesn't
      declaration: fc.option(
        fc.constantFrom(' xmlns:p="urn:p"', ' xmlns="urn:a"', " xmlns=''", ' xmlns:q="urn:p"')
      ),
      attributes: fc.array(fc.tuple(fc.constantFrom(' ', '\n', '\r\n '), attribute), {
        maxLength: 3,
      }),
      space,
      nodes: fc.option(
        fc.array(fc.oneof({ depthSize: 'small' }, content, tie('markup')), { maxLength: 4 })
      ),
    })
    .map(({ name, declaration, attributes, space, nodes }) => {
      let tag = `<${name}${declaration ?? ''}${attributes.map(([space, attribute]) => space + attribute).join('')}${space}`
      return nodes === null
        ? `${tag}/>`
        : `${tag}>${(nodes as string[]).join('')}</${name}${space}>`
    }),
}))

let xml = fc
  .tuple(
    fc.constantFrom(
      '',
      '<?xml version="1.0"?>',
      `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\r\n`
    ),
    fc.array(fc.oneof(space, misc), { maxLength: 2 }),
    // Mostly with the `p` prefix declared, such that most documents are well-formed
    fc
      .tuple(
        fc.constantFrom(' xmlns:p="urn:p"', ` xmlns='urn:a' xmlns:p='urn:p'`, ''),
        fc.array(markup, { maxLength: 3 })
      )
      .map(([declarations, nodes]) => `<Document${declarations}>${nodes.join('')}</Document>`),
    fc.array(fc.oneof(space, misc), { maxLength: 2 })
  )
  .map((parts) => parts.flat().join(''))

function read(parser: (input: string) => Element, input: string) {
  try {
    return { tree: parser(input) }
  } catch (error) {
    return { error: error as Error }
  }
}

it('reads XML the same as an established XML parser', async () => {
  await fc.assert(
    fc.property(xml, (input) => {
      let ours = read(parse, input)
      let theirs = read(parseWithSaxes, input)

      expect(ours.error?.message ?? null, theirs.error?.message).toEqual(
        theirs.error ? expect.stringMatching(/ on line \d+, column \d+$/) : null
      )
      expect(ours.tree).toEqual(theirs.tree)
    }),
    { numRuns: 1000 }
  )
})

// saxes trims white space around a namespace, which the specification doesn't
function trimNamespaces(node: Element): Element {
  return element(
    node.name,
    node.attributes,
    node.nodes.map((child) => (child.kind === 'element' ? trimNamespaces(child) : child)),
    node.namespace?.trim() || null,
    node.prefix
  )
}

// Changing a character of a document may still result in a document, but both parsers agree on
// whether it is one
it('refuses broken XML the same as an established XML parser', async () => {
  let edit = fc.record({
    position: fc.nat(),
    remove: fc.nat({ max: 2 }),
    insert: fc.constantFrom(
      '',
      '<',
      '>',
      '&',
      '/',
      '"',
      "'",
      '=',
      ':',
      ']',
      '-',
      '?',
      '!',
      ' ',
      'a',
      '\0',
      '\uD800',
      ';',
      '#'
    ),
  })

  await fc.assert(
    fc.property(xml, edit, (input, { position, remove, insert }) => {
      position %= input.length + 1
      let broken = input.slice(0, position) + insert + input.slice(position + remove)

      let ours = read(parse, broken)
      let theirs = read(parseWithSaxes, broken)
      if (ours.error) expect(ours.error.message).toMatch(/ on line \d+, column \d+$/)

      // saxes allows an unpaired surrogate, which isn't a `[2] Char`
      if (!broken.isWellFormed()) {
        expect(ours.error).toBeDefined()
        return
      }

      // saxes allows a processing instruction target without white space after it, which
      // `[16] PI` requires, and a local name such as `-a` in `p:-a`, which `[4] NCName` doesn't
      if (ours.error && !theirs.error) {
        expect(ours.error.message).toMatch(
          /^Expected "\?>", got "\?|^Expected a local name that starts with a letter or "_"/
        )
        return
      }

      expect(!!ours.error, theirs.error?.message ?? ours.error?.message).toBe(!!theirs.error)
      if (ours.tree) expect(trimNamespaces(ours.tree)).toEqual(theirs.tree)
    }),
    { numRuns: 2000 }
  )
})

it('throws its own error on anything else', async () => {
  await fc.assert(
    fc.property(fc.string({ unit: 'binary', maxLength: 100 }), (input) => {
      let { error } = read(parse, input)
      if (error) expect(error.message).toMatch(/ on line \d+, column \d+$/)
    })
  )
})

// Code that walks the result recursively runs out of stack on a deep enough file, so the reader
// stops at 256 levels. Declarations on the way down don't change that.
it('reads elements nested up to 256 deep, and refuses deeper ones', async () => {
  let declaration = fc.constantFrom('', ' xmlns="urn:a"', ' xmlns:p="urn:b"', ' xmlns:q="urn:c"')

  await fc.assert(
    fc.property(
      fc
        .integer({ min: 1, max: 600 })
        .chain((depth) => fc.array(declaration, { minLength: depth, maxLength: depth })),
      (declarations) => {
        let xml =
          declarations.map((declaration) => `<a${declaration}>`).join('') +
          '</a>'.repeat(declarations.length)

        if (declarations.length <= 256) {
          let root = parse(xml)
          expect(() => JSON.stringify(root)).not.toThrow()
          expect(parse(stringify(root))).toEqual(root)
        } else {
          // The 257th start tag, after 256 of `<a` and `>` with their declaration
          let column =
            declarations.slice(0, 256).reduce((total, it) => total + it.length + 3, 0) + 1
          expect(() => parse(xml)).toThrowError(
            new Error(
              `Expected at most 256 nested elements, got another on line 1, column ${column}`
            )
          )
        }
      }
    ),
    { numRuns: 200 }
  )
})

// Namespaces in XML reads the local part of a prefixed name as an `[4] NCName`, which starts with a
// `[4] NameStartChar`. `0`, `-`, `.`, `·` and U+0301 are only `[4a] NameChar`s.
it('reads a prefixed name only when its local part starts like a name', async () => {
  let first = fc.constantFrom('a', 'Z', '_', 'é', '中', '𐀀', '0', '-', '.', '·', '́')
  let isNameStart = (char: string) => !['0', '-', '.', '·', '́'].includes(char)

  await fc.assert(
    fc.property(first, name, fc.boolean(), (start, rest, onAttribute) => {
      let local = start + rest
      let xml = onAttribute
        ? `<a xmlns:p="urn:p" p:${local}="1"/>`
        : `<p:${local} xmlns:p="urn:p"/>`

      if (isNameStart(start)) {
        expect(() => parse(xml)).not.toThrow()
      } else {
        expect(() => parse(xml)).toThrowError(
          `Expected a local name that starts with a letter or "_", got ${JSON.stringify(`p:${local}`)}`
        )
      }
    })
  )
})
