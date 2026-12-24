// Picks the cases of the W3C XML Conformance Test Suite that apply to the XML reader, and writes them
// to `src/samples/w3c.json`. Cases with a document type declaration are left out, because the reader
// throws on every one of them.
//
// Usage:
//
// ```sh
// curl -O https://www.w3.org/XML/Test/xmlts20130923.tar.gz
// tar xzf xmlts20130923.tar.gz
// node scripts/w3c.ts path/to/xmlconf
// ```

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse, type Node } from '../src/xml.ts'

let root = process.argv[2]
if (!root) throw new Error('Expected the path to the xmlconf folder of the test suite')

// The catalogs of the XML 1.0 test cases, the others are XML 1.1
let catalogs = [
  'xmltest/xmltest.xml',
  'sun/sun-valid.xml',
  'sun/sun-invalid.xml',
  'sun/sun-not-wf.xml',
  'sun/sun-error.xml',
  'oasis/oasis.xml',
  'ibm/ibm_oasis_valid.xml',
  'ibm/ibm_oasis_invalid.xml',
  'ibm/ibm_oasis_not-wf.xml',
  'japanese/japanese.xml',
  'eduni/errata-2e/errata2e.xml',
  'eduni/errata-3e/errata3e.xml',
  'eduni/errata-4e/errata4e.xml',
  'eduni/namespaces/1.0/rmt-ns10.xml',
  'eduni/misc/ht-bh.xml',
]

type Case = {
  id: string
  // Whether the case is well-formed. Valid and invalid cases are both well-formed, invalid only
  // means that they don't follow their document type declaration.
  wellFormed: boolean
  sections: string
  description: string
  input: string
}

let cases: Case[] = []
let skipped: Record<string, number> = {}
function skip(reason: string) {
  skipped[reason] = (skipped[reason] ?? 0) + 1
}

for (let catalog of catalogs) {
  // The catalogs have a document type declaration, which the reader doesn't read, so this reads each
  // test case on its own
  let catalogText = readFileSync(join(root, catalog), 'utf8')
  let tests: { attributes: Record<string, string>; description: string }[] = []
  let start = catalogText.indexOf('<TEST')
  while (start !== -1) {
    // Not <TESTCASES>
    let next = catalogText.charCodeAt(start + 5)
    if (next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d) {
      let end = catalogText.indexOf('</TEST>', start) + '</TEST>'.length
      let test = parse(catalogText.slice(start, end))
      tests.push({ attributes: test.attributes, description: textOf(test) })
    }
    start = catalogText.indexOf('<TEST', start + 1)
  }

  for (let { attributes, description } of tests) {
    let { ID, TYPE, URI, SECTIONS, EDITION, VERSION, NAMESPACE } = attributes
    if (TYPE === 'error') {
      skip('an optional error, which a parser may or may not report')
      continue
    }
    if (VERSION && !VERSION.split(' ').includes('1.0')) {
      skip('only XML 1.1')
      continue
    }
    if (EDITION && !EDITION.split(' ').includes('5')) {
      skip('only before the fifth edition')
      continue
    }
    // The reader receives decoded text, so it can't see the byte order mark
    if (ID === 'hst-lhs-007' || ID === 'hst-lhs-008') {
      skip('a byte order mark that contradicts the encoding declaration')
      continue
    }
    if (NAMESPACE === 'no') {
      skip("doesn't follow namespaces")
      continue
    }

    let path = join(root, dirname(catalog), URI)
    let bytes = readFileSync(path)
    let input: string
    try {
      input = decode(bytes)
    } catch {
      skip('not text in a known encoding, the reader reads text')
      continue
    }
    if (input.includes('<!DOCTYPE')) {
      skip('a document type declaration')
      continue
    }

    cases.push({
      id: ID,
      wellFormed: TYPE !== 'not-wf',
      sections: SECTIONS,
      description: collapseWhitespace(description),
      input,
    })
  }
}

function collapseWhitespace(value: string) {
  let result = ''
  for (let part of value.split(' ').flatMap((part) => part.split('\n'))) {
    let word = part.trim()
    if (word !== '') result += (result === '' ? '' : ' ') + word
  }
  return result
}

function textOf(node: Node): string {
  return node.kind === 'text' ? node.value : node.nodes.map(textOf).join('')
}

// Follows the byte order mark or the encoding declaration, as 4.3.3 describes, because the reader
// receives decoded text.
function decode(bytes: Uint8Array) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder('utf-16be', { fatal: true }).decode(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)

  // The declaration has the same syntax as the attributes of a tag, so the reader reads it as one.
  // A broken declaration, or an encoding without a decoder, is what some cases test, so those are
  // read as UTF-8 and the reader refuses them.
  let head = new TextDecoder('latin1').decode(bytes.slice(0, 200))
  let encoding = 'utf-8'
  if (head.startsWith('<?xml')) {
    try {
      let declared = parse(`<xml${head.slice(5, head.indexOf('?>'))}/>`).attributes.encoding
      if (declared !== undefined) new TextDecoder(declared)
      encoding = declared ?? encoding
    } catch {}
  }
  return new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes)
}

writeFileSync(
  new URL('../src/samples/w3c.json', import.meta.url),
  JSON.stringify(cases, null, 2) + '\n'
)
console.log(`Wrote ${cases.length} cases, skipped:`, skipped)
