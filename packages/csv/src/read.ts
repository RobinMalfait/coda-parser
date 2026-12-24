import type { Delimiter } from './index.ts'

export function toText(input: string | Uint8Array) {
  if (typeof input !== 'string') return decode(input)
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
}

// Minimal declaration, because the published code only has the ESNext lib. Every browser, Node, Bun
// and Deno has `TextDecoder`, with UTF-8.
declare class TextDecoder {
  constructor(label: 'utf-8', options: { fatal: boolean })
  decode(input: Uint8Array): string
}

// Follows a byte order mark, then reads UTF-8 when the bytes are valid UTF-8, and Windows-1252
// otherwise, which older Belgian exports such as Belfius's use.
export function decode(bytes: Uint8Array): string {
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) {
    throw new Error('Expected UTF-8 or Windows-1252, got a UTF-16 byte order mark')
  }

  let utf8 = new TextDecoder('utf-8', { fatal: true })
  let bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  try {
    // Removes the byte order mark itself
    return utf8.decode(bytes)
  } catch (error) {
    if (bom) throw new Error('Expected UTF-8 after a UTF-8 byte order mark', { cause: error })
  }

  let text = ''
  for (let byte of bytes) {
    text += String.fromCharCode(byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252[byte - 0x80] : byte)
  }
  return text
}

// Windows-1252 is ISO-8859-1 except for 0x80 to 0x9F, as the WHATWG Encoding Standard maps them.
// The 5 unassigned bytes stay the C1 control characters of the same value.
// prettier-ignore
const WINDOWS_1252 = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
]

const QUOTE = 0x22
const CR = 0x0d
const LF = 0x0a

export type Row = { line: number; cells: string[] }

// RFC 4180, with any delimiter:
//
// - A field in double quotes can hold the delimiter, line breaks, and `""` for a quote.
// - A field without quotes can't hold a quote.
// - Lines end with CRLF, or with LF as most tools write them.
//
// `line` is the 1-based line a row starts on, since a quoted field can span several lines.
export function readRows(text: string, delimiter: Delimiter, limit = Infinity): Row[] {
  let rows: Row[] = []
  let separator = delimiter.charCodeAt(0)
  let line = 1
  let i = 0

  while (i < text.length && rows.length < limit) {
    let start = line
    let cells: string[] = []

    while (true) {
      if (text.charCodeAt(i) === QUOTE) {
        let opened = line
        let value = ''
        let from = ++i
        while (true) {
          if (i >= text.length) {
            throw new Error(`Expected a closing quote for the field that starts on line ${opened}`)
          }
          let code = text.charCodeAt(i)
          if (code === QUOTE) {
            if (text.charCodeAt(i + 1) !== QUOTE) break
            value += text.slice(from, i + 1)
            i += 2
            from = i
            continue
          }
          if (code === LF) line++
          i++
        }
        cells.push(value + text.slice(from, i++))

        if (i < text.length) {
          let code = text.charCodeAt(i)
          if (code !== separator && code !== CR && code !== LF) {
            throw new Error(
              `Expected a delimiter or the end of the line after a quoted field, got "${text[i]}" on line ${line}`
            )
          }
        }
      } else {
        let from = i
        while (i < text.length) {
          let code = text.charCodeAt(i)
          if (code === separator || code === CR || code === LF) break
          if (code === QUOTE) {
            throw new Error(`Expected no quotes in a field without quotes on line ${line}`)
          }
          i++
        }
        cells.push(text.slice(from, i))
      }

      if (text.charCodeAt(i) !== separator) break
      i++
    }

    if (text.charCodeAt(i) === CR) {
      if (text.charCodeAt(i + 1) !== LF) {
        throw new Error(`Expected a line feed after a carriage return on line ${line}`)
      }
      i++
    }
    if (text.charCodeAt(i) === LF) i++
    line++

    rows.push({ line: start, cells })
  }

  return rows
}

const UPPER_A = 0x41
const UPPER_Z = 0x5a

// ISO 4217: three uppercase letters, such as `EUR`
export function isCurrency(value: string) {
  if (value.length !== 3) return false
  for (let i = 0; i < 3; i++) {
    let code = value.charCodeAt(i)
    if (code < UPPER_A || code > UPPER_Z) return false
  }
  return true
}

export function parseCurrency(value: string) {
  if (!isCurrency(value)) {
    throw new Error(`Expected an ISO 4217 currency code, got "${value}"`)
  }
  return value
}
