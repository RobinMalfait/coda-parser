import {
  parseDate,
  parseDecimalAmount,
  quote,
  type DateFormat,
} from '@robinmalfait/bank-statement-core'
import type { Columns, DecimalMark, Delimiter, Options } from './index.ts'
import { isCurrency, readRows, toText, type Row } from './read.ts'

export type Guess = {
  options: Options
  // The settings no value in the file settled, such as a date column where every day is 12 or
  // lower. They're the Belgian defaults, DMY and a decimal comma, which an app should let the user
  // confirm.
  assumed: ('date' | 'decimal')[]
}

const DELIMITERS: Delimiter[] = [';', ',', '\t', '|']

// In order of preference when several read every value, the Belgian order first
const DATE_FORMATS: DateFormat[] = [
  { order: 'DMY', separator: '/' },
  { order: 'DMY', separator: '.' },
  { order: 'DMY', separator: '-' },
  { order: 'YMD', separator: '-' },
  { order: 'YMD', separator: '/' },
  { order: 'YMD', separator: '.' },
  { order: 'MDY', separator: '/' },
  { order: 'MDY', separator: '.' },
  { order: 'MDY', separator: '-' },
]

// Rows enough to see what a column holds. A file of thousands of rows says the same.
const SAMPLE = 200

type Role = Exclude<keyof Columns, 'amount'> | 'amount' | 'credit' | 'debit'

// What a column's values have to be for its name to count
type Kind = 'date' | 'amount' | 'currency' | 'iban' | 'text' | 'any'

// A column name that is one of the words, has one of them in it, or has one of each list in it
type Name =
  | { kind: 'is'; words: string[] }
  | { kind: 'has'; words: string[] }
  | { kind: 'both'; words: string[]; and: string[] }

let is = (...words: string[]): Name => ({ kind: 'is', words })
let has = (...words: string[]): Name => ({ kind: 'has', words })
let both = (words: string[], and: string[]): Name => ({ kind: 'both', words, and })

function matches(name: string, pattern: Name) {
  switch (pattern.kind) {
    case 'is':
      return pattern.words.includes(name)
    case 'has':
      return pattern.words.some((word) => name.includes(word))
    case 'both':
      return (
        pattern.words.some((word) => name.includes(word)) &&
        pattern.and.some((word) => name.includes(word))
      )
    default: {
      pattern satisfies never
      throw new Error(`Unexpected name: ${pattern}`)
    }
  }
}

const COUNTERPARTY = ['tegenpartij', 'counterparty', 'contrepartie']

