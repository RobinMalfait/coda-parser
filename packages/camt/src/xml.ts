// A reader for the XML that bank statements use: elements, attributes, text, CDATA, the predefined
// entities, character references and namespaces. Anything with a document type declaration throws,
// which also keeps external entities and entity expansion attacks out.
//
// Specifications:
// - Extensible Markup Language (XML) 1.0 (Fifth Edition): https://www.w3.org/TR/xml/
// - Namespaces in XML 1.0 (Third Edition): https://www.w3.org/TR/xml-names/
//
// Production numbers, such as `[40] STag`, refer to the XML specification, and `[NSC: …]` to the
// namespace constraints.

import { quote } from '@robinmalfait/bank-statement-core'

const TAB = 0x09
const LINE_BREAK = 0x0a
const CARRIAGE_RETURN = 0x0d
const SPACE = 0x20
const EXCLAMATION_MARK = 0x21
const DOUBLE_QUOTE = 0x22
const HASH = 0x23
const AMPERSAND = 0x26
const SINGLE_QUOTE = 0x27
const DASH = 0x2d
const DOT = 0x2e
const SLASH = 0x2f
const ZERO = 0x30
const NINE = 0x39
const COLON = 0x3a
const SEMICOLON = 0x3b
const LESS_THAN = 0x3c
const EQUALS = 0x3d
const GREATER_THAN = 0x3e
const QUESTION_MARK = 0x3f
const UPPER_A = 0x41
const UPPER_F = 0x46
const UPPER_Z = 0x5a
const CLOSE_BRACKET = 0x5d
const UNDERSCORE = 0x5f
const LOWER_A = 0x61
const LOWER_F = 0x66
const LOWER_X = 0x78
const LOWER_Z = 0x7a
const MIDDLE_DOT = 0xb7
const BYTE_ORDER_MARK = 0xfeff

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace'
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/'

export type Node = Element | Text

export type Element = {
  kind: 'element'
  /** The local name, without its prefix */
  name: string
  prefix: string | null
  namespace: string | null
  /** By their name as written, such as `Ccy` or `xmlns:xsi` */
  attributes: Record<string, string>
  nodes: Node[]
}

export type Text = {
  kind: 'text'
  value: string
}

export function element(
  name: string,
  attributes: Record<string, string> = {},
  nodes: Node[] = [],
  namespace: string | null = null,
  prefix: string | null = null
): Element {
  // Without a prototype, because `__proto__` is a valid attribute name
  return {
    kind: 'element',
    name,
    prefix,
    namespace,
    attributes: Object.assign(Object.create(null), attributes),
    nodes,
  }
}

export function text(value: string): Text {
  return { kind: 'text', value }
}

type Open = {
  element: Element
  // As written in the start tag, the end tag has to match it
  name: string
  // The namespaces its declarations replaced, to put back at its end tag
  replaced: Replaced
}

// A prefix and the namespace it had before an element declared it, `undefined` when it had none
type Replaced = [prefix: string, namespace: string | undefined][]

// Statements nest about 15 elements deep. A limit keeps code that walks the result recursively,
// such as `JSON.stringify` or `stringify` below, from running out of stack on a hostile file.
const MAX_DEPTH = 256

const PREDEFINED_ENTITIES: Record<string, string> = Object.assign(Object.create(null), {
  lt: '<',
  gt: '>',
  amp: '&',
  apos: "'",
  quot: '"',
})

