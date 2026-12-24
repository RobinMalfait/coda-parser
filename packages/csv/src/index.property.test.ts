import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { decode, guess, parse, toStatements, type Columns, type DateFormat, type Options } from '.'

// Writes a file the way RFC 4180 describes it, independent of the reader: a field that holds the
// delimiter, a quote or a line break is quoted, and a quote inside it doubled. Other fields are
// quoted at random, as some tools quote every field.
function write(rows: string[][], delimiter: string, quoteAll: boolean[], newline: string) {
  let lines = rows.map((row, y) =>
    row
      .map((cell, x) => {
        let quote =
          quoteAll[(y + x) % quoteAll.length] ||
          (row.length === 1 && cell === '') ||
          cell.includes(delimiter) ||
          /["\r\n]/.test(cell)
        return quote ? `"${cell.replaceAll('"', '""')}"` : cell
      })
      .join(delimiter)
  )
  return lines.join(newline) + newline
}

// The 1-based line each row starts on, counted from what was written. In a file of CR lines, a CR,
// an LF and a CRLF in a quoted field each start a line, and in the others only an LF does.
function startLines(text: string, newline: string, rows: number) {
  let lines = [1]
  let line = 1
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    let char = text[i]
    if (char === '"') quoted = !quoted
    let isBreak =
      newline === '\r' ? char === '\n' || (char === '\r' && text[i + 1] !== '\n') : char === '\n'
    if (isBreak) {
      line++
      if (!quoted) lines.push(line)
    }
  }
  return lines.slice(0, rows)
}

let delimiter = fc.constantFrom<Options['delimiter']>(';', ',', '\t', '|')
let newline = fc.constantFrom('\n', '\r\n', '\r')

let date = fc
  .date({ min: new Date('1000-01-01'), max: new Date('9999-12-31'), noInvalidDate: true })
  .map((value) => ({
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    iso: value.toISOString().slice(0, 10),
  }))

let dateFormat = fc.record<DateFormat>({
  order: fc.constantFrom('DMY', 'MDY', 'YMD'),
  separator: fc.constantFrom('/', '.', '-'),
})

function formatDate(
  { year, month, day }: { year: number; month: number; day: number },
  { order, separator }: DateFormat,
  pad: boolean
) {
  let fields = {
    D: pad ? `${day}`.padStart(2, '0') : `${day}`,
    M: pad ? `${month}`.padStart(2, '0') : `${month}`,
    Y: `${year}`,
  }
  return [...order].map((field) => fields[field as 'D' | 'M' | 'Y']).join(separator)
}

// Thousandths, written with a decimal mark and an optional thousands separator
let amount = fc.integer({ min: -(10 ** 12), max: 10 ** 12 })

function formatAmount(thousandths: number, decimal: ',' | '.', group: string, plus: boolean) {
  let sign = thousandths < 0 ? '-' : plus ? '+' : ''
  let digits = `${Math.abs(thousandths)}`.padStart(4, '0')
  let whole = digits.slice(0, -3)
  let fraction = digits.slice(-3).replace(/0$/, '')
  let grouped = ''
  for (let i = whole.length; i > 0; i -= 3) {
    grouped = whole.slice(Math.max(0, i - 3), i) + (grouped === '' ? '' : group + grouped)
  }
  return `${sign}${grouped}${fraction === '' ? '' : decimal + fraction}`
}

it('reads back every field that was written, on the line it starts on', () => {
  fc.assert(
    fc.property(
      delimiter,
      newline,
      fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
      fc.array(fc.array(fc.string({ unit: 'grapheme', maxLength: 8 }), { maxLength: 4 }), {
        maxLength: 10,
      }),
      fc.boolean(),
      (delimiter, newline, quoteAll, extra, bom) => {
        let width = Math.max(0, ...extra.map((row) => row.length))
        let header = ['Datum', 'Bedrag', ...Array.from({ length: width }, (_, i) => `Column ${i}`)]
        let rows = extra.map((row) => [
          '01/02/2026',
          '1',
          ...Array.from({ length: width }, (_, i) => row[i] ?? ''),
        ])
        let text = write([header, ...rows], delimiter, quoteAll, newline)

        let table = parse((bom ? '﻿' : '') + text, {
          delimiter,
          decimal: ',',
          date: { order: 'DMY', separator: '/' },
          columns: { booking_date: 'Datum', amount: 'Bedrag' },
        })

        expect(table.header).toEqual(header)
        expect(table.transactions.map((row) => row.cells)).toEqual(rows)
        expect(table.transactions.map((row) => row.line)).toEqual(
          startLines(text, newline, rows.length + 1).slice(1)
        )
      }
    )
  )
})