// The names banks give their columns in Dutch, French, English and German, lowercase and without
// accents. The first name that fits a role takes it, so the more specific ones come first.
const NAMES: [Role, Kind, Name][] = [
  ['value_date', 'date', has('valut', 'value date', 'valuedate', 'valeur', 'wertstellung')],
  ['booking_date', 'date', has('datum', 'date', 'buchung')],
  ['balance', 'amount', has('saldo', 'solde', 'balance', 'kontostand')],
  ['credit', 'amount', is('credit', 'bij', 'in', 'money in', 'paid in', 'inflow', 'haben')],
  [
    'debit',
    'amount',
    is('debet', 'debit', 'af', 'out', 'money out', 'paid out', 'outflow', 'soll'),
  ],
  ['amount', 'amount', has('bedrag', 'montant', 'amount', 'betrag')],
  ['currency', 'currency', has('munt', 'devies', 'valuta', 'currency', 'devise', 'wahrung')],
  ['counterparty_bic', 'text', has('bic', 'swift')],
  [
    'counterparty_address',
    'text',
    has('adres', 'address', 'straat', 'postcode', 'gemeente', 'rue', 'strasse'),
  ],
  [
    'counterparty_account',
    'any',
    both(['rekening', 'account', 'compte', 'konto', 'iban'], COUNTERPARTY),
  ],
  ['counterparty_account', 'any', has('tegenrekening', 'gegenkonto')],
  // As BNP Paribas Fortis's `Tegenpartij`, which holds the account next to `Naam van de tegenpartij`
  ['counterparty_account', 'iban', has(...COUNTERPARTY)],
  [
    'counterparty_name',
    'text',
    has(...COUNTERPARTY, 'begunstigde', 'beneficiaire', 'payee', 'empfanger', 'auftraggeber'),
  ],
  ['counterparty_name', 'text', is('naam', 'name', 'nom')],
  [
    'account',
    'any',
    is(
      'rekening',
      'rekeningnummer',
      'account',
      'account number',
      'iban',
      'compte',
      'numero de compte',
      'konto',
      'kontonummer'
    ),
  ],
  ['statement', 'any', has('afschrift', 'uittreksel', 'extrait', 'statement', 'auszug')],
  [
    'bank_reference',
    'any',
    has(
      'volgnummer',
      'omzetnummer',
      'transactienummer',
      'reference',
      'referentie',
      'transaction id',
      'numero de sequence'
    ),
  ],
  [
    'structured_communication',
    'text',
    has('gestructureerd', 'structured', 'structuree', 'strukturiert'),
  ],
  [
    'communication',
    'text',
    has('mededeling', 'communication', 'bericht', 'message', 'verwendungszweck', 'memo'),
  ],
  ['description', 'text', has('omschrijving', 'description', 'libelle', 'detail', 'buchungstext')],
  ['description', 'text', has('transactie', 'type', 'operation', 'verrichting')],
]

const SPACE = 0x20
const NO_BREAK_SPACE = 0xa0
const NARROW_NO_BREAK_SPACE = 0x202f
const PLUS = 0x2b
const MINUS = 0x2d
const COMMA = 0x2c
const POINT = 0x2e
const DIGIT_0 = 0x30
const DIGIT_9 = 0x39
const UPPER_A = 0x41
const UPPER_Z = 0x5a

function isDigit(code: number) {
  return code >= DIGIT_0 && code <= DIGIT_9
}

function isUpper(code: number) {
  return code >= UPPER_A && code <= UPPER_Z
}

// ISO 13616: a country code, 2 check digits and 10 to 30 letters or digits, which exports often
// write in groups separated by a space. The check digits aren't checked, because this only tells
// what a column holds.
function looksLikeIban(value: string) {
  if (
    value.length < 4 ||
    !isUpper(value.charCodeAt(0)) ||
    !isUpper(value.charCodeAt(1)) ||
    !isDigit(value.charCodeAt(2)) ||
    !isDigit(value.charCodeAt(3))
  ) {
    return false
  }

  let count = 0
  for (let i = 4; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code === SPACE && i + 1 < value.length && value.charCodeAt(i + 1) !== SPACE) continue
    if (!isDigit(code) && !isUpper(code)) return false
    count++
  }
  return count >= 10 && count <= 30
}

// Every letter of the scripts statements are written in has an uppercase and a lowercase form,
// unlike digits, spaces and punctuation
function hasLetter(value: string) {
  return value.toLowerCase() !== value.toUpperCase()
}