// [1] document ::= prolog element Misc*
export function parse(input: string): Element {
  let i = input.charCodeAt(0) === BYTE_ORDER_MARK ? 1 : 0
  let root = null as Element | null
  let stack: Open[] = []
  let parent = null as Open | null

  // The namespace of each prefix in scope, `''` is the default namespace. One map for the whole
  // document, so looking up a prefix doesn't depend on how many elements declare namespaces.
  let namespaces = new Map([
    ['', ''],
    ['xml', XML_NAMESPACE],
  ])

  // Text and CDATA sections are one text node, until the next tag
  let buffer = ''

  // Positions stay offsets, only an error turns them into a line and a column
  function fail(message: string, offset = i): never {
    let line = 1
    let lineStart = 0
    for (let j = 0; j < offset; j++) {
      let char = input.charCodeAt(j)
      if (
        char === LINE_BREAK ||
        (char === CARRIAGE_RETURN && input.charCodeAt(j + 1) !== LINE_BREAK)
      ) {
        line += 1
        lineStart = j + 1
      }
    }
    throw new Error(`${message} on line ${line}, column ${offset - lineStart + 1}`)
  }

  function got(offset = i) {
    if (offset >= input.length) return 'the end of the file'
    let end = offset
    while (end < input.length && end - offset < 20) {
      let char = input.charCodeAt(end)
      if (char === LINE_BREAK || char === CARRIAGE_RETURN) break
      end += 1
    }
    return JSON.stringify(input.slice(offset, end))
  }

  // [2] Char ::= #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
  //
  // Returns the number of code units of the character at `offset`, a character above #xFFFF is a
  // surrogate pair in JavaScript.
  function char(offset: number) {
    let code = input.charCodeAt(offset)
    if (code >= SPACE) {
      if (code < 0xd800) return 1
      if (code < 0xdc00) {
        let low = input.charCodeAt(offset + 1)
        if (low >= 0xdc00 && low <= 0xdfff) return 2
      } else if (code >= 0xe000 && code <= 0xfffd) {
        return 1
      }
    } else if (code === TAB || code === LINE_BREAK || code === CARRIAGE_RETURN) {
      return 1
    }

    if (offset >= input.length) fail(`Expected a character, got the end of the file`, offset)
    fail(`Expected a character, got U+${code.toString(16).toUpperCase().padStart(4, '0')}`, offset)
  }

  // [3] S ::= (#x20 | #x9 | #xD | #xA)+
  function whitespace() {
    let start = i
    while (isWhitespace(input.charCodeAt(i))) i += 1
    return i > start
  }

  function expect(value: string) {
    if (!input.startsWith(value, i)) fail(`Expected "${value}", got ${got()}`)
    i += value.length
  }

  // [5] Name ::= NameStartChar (NameChar)*
  function name() {
    let start = i
    while (i < input.length) {
      let code = input.codePointAt(i)!
      if (i === start ? !isNameStartChar(code) : !isNameChar(code)) break
      i += code > 0xffff ? 2 : 1
    }
    if (i === start) fail(`Expected a name, got ${got()}`)
    return input.slice(start, i)
  }

  // [7] QName ::= PrefixedName | UnprefixedName
  // [8] PrefixedName ::= Prefix ':' LocalPart
  // [4] NCName ::= Name - (Char* ':' Char*)
  //
  // Returns the prefix and the local name. Namespaces don't allow a name with more than one colon,
  // or one that starts or ends with a colon. The local name is a name of its own, so it starts with
  // a name start character too, which `1` in `p:1` isn't.
  function qualifiedName(name: string, offset: number): [prefix: string | null, local: string] {
    let colon = name.indexOf(':')
    if (colon === -1) return [null, name]
    if (colon === 0 || colon === name.length - 1 || name.indexOf(':', colon + 1) !== -1) {
      fail(
        `Expected a name with at most one colon between its prefix and its local name, got ${quote(name)}`,
        offset
      )
    }
    let local = name.slice(colon + 1)
    if (!isNameStartChar(local.codePointAt(0)!)) {
      fail(`Expected a local name that starts with a letter or "_", got ${quote(name)}`, offset)
    }
    return [name.slice(0, colon), local]
  }

  // [67] Reference ::= EntityRef | CharRef
  // [68] EntityRef ::= '&' Name ';'
  // [66] CharRef ::= '&#' [0-9]+ ';' | '&#x' [0-9a-fA-F]+ ';'
  function reference() {
    let start = i
    i += 1

    if (input.charCodeAt(i) !== HASH) {
      let entity = name()
      if (input.charCodeAt(i) !== SEMICOLON) fail(`Expected ";", got ${got()}`)
      i += 1

      // Without a document type declaration, only the predefined entities exist
      // [WFC: Entity Declared]
      let value = PREDEFINED_ENTITIES[entity]
      if (value === undefined) {
        fail(`Expected one of &lt; &gt; &amp; &apos; &quot;, got ${quote(`&${entity};`)}`, start)
      }
      return value
    }

    i += 1
    let hexadecimal = input.charCodeAt(i) === LOWER_X
    if (hexadecimal) i += 1

    let digitsStart = i
    let code = 0
    while (i < input.length) {
      let digit = input.charCodeAt(i)
      if (digit >= ZERO && digit <= NINE) {
        code = code * (hexadecimal ? 16 : 10) + (digit - ZERO)
      } else if (hexadecimal && digit >= UPPER_A && digit <= UPPER_F) {
        code = code * 16 + (digit - UPPER_A + 10)
      } else if (hexadecimal && digit >= LOWER_A && digit <= LOWER_F) {
        code = code * 16 + (digit - LOWER_A + 10)
      } else {
        break
      }

      // Stops counting before the number loses precision, it's out of range either way
      if (code > 0x10ffff) code = 0x110000
      i += 1
    }

    if (i === digitsStart || input.charCodeAt(i) !== SEMICOLON) {
      fail(`Expected a character reference, got ${got(start)}`, start)
    }
    i += 1

    // [WFC: Legal Character]
    if (!(
      code === TAB ||
      code === LINE_BREAK ||
      code === CARRIAGE_RETURN ||
      (code >= SPACE && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    )) {
      fail(`Expected a reference to a character, got ${quote(input.slice(start, i))}`, start)
    }

    return String.fromCodePoint(code)
  }

  // [10] AttValue ::= '"' ([^<&"] | Reference)* '"' | "'" ([^<&'] | Reference)* "'"
  //
  // 3.3.3 Attribute-Value Normalization: each white space character becomes a space, also a line
  // break of two characters. Characters from references stay as they are.
  function attributeValue() {
    let quote = input.charCodeAt(i)
    if (quote !== DOUBLE_QUOTE && quote !== SINGLE_QUOTE) fail(`Expected a quote, got ${got()}`)
    i += 1

    let value = ''
    let start = i
    while (true) {
      let code = input.charCodeAt(i)
      if (code === quote) break
      if (i >= input.length) fail(`Expected ${String.fromCharCode(quote)}, got the end of the file`)

      if (code === LESS_THAN) {
        // [WFC: No < in Attribute Values]
        fail(`Expected no "<" in an attribute value, got ${got()}`)
      } else if (code === AMPERSAND) {
        value += input.slice(start, i) + reference()
        start = i
      } else if (code === TAB || code === LINE_BREAK || code === CARRIAGE_RETURN) {
        value += input.slice(start, i) + ' '
        i += code === CARRIAGE_RETURN && input.charCodeAt(i + 1) === LINE_BREAK ? 2 : 1
        start = i
      } else {
        i += char(i)
      }
    }

    value += input.slice(start, i)
    i += 1
    return value
  }

  // [15] Comment ::= '<!--' ((Char - '-') | ('-' (Char - '-')))* '-->'
  function comment() {
    i += 4
    while (true) {
      if (i >= input.length) fail(`Expected "-->", got the end of the file`)
      if (input.charCodeAt(i) === DASH && input.charCodeAt(i + 1) === DASH) {
        if (input.charCodeAt(i + 2) !== GREATER_THAN) {
          fail(`Expected "-->" after "--" in a comment, got ${got()}`)
        }
        i += 3
        return
      }
      i += char(i)
    }
  }

  // [16] PI ::= '<?' PITarget (S (Char* - (Char* '?>' Char*)))? '?>'
  // [17] PITarget ::= Name - (('X' | 'x') ('M' | 'm') ('L' | 'l'))
  function processingInstruction() {
    let start = i
    i += 2
    let target = name()
    if (target.toLowerCase() === 'xml') {
      fail(`Expected the XML declaration at the start of the file, got ${got(start)}`, start)
    }
    // Namespaces don't allow colons in processing instruction targets
    if (target.includes(':'))
      fail(`Expected a target without a colon, got ${quote(target)}`, start + 2)

    if (!whitespace() && !input.startsWith('?>', i)) fail(`Expected "?>", got ${got()}`)
    while (!input.startsWith('?>', i)) {
      if (i >= input.length) fail(`Expected "?>", got the end of the file`)
      i += char(i)
    }
    i += 2
  }

  // [18] CDSect ::= CDStart CData CDEnd
  // [20] CData ::= (Char* - (Char* ']]>' Char*))
  function cdata() {
    i += 9
    let start = i
    while (!input.startsWith(']]>', i)) {
      if (i >= input.length) fail(`Expected "]]>", got the end of the file`)
      if (input.charCodeAt(i) === CARRIAGE_RETURN) {
        buffer += input.slice(start, i) + '\n'
        i += input.charCodeAt(i + 1) === LINE_BREAK ? 2 : 1
        start = i
      } else {
        i += char(i)
      }
    }
    buffer += input.slice(start, i)
    i += 3
  }

  // [14] CharData ::= [^<&]* - ([^<&]* ']]>' [^<&]*)
  //
  // 2.11 End-of-Line Handling: a carriage return, with or without a line feed after it, is a line
  // feed.
  function characterData() {
    let runStart = i
    let start = i
    while (i < input.length) {
      let code = input.charCodeAt(i)
      if (code === LESS_THAN || code === AMPERSAND) break

      if (code === CARRIAGE_RETURN) {
        buffer += input.slice(start, i) + '\n'
        i += input.charCodeAt(i + 1) === LINE_BREAK ? 2 : 1
        start = i
        continue
      }

      if (
        code === GREATER_THAN &&
        i - 2 >= runStart &&
        input.charCodeAt(i - 1) === CLOSE_BRACKET &&
        input.charCodeAt(i - 2) === CLOSE_BRACKET
      ) {
        fail(`Expected "]]>" only at the end of a CDATA section, got "]]>"`, i - 2)
      }

      i += char(i)
    }
    buffer += input.slice(start, i)
  }

  function flush() {
    if (buffer === '') return
    parent!.element.nodes.push(text(buffer))
    buffer = ''
  }

  // [40] STag ::= '<' Name (S Attribute)* S? '>'
  // [44] EmptyElemTag ::= '<' Name (S Attribute)* S? '/>'
  // [41] Attribute ::= Name Eq AttValue
  function startTag() {
    let start = i
    i += 1
    let tagName = name()
    let attributes: Record<string, string> = Object.create(null)
    let declared: [prefix: string, namespace: string][] = []
    let prefixed: [name: string, offset: number][] = []
    let empty = false

    while (true) {
      let separated = whitespace()

      if (input.charCodeAt(i) === GREATER_THAN) {
        i += 1
        break
      }
      if (input.charCodeAt(i) === SLASH) {
        i += 1
        if (input.charCodeAt(i) !== GREATER_THAN) fail(`Expected ">" after "/", got ${got()}`)
        i += 1
        empty = true
        break
      }
      if (!separated) fail(`Expected whitespace, ">" or "/>", got ${got()}`)

      let offset = i
      let attributeName = name()
      whitespace()
      if (input.charCodeAt(i) !== EQUALS) fail(`Expected "=", got ${got()}`)
      i += 1
      whitespace()
      let value = attributeValue()

      // [WFC: Unique Att Spec]
      if (attributeName in attributes)
        fail(`Expected one attribute ${attributeName}, got another`, offset)
      attributes[attributeName] = value

      let [prefix, local] = qualifiedName(attributeName, offset)
      if (prefix === null && local === 'xmlns') {
        // The default namespace can't be either of the reserved ones [NSC: Reserved Prefixes and
        // Namespace Names]
        if (value === XML_NAMESPACE || value === XMLNS_NAMESPACE) {
          fail(`Expected a namespace other than ${quote(value)} as the default namespace`, offset)
        }
        declared.push(['', value])
      } else if (prefix === 'xmlns') {
        // [NSC: Reserved Prefixes and Namespace Names]
        if (local === 'xmlns' || value === XMLNS_NAMESPACE) {
          fail(`Expected no declaration of the xmlns prefix or its namespace`, offset)
        }
        if ((local === 'xml') !== (value === XML_NAMESPACE)) {
          fail(`Expected the xml prefix to be bound to "${XML_NAMESPACE}" only`, offset)
        }
        // [NSC: No Prefix Undeclaring]
        if (value === '') fail(`Expected a namespace for the ${local} prefix, got ""`, offset)

        declared.push([local, value])
      } else if (prefix !== null) {
        prefixed.push([attributeName, offset])
      }
    }

    if (stack.length === MAX_DEPTH) {
      fail(`Expected at most ${MAX_DEPTH} nested elements, got another`, start)
    }

    // The declarations of an element apply to its own name and attributes too. An element declares
    // a prefix at most once, because its attributes are unique.
    let replaced: Replaced = []
    for (let [prefix, namespace] of declared) {
      replaced.push([prefix, namespaces.get(prefix)])
      namespaces.set(prefix, namespace)
    }

    // [NSC: Prefix Declared]
    let [prefix, local] = qualifiedName(tagName, start + 1)
    if (prefix === 'xmlns') fail(`Expected an element name without the xmlns prefix`, start + 1)
    let namespace = namespaces.get(prefix ?? '')
    if (namespace === undefined) fail(`Expected a declaration of the ${prefix} prefix`, start + 1)

    // [NSC: Attributes Unique], also when different prefixes are bound to the same namespace
    if (prefixed.length > 0) {
      let seen = new Set<string>()
      for (let [attributeName, offset] of prefixed) {
        let [prefix, local] = qualifiedName(attributeName, offset)
        let namespace = namespaces.get(prefix!)
        if (namespace === undefined) fail(`Expected a declaration of the ${prefix} prefix`, offset)
        let expanded = `${namespace} ${local}`
        if (seen.has(expanded))
          fail(`Expected one attribute ${local} in ${quote(namespace)}`, offset)
        seen.add(expanded)
      }
    }

    // `attributes` already has no prototype, so not `element()`, which copies them
    let node: Element = {
      kind: 'element',
      name: local,
      prefix,
      namespace: namespace === '' ? null : namespace,
      attributes,
      nodes: [],
    }

    if (parent) {
      flush()
      parent.element.nodes.push(node)
    } else if (root) {
      fail(`Expected one root element, got another`, start)
    } else {
      root = node
    }

    if (empty) {
      restore(replaced)
    } else {
      parent = { element: node, name: tagName, replaced }
      stack.push(parent)
    }
  }

  function restore(replaced: Replaced) {
    for (let [prefix, namespace] of replaced) {
      if (namespace === undefined) namespaces.delete(prefix)
      else namespaces.set(prefix, namespace)
    }
  }

  // [42] ETag ::= '</' Name S? '>'
  function endTag() {
    let start = i
    i += 2
    let tagName = name()
    whitespace()
    if (input.charCodeAt(i) !== GREATER_THAN) fail(`Expected ">", got ${got()}`)
    i += 1

    // [WFC: Element Type Match]
    if (!parent) fail(`Expected no end tag outside the root element, got </${tagName}>`, start)
    if (tagName !== parent.name) fail(`Expected </${parent.name}>, got </${tagName}>`, start)

    flush()
    restore(parent.replaced)
    stack.pop()
    parent = stack[stack.length - 1] ?? null
  }

  // [23] XMLDecl ::= '<?xml' VersionInfo EncodingDecl? SDDecl? S? '?>'
  //
  // The text is already decoded, so the encoding is only checked for its format.
  if (input.startsWith('<?xml', i) && isWhitespace(input.charCodeAt(i + 5))) {
    i += 5

    // [24] VersionInfo ::= S 'version' Eq ("'" VersionNum "'" | '"' VersionNum '"')
    // [26] VersionNum ::= '1.' [0-9]+
    whitespace()
    expect('version')
    equals()
    let start = i
    let version = literal()
    if (!version.startsWith('1.') || version.length === 2 || !isDigits(version.slice(2))) {
      fail(`Expected a version such as "1.0", got ${quote(version)}`, start)
    }

    // [80] EncodingDecl ::= S 'encoding' Eq ('"' EncName '"' | "'" EncName "'" )
    // [81] EncName ::= [A-Za-z] ([A-Za-z0-9._] | '-')*
    let separated = whitespace()
    if (separated && input.startsWith('encoding', i)) {
      i += 8
      equals()
      let start = i
      let encoding = literal()
      if (!isEncodingName(encoding))
        fail(`Expected an encoding name, got ${quote(encoding)}`, start)
      separated = whitespace()
    }

    // [32] SDDecl ::= S 'standalone' Eq (("'" ('yes' | 'no') "'") | ('"' ('yes' | 'no') '"'))
    if (separated && input.startsWith('standalone', i)) {
      i += 10
      equals()
      let start = i
      let standalone = literal()
      if (standalone !== 'yes' && standalone !== 'no') {
        fail(`Expected "yes" or "no", got ${quote(standalone)}`, start)
      }
      whitespace()
    }

    expect('?>')
  }

  // The values in the declaration are names and numbers, without references
  function literal() {
    let quote = input.charCodeAt(i)
    if (quote !== DOUBLE_QUOTE && quote !== SINGLE_QUOTE) fail(`Expected a quote, got ${got()}`)
    let end = input.indexOf(String.fromCharCode(quote), i + 1)
    if (end === -1) fail(`Expected ${String.fromCharCode(quote)}, got the end of the file`)
    let value = input.slice(i + 1, end)
    i = end + 1
    return value
  }

  // [25] Eq ::= S? '=' S?
  function equals() {
    whitespace()
    expect('=')
    whitespace()
  }

  while (i < input.length) {
    let code = input.charCodeAt(i)

    if (code === LESS_THAN) {
      let next = input.charCodeAt(i + 1)
      if (next === SLASH) {
        endTag()
      } else if (next === QUESTION_MARK) {
        processingInstruction()
      } else if (next === EXCLAMATION_MARK) {
        if (input.startsWith('<!--', i)) {
          comment()
        } else if (parent && input.startsWith('<![CDATA[', i)) {
          cdata()
        } else if (input.startsWith('<!DOCTYPE', i)) {
          // A document type declaration can declare entities, which could read other files or
          // expand to gigabytes. Statements never have one.
          fail(`Expected no <!DOCTYPE>, got ${got()}`)
        } else {
          fail(`Expected a comment${parent ? ' or a CDATA section' : ''}, got ${got()}`)
        }
      } else {
        startTag()
      }
    } else if (!parent) {
      // [27] Misc ::= Comment | PI | S
      if (!whitespace()) {
        fail(
          root
            ? `Expected nothing after the root element, got ${got()}`
            : `Expected an element, got ${got()}`
        )
      }
    } else if (code === AMPERSAND) {
      buffer += reference()
    } else {
      characterData()
    }
  }

  if (parent) fail(`Expected </${parent.name}>, got the end of the file`)
  if (!root) fail(`Expected an element, got the end of the file`)
  return root
}

// Writes the element back as XML, such that parsing it results in the same element
export function stringify(node: Node): string {
  if (node.kind === 'text') return escapeText(node.value)

  let name = node.prefix === null ? node.name : `${node.prefix}:${node.name}`
  let result = `<${name}`
  for (let attribute in node.attributes) {
    result += ` ${attribute}="${escapeAttribute(node.attributes[attribute])}"`
  }
  if (node.nodes.length === 0) return `${result}/>`

  result += '>'
  for (let child of node.nodes) result += stringify(child)
  return `${result}</${name}>`
}

// `>` as well, because `]]>` isn't allowed in text. A carriage return would be read as a line feed.
function escapeText(value: string) {
  let result = ''
  let start = 0
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    let escaped =
      code === LESS_THAN
        ? '&lt;'
        : code === GREATER_THAN
          ? '&gt;'
          : code === AMPERSAND
            ? '&amp;'
            : code === CARRIAGE_RETURN
              ? '&#xD;'
              : null
    if (escaped === null) continue
    result += value.slice(start, i) + escaped
    start = i + 1
  }
  return result + value.slice(start)
}

