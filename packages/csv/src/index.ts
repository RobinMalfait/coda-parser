import { parseDate, parseDecimalAmount, type DateFormat } from '@robinmalfait/bank-statement-core'
import { parseCurrency, readRows, toText } from './read.ts'

export { guess } from './guess.ts'
export { decode } from './read.ts'
export { toStatements, type StatementOptions } from './statements.ts'

export type Delimiter = ';' | ',' | '\t' | '|'
export type DecimalMark = ',' | '.'
export type { DateFormat }

// The header names of the columns that hold each field. Columns that aren't named here are still
// in each transaction's `cells`.
export type Columns = {
  booking_date: string
  // One signed amount, or two columns of which each row fills one, as in `credit;debet`
  amount: string | { credit: string; debit: string }
  value_date?: string
  currency?: string
  // The account's balance as the bank writes it on each row
  balance?: string
  account?: string
  statement?: string
  bank_reference?: string
  counterparty_name?: string
  counterparty_account?: string
  counterparty_bic?: string
  // One column per line, as in `Straat en nummer;Postcode en gemeente`
  counterparty_address?: string[]
  description?: string
  communication?: string
  structured_communication?: string
}

export type Options = {
  delimiter: Delimiter
  decimal: DecimalMark
  date: DateFormat
  columns: Columns
}

export type Table = {
  // The lines above the header, such as the filters and the balance that Belfius writes there
  preamble: string[][]
  header: string[]
  transactions: Transaction[]
}

export type Transaction = {
  line: number
  account: string | null
  statement: string | null
  bank_reference: string | null
  booking_date: string
  value_date: string | null
  /** Whole number in thousandths, negative amounts are debits */
  amount: number
  currency: string | null
  balance: number | null
  counterparty: {
    name: string | null
    account: string | null
    bic: string | null
    address: string[] | null
  }
  description: string | null
  communication: string | null
  structured_communication: string | null
  // Every field of the row as it's written, in the order of `header`
  cells: string[]
}

export function parse(input: string | Uint8Array, options: Options): Table {
  let { columns } = options
  let rows = readRows(toText(input), options.delimiter)

  let names: string[] = []
  for (let value of Object.values(columns)) {
    // An optional column can be given as `undefined`, which `strict` allows
    if (value === undefined) continue
    if (typeof value === 'string') names.push(value)
    else if (Array.isArray(value)) names.push(...value)
    else names.push(value.credit, value.debit)
  }
  let headerAt = rows.findIndex((row) =>
    names.every((name) => row.cells.some((cell) => cell.trim() === name))
  )
  if (headerAt === -1) {
    throw new Error(
      `Expected a header with the columns ${names.map((name) => `"${name}"`).join(', ')}`
    )
  }
  let header = rows[headerAt].cells.map((cell) => cell.trim())
  let headerLine = rows[headerAt].line

  function indexOf(name: string) {
    let index = header.indexOf(name)
    if (header.indexOf(name, index + 1) !== -1) {
      throw new Error(`Expected one column "${name}", got several on line ${headerLine}`)
    }
    return index
  }

  function optional(name: string | undefined) {
    return name === undefined ? null : { name, index: indexOf(name) }
  }

  let column = {
    account: optional(columns.account),
    statement: optional(columns.statement),
    bank_reference: optional(columns.bank_reference),
    booking_date: optional(columns.booking_date)!,
    value_date: optional(columns.value_date),
    amount:
      typeof columns.amount === 'string'
        ? optional(columns.amount)!
        : { credit: optional(columns.amount.credit)!, debit: optional(columns.amount.debit)! },
    currency: optional(columns.currency),
    balance: optional(columns.balance),
    counterparty_name: optional(columns.counterparty_name),
    counterparty_account: optional(columns.counterparty_account),
    counterparty_bic: optional(columns.counterparty_bic),
    counterparty_address: columns.counterparty_address?.map((name) => optional(name)!) ?? null,
    description: optional(columns.description),
    communication: optional(columns.communication),
    structured_communication: optional(columns.structured_communication),
  }

  let transactions: Transaction[] = []
  for (let { line, cells } of rows.slice(headerAt + 1)) {
    // Exports end with, or separate their sections by, lines without any value
    if (cells.every((cell) => cell.trim() === '')) continue

    if (cells.length !== header.length) {
      throw new Error(`Expected ${header.length} fields, got ${cells.length} on line ${line}`)
    }

    function read<T>(
      column: { name: string; index: number } | null,
      parse: (value: string) => T
    ): T | null {
      if (column === null) return null
      let value = cells[column.index].trim()
      if (value === '') return null
      try {
        return parse(value)
      } catch (error) {
        throw new Error(`${(error as Error).message} in column "${column.name}" on line ${line}`, {
          cause: error,
        })
      }
    }

    function required<T>(column: { name: string; index: number }, parse: (value: string) => T) {
      let value = read(column, parse)
      if (value === null)
        throw new Error(`Expected a value in column "${column.name}" on line ${line}`)
      return value
    }

    let amount = (value: string) => parseDecimalAmount(value, { decimal: options.decimal })
    let date = (value: string) => parseDate(value, options.date)
    let text = (value: string) => value

    let signed: number
    if ('index' in column.amount) {
      signed = required(column.amount, amount)
    } else {
      let { credit, debit } = column.amount
      let inflow = read(credit, amount)
      let outflow = read(debit, amount)
      if ((inflow === null) === (outflow === null)) {
        throw new Error(
          `Expected an amount in either column "${credit.name}" or "${debit.name}", got ${inflow === null ? 'neither' : 'both'} on line ${line}`
        )
      }
      if (inflow !== null && inflow < 0) {
        throw new Error(`Expected a positive amount in column "${credit.name}" on line ${line}`)
      }
      // Banks write what goes out as a positive number in some exports and with a minus in others,
      // such as KBC's `debet`. It's money that went out either way. Not `-Math.abs(…)`, because that
      // results in `-0` when the debit is zero.
      signed = inflow ?? 0 - Math.abs(outflow!)
    }

    let address: string[] = []
    for (let line of column.counterparty_address ?? []) {
      let value = read(line, text)
      if (value !== null) address.push(value)
    }

    transactions.push({
      line,
      account: read(column.account, text),
      statement: read(column.statement, text),
      bank_reference: read(column.bank_reference, text),
      booking_date: required(column.booking_date, date),
      value_date: read(column.value_date, date),
      amount: signed,
      currency: read(column.currency, parseCurrency),
      balance: read(column.balance, amount),
      counterparty: {
        name: read(column.counterparty_name, text),
        account: read(column.counterparty_account, text),
        bic: read(column.counterparty_bic, text),
        address: address.length > 0 ? address : null,
      },
      description: read(column.description, text),
      communication: read(column.communication, text),
      structured_communication: read(column.structured_communication, text),
      cells,
    })
  }

  return {
    preamble: rows.slice(0, headerAt).map((row) => row.cells),
    header,
    transactions,
  }
}