// Works out the delimiter, the header, the decimal mark, the date format and which column holds
// what, from the column names and the values under them. Throws when it can't find a date and an
// amount.
export function guess(input: string | Uint8Array): Guess {
  let text = toText(input)
  let { delimiter, header, body } = guessLayout(text)
  let names = header.cells.map(normalize)

  let all = names.map((_, index) => index)
  // A column without a name, or with the name of another one, can't be referred to by its name:
  // `parse` throws on a name that several columns have
  let count = new Map<string, number>()
  for (let cell of header.cells) count.set(cell.trim(), (count.get(cell.trim()) ?? 0) + 1)
  let usable = all.filter(
    (index) => names[index] !== '' && count.get(header.cells[index].trim()) === 1
  )
  let values = all.map((index) =>
    body.map((row) => row.cells[index].trim()).filter((value) => value !== '')
  )

  let dates = values.map((found) =>
    DATE_FORMATS.filter((format) => found.every((value) => isDateIn(value, format)))
  )
  let isDate = (index: number) => values[index].length > 0 && dates[index].length > 0

  // Only money says which decimal mark a file uses: a reference like `12.34` or a date like
  // `01.02.26` doesn't, and would outvote an amount like `1.500`
  let decimal = guessDecimal(
    usable
      .filter((index) => !isDate(index) && isMoneyName(names[index]))
      .flatMap((index) => values[index])
  )
  let amounts = all.map(
    (index) =>
      values[index].length > 0 &&
      !isDate(index) &&
      values[index].every((value) => isAmountIn(value, decimal.mark))
  )
  let isAmount = (index: number) => amounts[index]

  function fits(kind: Kind, index: number) {
    if (values[index].length === 0) return true
    switch (kind) {
      case 'date':
        return isDate(index)
      case 'amount':
        return isAmount(index)
      case 'currency':
        return values[index].every(isCurrency)
      case 'iban':
        return values[index].every(looksLikeIban)
      case 'text':
        return !isDate(index) && !isAmount(index)
      case 'any':
        return true
      default: {
        kind satisfies never
        throw new Error(`Unexpected kind: ${kind}`)
      }
    }
  }

  let found = new Map<Role, number[]>()
  let taken = new Set<number>()
  function take(role: Role, index: number) {
    let indexes = found.get(role)
    if (indexes) indexes.push(index)
    else found.set(role, [index])
    taken.add(index)
  }

  for (let [role, kind, pattern] of NAMES) {
    for (let index of usable) {
      if (taken.has(index) || !matches(names[index], pattern) || !fits(kind, index)) continue
      if (found.has(role) && role !== 'counterparty_address') continue
      take(role, index)
    }
  }

  let free = () => usable.filter((index) => !taken.has(index))
  // `parse` requires the booking date and a signed amount on every row, so a column that only its
  // values make one has to have them all
  let isFull = (index: number) => values[index].length === body.length

  if (!found.has('booking_date')) {
    let index = free().find((index) => isDate(index) && isFull(index))
    if (index !== undefined) take('booking_date', index)
  }

  let amount: Columns['amount'] | null = null
  let one = (role: Role) => found.get(role)?.[0]
  let named = one('amount')
  let credit = one('credit')
  let debit = one('debit')
  if (named !== undefined) {
    amount = header.cells[named].trim()
  } else if (credit !== undefined && debit !== undefined) {
    amount = { credit: header.cells[credit].trim(), debit: header.cells[debit].trim() }
  } else {
    let amounts = free().filter(isAmount)
    // Two columns of which each row fills one are money in and out: the one with minuses goes out,
    // or else the first, as in `Debit;Credit` and `Paid out,Paid in`.
    //
    // The rows a column fills, as `1` and `0`, so the column that fills the other rows is one
    // lookup away instead of a comparison with every other column.
    let filled = (index: number, empty: string, value: string) =>
      body.map((row) => (row.cells[index].trim() === '' ? empty : value)).join('')
    let byRows = new Map<string, number[]>()
    for (let index of amounts) {
      let key = filled(index, '0', '1')
      let indexes = byRows.get(key)
      if (indexes) indexes.push(index)
      else byRows.set(key, [index])
    }
    let pair: [number, number] | undefined
    for (let first of amounts) {
      let second = byRows.get(filled(first, '1', '0'))?.find((index) => index > first)
      if (second !== undefined) {
        pair = [first, second]
        break
      }
    }
    if (pair) {
      let [first, second] = pair
      let minus = values[second].some(
        (value) => parseDecimalAmount(value, { decimal: decimal.mark }) < 0
      )
      let [debit, credit] = minus ? [second, first] : [first, second]
      take('debit', debit)
      take('credit', credit)
      amount = { credit: header.cells[credit].trim(), debit: header.cells[debit].trim() }
    } else {
      // A signed amount has minuses and cents, unlike a running balance or a number that counts
      // the rows
      let best: { index: number; score: number } | null = null
      for (let index of amounts.filter(isFull)) {
        let score =
          (values[index].some((value) => value.startsWith('-')) ? 2 : 0) +
          (values[index].some((value) => value.includes(decimal.mark)) ? 1 : 0)
        if (score > 0 && (best === null || score > best.score)) best = { index, score }
      }
      if (best !== null) {
        take('amount', best.index)
        amount = header.cells[best.index].trim()
      }
    }
  }

  if (!found.has('currency')) {
    let index = free().find((index) => values[index].length > 0 && values[index].every(isCurrency))
    if (index !== undefined) take('currency', index)
  }

  if (!found.has('description')) {
    // The longest text describes a transaction
    let longest: { index: number; length: number } | null = null
    for (let index of free()) {
      if (values[index].length === 0 || !values[index].every(hasLetter)) {
        continue
      }
      let length = values[index].join('').length / values[index].length
      if (longest === null || length > longest.length) longest = { index, length }
    }
    if (longest !== null) take('description', longest.index)
  }

  // Without quoting the header, because it's a guess, and could be a row of someone's payments
  let bookingDate = one('booking_date')
  if (bookingDate === undefined) {
    throw new Error(
      `Expected a column with dates in the header on line ${header.line}, which has ${header.cells.length} columns`
    )
  }
  if (amount === null) {
    throw new Error(
      `Expected a column with amounts in the header on line ${header.line}, which has ${header.cells.length} columns`
    )
  }

  let name = (role: Role) => {
    let index = one(role)
    return index === undefined ? undefined : header.cells[index].trim()
  }
  let columns: Columns = { booking_date: name('booking_date')!, amount }
  for (let role of [
    'value_date',
    'currency',
    'balance',
    'account',
    'statement',
    'bank_reference',
    'counterparty_name',
    'counterparty_account',
    'counterparty_bic',
    'description',
    'communication',
    'structured_communication',
  ] as const) {
    let value = name(role)
    if (value !== undefined) columns[role] = value
  }
  let address = found.get('counterparty_address')
  if (address) columns.counterparty_address = address.map((index) => header.cells[index].trim())

  // Every date column has to read with the same format
  let formats = DATE_FORMATS.filter((format) =>
    [bookingDate, one('value_date')].every(
      (index) => index === undefined || values[index].length === 0 || dates[index].includes(format)
    )
  )
  if (formats.length === 0) {
    throw new Error(
      `Expected the columns ${quote(columns.booking_date)} and ${quote(columns.value_date!)} to have dates in the same format`
    )
  }
  let date = formats[0]

  let assumed: Guess['assumed'] = []
  if (formats.some((format) => format.order !== date.order)) assumed.push('date')
  if (!decimal.certain) assumed.push('decimal')

  return { options: { delimiter, decimal: decimal.mark, date, columns }, assumed }
}