it('reads every amount and date as it was written', () => {
  fc.assert(
    fc.property(
      fc.constantFrom<',' | '.'>(',', '.'),
      fc.constantFrom('', 'other', ' ', ' ', ' '),
      dateFormat,
      fc.array(
        fc.record({ booking: date, value: date, amount, balance: amount, plus: fc.boolean() }),
        { minLength: 1, maxLength: 10 }
      ),
      fc.boolean(),
      (decimal, group, format, transactions, pad) => {
        let thousands = group === 'other' ? (decimal === ',' ? '.' : ',') : group
        let rows = transactions.map((transaction) => [
          formatDate(transaction.booking, format, pad),
          formatDate(transaction.value, format, !pad),
          formatAmount(transaction.amount, decimal, thousands, transaction.plus),
          formatAmount(transaction.balance, decimal, thousands, false),
        ])
        let text = write([['Date', 'Value', 'Amount', 'Balance'], ...rows], ';', [false], '\n')

        let table = parse(text, {
          delimiter: ';',
          decimal,
          date: format,
          columns: {
            booking_date: 'Date',
            value_date: 'Value',
            amount: 'Amount',
            balance: 'Balance',
          },
        })

        expect(
          table.transactions.map(({ booking_date, value_date, amount, balance }) => ({
            booking_date,
            value_date,
            amount,
            balance,
          }))
        ).toEqual(
          transactions.map(({ booking, value, amount, balance }) => ({
            booking_date: booking.iso,
            value_date: value.iso,
            amount,
            balance,
          }))
        )
      }
    )
  )
})

it('reads valid UTF-8 as UTF-8, and anything else as Windows-1252', () => {
  let utf8 = new TextDecoder('utf-8', { fatal: true })
  let windows1252 = new TextDecoder('windows-1252')

  fc.assert(
    fc.property(
      fc.oneof(
        fc.uint8Array({ maxLength: 50 }),
        fc.string({ unit: 'grapheme' }).map((text) => new TextEncoder().encode(text))
      ),
      (bytes) => {
        let expected: string
        try {
          expected = utf8.decode(bytes)
        } catch {
          expected = windows1252.decode(bytes)
        }
        if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
          return
        }
        if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) {
          expect(() => decode(bytes)).toThrow('UTF-16')
          return
        }
        expect(decode(bytes)).toBe(expected)
      }
    )
  )
})

// The names banks give their columns, from the exports of Belgian banks and a few others
let NAMES = {
  booking_date: ['Datum', 'Boekingsdatum', 'Uitvoeringsdatum', 'Date', 'Buchungstag'],
  value_date: ['Valutadatum', 'Date valeur', 'Value date', 'Wertstellung'],
  amount: ['Bedrag', 'Montant', 'Amount', 'Betrag'],
  pair: [
    ['credit', 'debet'],
    ['Crédit', 'Débit'],
    ['Money in', 'Money out'],
    ['Haben', 'Soll'],
  ],
  currency: ['Munt', 'Devies', 'Devise', 'Currency', 'Währung'],
  balance: ['Saldo', 'Solde', 'Balance', 'Kontostand'],
  counterparty_name: [
    'Naam tegenpartij',
    'Naam van de tegenpartij',
    'Contrepartie',
    'CounterpartyName',
    'Empfänger',
  ],
  counterparty_account: [
    'Rekening tegenpartij',
    'Compte contrepartie',
    'CounterpartyAccount',
    'Gegenkonto',
  ],
  communication: ['Mededeling', 'Vrije mededeling', 'Communication', 'Bericht', 'Verwendungszweck'],
  description: ['Omschrijving', 'Description', 'Libellé', 'Details'],
}

let words = fc
  .array(fc.stringMatching(/^[A-Z][a-z]{2,8}$/), { minLength: 1, maxLength: 4 })
  .map((words) => words.join(' '))
let iban = fc.stringMatching(/^BE\d{14}$/)

