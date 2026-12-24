import { describe, expect, it } from 'vitest'
import { parseWithSaxes } from './reference-parser.ts'
import w3c from './samples/w3c.json' with { type: 'json' }
import { element, parse, stringify, text } from './xml.ts'

const CAMT_053_001_02 = 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.02'

it('reads elements, attributes and text', () => {
  expect(
    parse(
      `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="${CAMT_053_001_02}"><Amt Ccy="EUR">8.85</Amt><RvslInd/></Document>`
    )
  ).toEqual(
    element(
      'Document',
      { xmlns: CAMT_053_001_02 },
      [
        element('Amt', { Ccy: 'EUR' }, [text('8.85')], CAMT_053_001_02),
        element('RvslInd', {}, [], CAMT_053_001_02),
      ],
      CAMT_053_001_02
    )
  )
})

it('resolves the same namespace with and without a prefix', () => {
  let prefixed = parse(
    `<camt:Document xmlns:camt="${CAMT_053_001_02}"><camt:Ntry/></camt:Document>`
  )
  let unprefixed = parse(`<Document xmlns="${CAMT_053_001_02}"><Ntry/></Document>`)

  expect(prefixed.namespace).toBe(CAMT_053_001_02)
  expect(prefixed.nodes[0]).toMatchObject({
    name: 'Ntry',
    prefix: 'camt',
    namespace: CAMT_053_001_02,
  })
  expect(unprefixed.nodes[0]).toMatchObject({
    name: 'Ntry',
    prefix: null,
    namespace: CAMT_053_001_02,
  })
})

it('scopes namespace declarations to their element', () => {
  let document = parse(`<a xmlns="urn:a"><b xmlns="urn:b"><c/></b><d xmlns=""/><e/></a>`)

  expect(
    document.nodes.map((node) => node.kind === 'element' && [node.name, node.namespace])
  ).toEqual([
    ['b', 'urn:b'],
    ['d', null],
    ['e', 'urn:a'],
  ])
  expect((document.nodes[0] as any).nodes[0].namespace).toBe('urn:b')

  // An empty element's declarations end with it too
  let empty = parse(`<a xmlns:p="urn:1"><p:b xmlns:p="urn:2" xmlns:q="urn:3"/><p:c/></a>`)
  expect(empty.nodes.map((node) => node.kind === 'element' && node.namespace)).toEqual([
    'urn:2',
    'urn:1',
  ])
  expect(() => parse(`<a><b xmlns:q="urn:3"/><q:c/></a>`)).toThrowError(
    'Expected a declaration of the q prefix'
  )
})

// Code that walks the result recursively, such as `JSON.stringify`, runs out of stack on a deep
// enough file
it('refuses elements nested more than 256 deep', () => {
  let nested = (depth: number) => '<a>'.repeat(depth - 1) + '<a/>' + '</a>'.repeat(depth - 1)

  expect(() => JSON.stringify(parse(nested(256)))).not.toThrow()
  expect(() => parse(nested(257))).toThrowError(
    'Expected at most 256 nested elements, got another on line 1, column 769'
  )
})

// Each nested declaration made looking up a prefix walk all the elements above it: 20,000 of them
// took 10 seconds
it('refuses 20,000 nested namespace declarations at once', () => {
  let xml =
    Array.from({ length: 20_000 }, (_, i) => `<a xmlns:p${i}="urn:p">`).join('') +
    '</a>'.repeat(20_000)

  let start = performance.now()
  expect(() => parse(xml)).toThrowError('Expected at most 256 nested elements')
  expect(performance.now() - start).toBeLessThan(100)
})

it('reads references, CDATA sections and line breaks', () => {
  expect(
    parse(`<a b="1\r\n2&#9;3 &amp; 4">x &lt; y &#x1F4B6; &apos;&quot;<![CDATA[ <&> ]]>\r\nz\r</a>`)
  ).toEqual(element('a', { b: '1 2\t3 & 4' }, [text(`x < y 💶 '" <&> \nz\n`)]))
})

it('skips comments and processing instructions', () => {
  expect(
    parse(
      `<?xml version='1.0'?><!-- before --><?app data?><a>1<!-- inside -->2<?app?></a><!-- after -->`
    )
  ).toEqual(element('a', {}, [text('12')]))
})