// The delimiter and the number of fields of the rows that hold the most fields together. The
// header is the first of those rows, so the summary some banks write above it is left out, even
// when it has more lines than the table, as Belfius's filters can.
function guessLayout(text: string) {
  let best: { delimiter: Delimiter; rows: Row[]; width: number; fields: number } | null = null
  for (let delimiter of DELIMITERS) {
    let rows: Row[]
    try {
      rows = readRows(text, delimiter, SAMPLE)
    } catch {
      continue
    }

    let fields = new Map<number, number>()
    for (let { cells } of rows) {
      if (cells.length < 2) continue
      let total = (fields.get(cells.length) ?? 0) + cells.length
      fields.set(cells.length, total)
      if (
        best === null ||
        total > best.fields ||
        (total === best.fields && cells.length > best.width)
      ) {
        best = { delimiter, rows, width: cells.length, fields: total }
      }
    }
  }
  if (best === null) throw new Error('Expected a CSV file with at least two columns')

  let { delimiter, rows, width } = best
  let at = rows.findIndex((row) => row.cells.length === width)
  let header = rows[at]
  let isData = header.cells.some((cell) =>
    DATE_FORMATS.some((format) => isDateIn(cell.trim(), format))
  )
  if (isData) throw new Error(`Expected a header with column names on line ${header.line}`)

  let body = rows
    .slice(at + 1)
    .filter((row) => row.cells.length === width && row.cells.some((cell) => cell.trim() !== ''))
  return { delimiter, header, body }
}