it('guesses the columns that were written, whatever their order and language', () => {
  fc.assert(
    fc.property(
      fc.record({
        delimiter,
        decimal: fc.constantFrom<',' | '.'>(',', '.'),
        date: dateFormat,
        names: fc.record({
          booking_date: fc.constantFrom(...NAMES.booking_date),
          value_date: fc.option(fc.constantFrom(...NAMES.value_date)),
          amount: fc.oneof(fc.constantFrom(...NAMES.amount), fc.constantFrom(...NAMES.pair)),
          currency: fc.option(fc.constantFrom(...NAMES.currency)),
          balance: fc.option(fc.constantFrom(...NAMES.balance)),
          counterparty_name: fc.option(fc.constantFrom(...NAMES.counterparty_name)),
          counterparty_account: fc.option(fc.constantFrom(...NAMES.counterparty_account)),
          communication: fc.option(fc.constantFrom(...NAMES.communication)),
          description: fc.option(fc.constantFrom(...NAMES.description)),
        }),
        order: fc.array(fc.nat(), { minLength: 12, maxLength: 12 }),
      }),
      fc.array(
        fc.record({
          booking: date,
          value: date,
          // Cents, written with 2 decimals, so the decimal mark shows
          amount: fc.integer({ min: -(10 ** 9), max: 10 ** 9 }).map((cents) => cents * 10),
          balance: fc.integer({ min: -(10 ** 9), max: 10 ** 9 }).map((cents) => cents * 10),
          currency: fc.constantFrom('EUR', 'USD'),
          counterparty_name: words,
          counterparty_account: iban,
          communication: words,
          description: words,
        }),
        { minLength: 1, maxLength: 10 }
      ),
      (layout, transactions) => {
        // A day after the 12th settles the order of the day and the month
        transactions[0].booking = { year: 2026, month: 1, day: 13, iso: '2026-01-13' }
        transactions[0].value = { year: 2026, month: 1, day: 14, iso: '2026-01-14' }

        let { names } = layout
        let columns: [string, (transaction: (typeof transactions)[number]) => string][] = []
        let money = (thousandths: number) => formatAmount(thousandths, layout.decimal, '', false)
        columns.push([names.booking_date, (row) => formatDate(row.booking, layout.date, true)])
        if (names.value_date) {
          columns.push([names.value_date, (row) => formatDate(row.value, layout.date, true)])
        }
        if (typeof names.amount === 'string') {
          columns.push([names.amount, (row) => money(row.amount)])
        } else {
          let [credit, debit] = names.amount
          columns.push([credit, (row) => (row.amount >= 0 ? money(row.amount) : '')])
          columns.push([debit, (row) => (row.amount < 0 ? money(row.amount) : '')])
        }
        for (let role of [
          'currency',
          'counterparty_name',
          'counterparty_account',
          'communication',
          'description',
        ] as const) {
          let name = names[role]
          if (name) columns.push([name, (row) => row[role]])
        }
        if (names.balance) columns.push([names.balance, (row) => money(row.balance)])

        // Shuffled by the generated order
        let shuffled = columns
          .map((column, i) => ({ column, key: layout.order[i] }))
          .sort((a, b) => a.key - b.key)
          .map(({ column }) => column)

        let text = write(
          [
            shuffled.map(([name]) => name),
            ...transactions.map((row) => shuffled.map(([, cell]) => cell(row))),
          ],
          layout.delimiter,
          [false],
          '\r\n'
        )

        let guessed = guess(text)

        let expected: Columns = {
          booking_date: names.booking_date,
          amount:
            typeof names.amount === 'string'
              ? names.amount
              : { credit: names.amount[0], debit: names.amount[1] },
        }
        for (let role of [
          'value_date',
          'currency',
          'balance',
          'counterparty_name',
          'counterparty_account',
          'communication',
          'description',
        ] as const) {
          let name = names[role]
          if (name) expected[role] = name
        }
        // Without a column named like one, the longest text describes the transaction
        if (!names.description) {
          delete guessed.options.columns.description
        }

        expect(guessed).toEqual({
          options: {
            delimiter: layout.delimiter,
            decimal: layout.decimal,
            date: layout.date,
            columns: expected,
          },
          assumed: [],
        })

        let table = parse(text, guessed.options)
        expect(table.transactions.map((row) => row.amount)).toEqual(
          transactions.map((row) => row.amount)
        )
        expect(table.transactions.map((row) => row.booking_date)).toEqual(
          transactions.map((row) => row.booking.iso)
        )
      }
    )
  )
})