// Tabs and line breaks would be read as spaces
function escapeAttribute(value: string) {
  let result = ''
  let start = 0
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    let escaped =
      code === LESS_THAN
        ? '&lt;'
        : code === AMPERSAND
          ? '&amp;'
          : code === DOUBLE_QUOTE
            ? '&quot;'
            : code === TAB
              ? '&#x9;'
              : code === LINE_BREAK
                ? '&#xA;'
                : code === CARRIAGE_RETURN
                  ? '&#xD;'
                  : null
    if (escaped === null) continue
    result += value.slice(start, i) + escaped
    start = i + 1
  }
  return result + value.slice(start)
}

function isWhitespace(code: number) {
  return code === SPACE || code === TAB || code === LINE_BREAK || code === CARRIAGE_RETURN
}

function isDigits(value: string) {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code < ZERO || code > NINE) return false
  }
  return value.length > 0
}

function isEncodingName(value: string) {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    let letter = (code >= UPPER_A && code <= UPPER_Z) || (code >= LOWER_A && code <= LOWER_Z)
    if (
      i === 0
        ? !letter
        : !letter &&
          !(code >= ZERO && code <= NINE) &&
          code !== DOT &&
          code !== UNDERSCORE &&
          code !== DASH
    ) {
      return false
    }
  }
  return value.length > 0
}