// The last mark in an amount is its decimal mark when the other one comes before it, or when it's
// followed by other than 3 digits: `1.234,56` and `12,5` say comma. `1.234` could be either, and
// `1.234.567` says the point separates thousands.
function guessDecimal(values: string[]): { mark: DecimalMark; certain: boolean } {
  let votes = { ',': 0, '.': 0 }
  for (let value of values) {
    let mark = readMarks(value)
    if (mark !== null) votes[mark]++
  }
  if (votes['.'] > votes[',']) return { mark: '.', certain: true }
  return { mark: ',', certain: votes[','] > votes['.'] }
}

// The decimal mark an amount says it uses, or `null` when it's no amount or could have either
function readMarks(value: string): DecimalMark | null {
  let i = 0
  let first = value.charCodeAt(0)
  if (first === PLUS || first === MINUS) i++
  if (!isDigit(value.charCodeAt(i))) return null

  let commas = 0
  let points = 0
  let last = -1
  for (; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code === COMMA) {
      commas++
      last = i
    } else if (code === POINT) {
      points++
      last = i
    } else if (
      !isDigit(code) &&
      code !== SPACE &&
      code !== NO_BREAK_SPACE &&
      code !== NARROW_NO_BREAK_SPACE
    ) {
      return null
    }
  }
  if (last === -1) return null

  let mark: DecimalMark = value.charCodeAt(last) === COMMA ? ',' : '.'
  let other: DecimalMark = mark === ',' ? '.' : ','
  let says: DecimalMark | null
  if (commas > 0 && points > 0) says = mark
  else if (commas + points > 1) says = other
  else says = value.length - last - 1 === 3 ? null : mark

  // Only when it's an amount with that mark, so `01.02.26` doesn't say comma, since its points
  // don't separate groups of 3 digits
  return says !== null && isAmountIn(value, says) ? says : null
}

// A name that holds money as `NAMES` reads it, or one it doesn't know. The first name that fits a
// role is the one `guess` reads, so `Bedrag in munt` is an amount and not a currency.
function isMoneyName(name: string) {
  let first = NAMES.find(([, , pattern]) => matches(name, pattern))
  return first === undefined || first[1] === 'amount'
}

// Throwing costs more than the rest of `guess` for a wide file of text, so a value that doesn't
// start like a number isn't parsed
function isAmountIn(value: string, decimal: DecimalMark) {
  let first = value.charCodeAt(0)
  let digit = first === PLUS || first === MINUS ? value.charCodeAt(1) : first
  return isDigit(digit) && reads(() => parseDecimalAmount(value, { decimal }))
}

// Only digits and the format's 2 separators can be a date, which is checked first for the same
// reason
function isDateIn(value: string, format: DateFormat) {
  let separator = format.separator.charCodeAt(0)
  let separators = 0
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code === separator) separators++
    else if (!isDigit(code)) return false
  }
  return separators === 2 && reads(() => parseDate(value, format))
}

// Lowercase and without accents, so `Libellé` reads as `libelle`. NFD writes an accented letter as
// the letter followed by its accents, which are in the Combining Diacritical Marks block.
function normalize(name: string) {
  let decomposed = name.trim().toLowerCase().normalize('NFD')
  let result = ''
  for (let i = 0; i < decomposed.length; i++) {
    let code = decomposed.charCodeAt(i)
    if (code < 0x0300 || code > 0x036f) result += decomposed[i]
  }
  return result
}

function reads(read: () => unknown) {
  try {
    read()
    return true
  } catch {
    return false
  }
}