let options: Options = {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: { booking_date: 'Datum', amount: { credit: 'In', debit: 'Out' }, balance: 'Saldo' },
}

// Fails loudly: our own error, with where it went wrong, and never a TypeError
function expectOwnError(read: () => unknown) {
  try {
    read()
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).constructor).toBe(Error)
    expect((error as Error).message).toMatch(/^Expected /)
  }
}

it('either parses random input or throws an error that says what it expected', () => {
  let cell = fc.oneof(
    fc.string({ unit: 'grapheme', maxLength: 6 }),
    fc.constantFrom(
      '',
      '"',
      ';',
      '\n',
      '\r',
      '01/02/2026',
      '31/02/2026',
      '-1,50',
      '1.234,5',
      'Datum',
      'In',
      'Out',
      'Saldo'
    )
  )
  fc.assert(
    fc.property(fc.array(cell, { maxLength: 40 }), (cells) => {
      let text = cells.join('')
      expectOwnError(() => parse(text, options))
      expectOwnError(() => guess(text))
    })
  )
})

it('either parses a valid file with one character changed or throws an error that says what it expected', () => {
  let valid = 'Datum;In;Out;Saldo\n01/02/2026;1,50;;10,00\n02/02/2026;;"-2,00";8,00\n'
  fc.assert(
    fc.property(
      fc.nat({ max: valid.length - 1 }),
      fc.string({ unit: 'grapheme', minLength: 0, maxLength: 1 }),
      (at, replacement) => {
        let text = valid.slice(0, at) + replacement + valid.slice(at + 1)
        expectOwnError(() => parse(text, options))
        expectOwnError(() => guess(text))
      }
    )
  )
})

// Belgian account numbers: a bank code and an account, followed by 2 check digits that are the first
// 10 digits modulo 97, or 97 when that's 0. The IBAN's own check digits make the whole number,
// with `BE` as 1114 and moved to the end, leave 1 when divided by 97.
let belgianIban = fc.nat({ max: 10 ** 10 - 1 }).map((value) => {
  let ten = `${value}`.padStart(10, '0')
  let bban = ten + `${value % 97 || 97}`.padStart(2, '0')
  let check = 98n - (BigInt(`${bban}111400`) % 97n)
  return `BE${`${check}`.padStart(2, '0')}${bban}`
})

it('maps every row once, in order, to the statement of its account', () => {
  fc.assert(
    fc.property(
      fc.array(belgianIban, { minLength: 1, maxLength: 3 }),
      fc.array(fc.record({ account: fc.nat(), amount, spaced: fc.boolean() }), { maxLength: 20 }),
      (accounts, rows) => {
        let written = rows.map((row) => {
          let iban = accounts[row.account % accounts.length]
          return {
            iban,
            number: row.spaced ? iban.replace(/(.{4})/g, '$1 ').trim() : iban,
            amount: row.amount,
          }
        })
        let text = write(
          [
            ['Rekening', 'Datum', 'Bedrag'],
            ...written.map((row) => [
              row.number,
              '01/02/2026',
              formatAmount(row.amount, ',', '', false),
            ]),
          ],
          ';',
          [false],
          '\n'
        )
        let table = parse(text, {
          delimiter: ';',
          decimal: ',',
          date: { order: 'DMY', separator: '/' },
          columns: { account: 'Rekening', booking_date: 'Datum', amount: 'Bedrag' },
        })

        let statements = toStatements(table, { currency: 'EUR' })

        // Rows of the same account written in two ways are one statement, with the number as its
        // first row writes it
        let ibans = [...new Set(written.map((row) => row.iban))]
        expect(statements.map((statement) => statement.account.iban)).toEqual(ibans)
        for (let statement of statements) {
          let expected = written.filter((row) => row.iban === statement.account.iban)
          expect(statement.account.number).toBe(expected[0].number)
          expect(statement.transactions.map((transaction) => transaction.amount)).toEqual(
            expected.map((row) => row.amount)
          )
        }
        expect(statements.flatMap((statement) => statement.transactions).length).toBe(rows.length)
      }
    )
  )
})