// [4] NameStartChar ::= ":" | [A-Z] | "_" | [a-z] | [#xC0-#xD6] | [#xD8-#xF6] | [#xF8-#x2FF] |
//     [#x370-#x37D] | [#x37F-#x1FFF] | [#x200C-#x200D] | [#x2070-#x218F] | [#x2C00-#x2FEF] |
//     [#x3001-#xD7FF] | [#xF900-#xFDCF] | [#xFDF0-#xFFFD] | [#x10000-#xEFFFF]
function isNameStartChar(code: number) {
  if (code < 0x80) {
    return (
      (code >= LOWER_A && code <= LOWER_Z) ||
      (code >= UPPER_A && code <= UPPER_Z) ||
      code === UNDERSCORE ||
      code === COLON
    )
  }
  return (
    (code >= 0xc0 && code <= 0xd6) ||
    (code >= 0xd8 && code <= 0xf6) ||
    (code >= 0xf8 && code <= 0x2ff) ||
    (code >= 0x370 && code <= 0x37d) ||
    (code >= 0x37f && code <= 0x1fff) ||
    (code >= 0x200c && code <= 0x200d) ||
    (code >= 0x2070 && code <= 0x218f) ||
    (code >= 0x2c00 && code <= 0x2fef) ||
    (code >= 0x3001 && code <= 0xd7ff) ||
    (code >= 0xf900 && code <= 0xfdcf) ||
    (code >= 0xfdf0 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0xeffff)
  )
}

// [4a] NameChar ::= NameStartChar | "-" | "." | [0-9] | #xB7 | [#x0300-#x036F] | [#x203F-#x2040]
function isNameChar(code: number) {
  return (
    isNameStartChar(code) ||
    code === DASH ||
    code === DOT ||
    (code >= ZERO && code <= NINE) ||
    code === MIDDLE_DOT ||
    (code >= 0x300 && code <= 0x36f) ||
    (code >= 0x203f && code <= 0x2040)
  )
}