it('skips a byte order mark', () => {
  expect(parse('﻿<a/>')).toEqual(element('a'))
})

describe('throws with the line and the column', () => {
  it.each([
    ['<Stmt>\n  <Ntry>\n  </Stmt>', 'Expected </Ntry>, got </Stmt> on line 3, column 3'],
    ['<a>\r\n<b>', 'Expected </b>, got the end of the file on line 2, column 4'],
    ['<a b="1" b="2"/>', 'Expected one attribute b, got another on line 1, column 10'],
    [
      '<a>&nbsp;</a>',
      'Expected one of &lt; &gt; &amp; &apos; &quot;, got "&nbsp;" on line 1, column 4',
    ],
    ['<a>&#0;</a>', 'Expected a reference to a character, got "&#0;" on line 1, column 4'],
    ['<a>\u0001</a>', 'Expected a character, got U+0001 on line 1, column 4'],
    [
      '<a>]]></a>',
      'Expected "]]>" only at the end of a CDATA section, got "]]>" on line 1, column 4',
    ],
    ['<a/><b/>', 'Expected one root element, got another on line 1, column 5'],
    ['<a/>b', 'Expected nothing after the root element, got "b" on line 1, column 5'],
    ['', 'Expected an element, got the end of the file on line 1, column 1'],
    ['<camt:Document/>', 'Expected a declaration of the camt prefix on line 1, column 2'],
    [
      '<a xmlns:p="urn:p" xmlns:q="urn:p" p:b="1" q:b="2"/>',
      'Expected one attribute b in "urn:p" on line 1, column 44',
    ],
    ['<a xmlns:p=""/>', 'Expected a namespace for the p prefix, got "" on line 1, column 4'],

    [
      '<p:1 xmlns:p="urn:p"/>',
      'Expected a local name that starts with a letter or "_", got "p:1" on line 1, column 2',
    ],
    [
      '<a xmlns:p="urn:p" p:-b="1"/>',
      'Expected a local name that starts with a letter or "_", got "p:-b" on line 1, column 20',
    ],
    [
      '<a><?xml version="1.0"?></a>',
      'Expected the XML declaration at the start of the file, got "<?xml version=\\"1.0\\"?" on line 1, column 4',
    ],
  ])('%j', (input, message) => {
    expect(() => parse(input)).toThrowError(new Error(message))
  })
})

it('throws with the start of a long value', () => {
  expect(() => parse(`<?xml version="${'1'.repeat(1000)}"?><a/>`)).toThrowError(
    'Expected a version such as "1.0", got "1111111111111111111111111111111111111111…" on line 1, column 15'
  )
})

// A document type declaration can declare entities that read other files, or expand to gigabytes
// as in the "billion laughs" attack
it('refuses a document type declaration', () => {
  let laughs = `<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
]>
<lolz>&lol2;</lolz>`
  let external = `<!DOCTYPE a [<!ENTITY file SYSTEM "file:///etc/passwd">]><a>&file;</a>`

  expect(() => parse(laughs)).toThrowError(
    'Expected no <!DOCTYPE>, got "<!DOCTYPE lolz [" on line 2, column 1'
  )
  expect(() => parse(external)).toThrowError(/^Expected no <!DOCTYPE>/)
})

it('writes what it reads', () => {
  let input = `<camt:Document xmlns:camt="${CAMT_053_001_02}"><camt:Amt Ccy="EUR">1 &lt; 2 &amp;&gt; 3</camt:Amt><camt:Empty/></camt:Document>`

  expect(stringify(parse(input))).toBe(input)
})

// https://www.w3.org/XML/Test/, the cases without a document type declaration. `scripts/w3c.ts`
// picks them from the test suite.
describe('W3C XML Conformance Test Suite', () => {
  it.each(w3c.filter((test) => test.wellFormed).map((test) => [test.id, test] as const))(
    'reads %s',
    (_, test) => {
      expect(parse(test.input)).toEqual(parseWithSaxes(test.input))
    }
  )

  it.each(w3c.filter((test) => !test.wellFormed).map((test) => [test.id, test] as const))(
    'refuses %s',
    (_, test) => {
      expect(() => parse(test.input)).toThrowError(/ on line \d+, column \d+$/)
    }
  )
})
