import { describe, expect, it } from 'vitest'
import { decode, guess, parse, type Options } from '.'

let options: Options = {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: { booking_date: 'Datum', amount: 'Bedrag' },
}

describe('parse', () => {
  it('reads every mapped column', () => {
    let csv = [
      'Rekening;Datum;Valuta;Bedrag;Munt;Saldo;Naam;IBAN;BIC;Straat;Gemeente;Info;Bericht;Ref;Nr;Uittreksel;OGM',
      'BE68539007547034;3/01/2026;02/01/2026;-1.234,5;EUR;10,00;Fluvius;BE71 0961 2345 6769;GKCCBEBB;Kerkstraat 1;1000 Brussel;DOMICILIERING;Factuur 12;R1;7;2026/1;+++090/9337/55493+++',
    ].join('\n')

    let { header, preamble, transactions } = parse(csv, {
      ...options,
      columns: {
        account: 'Rekening',
        booking_date: 'Datum',
        value_date: 'Valuta',
        amount: 'Bedrag',
        currency: 'Munt',
        balance: 'Saldo',
        counterparty_name: 'Naam',
        counterparty_account: 'IBAN',
        counterparty_bic: 'BIC',
        counterparty_address: ['Straat', 'Gemeente'],
        description: 'Info',
        communication: 'Bericht',
        bank_reference: 'Ref',
        statement: 'Uittreksel',
        structured_communication: 'OGM',
      },
    })

    expect(preamble).toEqual([])
    expect(header).toHaveLength(17)
    expect(transactions).toEqual([
      {
        line: 2,
        account: 'BE68539007547034',
        statement: '2026/1',
        bank_reference: 'R1',
        booking_date: '2026-01-03',
        value_date: '2026-01-02',
        amount: -1234500,
        currency: 'EUR',
        balance: 10000,
        counterparty: {
          name: 'Fluvius',
          account: 'BE71 0961 2345 6769',
          bic: 'GKCCBEBB',
          address: ['Kerkstraat 1', '1000 Brussel'],
        },
        description: 'DOMICILIERING',
        communication: 'Factuur 12',
        structured_communication: '+++090/9337/55493+++',
        cells: csv.split('\n')[1].split(';'),
      },
    ])
  })

  it('reads quoted fields with delimiters, quotes and line breaks', () => {
    let csv =
      'Datum,Bedrag,Info\r\n"01/02/2026","1,50","Say ""hi"",\r\nthen leave"\r\n02/02/2026,2,\r\n'

    let { transactions } = parse(csv, { ...options, delimiter: ',' })

    expect(transactions.map(({ line, cells }) => ({ line, cells }))).toEqual([
      { line: 2, cells: ['01/02/2026', '1,50', 'Say "hi",\r\nthen leave'] },
      { line: 4, cells: ['02/02/2026', '2', ''] },
    ])
  })

  it('finds the header below the lines a bank writes above it', () => {
    let csv = 'Laatste saldo;1.234,56 EUR\n;\nDatum;Bedrag\n01/02/2026;1\n'

    let { preamble, transactions } = parse(csv, options)

    expect(preamble).toEqual([
      ['Laatste saldo', '1.234,56 EUR'],
      ['', ''],
    ])
    expect(transactions[0].line).toBe(4)
  })

  it('skips rows without any value', () => {
    let csv = 'Datum;Bedrag\n\n;\n01/02/2026;1\n ; \n'

    expect(parse(csv, options).transactions.map((row) => row.line)).toEqual([4])
  })

  it('treats credit as money in and debit as money out, with or without a minus', () => {
    let csv = 'Datum;credit;debet\n01/02/2026;5,00;\n01/02/2026;;-8,45\n01/02/2026;;8,45\n'

    let { transactions } = parse(csv, {
      ...options,
      columns: { booking_date: 'Datum', amount: { credit: 'credit', debit: 'debet' } },
    })

    expect(transactions.map((row) => row.amount)).toEqual([5000, -8450, -8450])
  })

  it('reads UTF-8, with or without a byte order mark, and Windows-1252', () => {
    let utf8 = new TextEncoder().encode('Datum;Bedrag;Naam\n01/02/2026;1;Café €\n')
    let bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])
    // `Café €` in Windows-1252
    let windows1252 = new Uint8Array([
      ...new TextEncoder().encode('Datum;Bedrag;Naam\n01/02/2026;1;Caf'),
      0xe9,
      0x20,
      0x80,
      0x0a,
    ])

    for (let bytes of [utf8, bom, windows1252]) {
      let { header, transactions } = parse(bytes, options)
      expect(header[0]).toBe('Datum')
      expect(transactions[0].cells[2]).toBe('Café €')
    }
    expect(decode(new Uint8Array([0x93, 0x41, 0x94]))).toBe('“A”')
  })

  it.each([
    [
      'Datum;Bedrag\n01/02/2026;1,234,5\n',
      'Expected an amount, got "1,234,5" in column "Bedrag" on line 2',
    ],
    [
      'Datum;Bedrag\n30/02/2026;1\n',
      'Expected a date like DD/MM/YYYY, got "30/02/2026" in column "Datum" on line 2',
    ],
    ['Datum;Bedrag\n;1\n', 'Expected a value in column "Datum" on line 2'],
    ['Datum;Bedrag\n01/02/2026;1;\n', 'Expected 2 fields, got 3 on line 2'],
    [
      'Datum;Bedrag\n01/02/2026;"1\n',
      'Expected a closing quote for the field that starts on line 2',
    ],
    ['Datum;Bedrag\n01/02/2026;1"\n', 'Expected no quotes in a field without quotes on line 2'],
    [
      'Datum;Bedrag\n01/02/2026;"1"2\n',
      'Expected a delimiter or the end of the line after a quoted field, got "2" on line 2',
    ],
    ['Datum;Bedrag\r01/02/2026;1\n', 'Expected a line feed after a carriage return on line 1'],
    ['Date;Bedrag\n01/02/2026;1\n', 'Expected a header with the columns "Datum", "Bedrag"'],
    ['Datum;Bedrag;Datum\n', 'Expected one column "Datum", got several on line 1'],
  ])('throws on %j', (csv, message) => {
    expect(() => parse(csv, options)).toThrow(new Error(message))
  })

  it('throws on a currency that is not 3 uppercase letters', () => {
    let columns = { booking_date: 'Datum', amount: 'Bedrag', currency: 'Munt' }

    for (let currency of ['EUR', 'eur', 'EU', 'EURO', '€']) {
      let read = () =>
        parse(`Datum;Bedrag;Munt\n01/02/2026;1;${currency}\n`, { ...options, columns })
      if (currency === 'EUR') expect(read().transactions[0].currency).toBe('EUR')
      else
        expect(read).toThrow(
          `Expected an ISO 4217 currency code, got "${currency}" in column "Munt" on line 2`
        )
    }
  })

  it('throws when a row has both a credit and a debit, or neither', () => {
    let columns = { booking_date: 'Datum', amount: { credit: 'In', debit: 'Out' } }

    expect(() => parse('Datum;In;Out\n01/02/2026;1;1\n', { ...options, columns })).toThrow(
      'Expected an amount in either column "In" or "Out", got both on line 2'
    )
    expect(() => parse('Datum;In;Out;X\n01/02/2026;;;x\n', { ...options, columns })).toThrow(
      'Expected an amount in either column "In" or "Out", got neither on line 2'
    )
    expect(() => parse('Datum;In;Out\n01/02/2026;-1;\n', { ...options, columns })).toThrow(
      'Expected a positive amount in column "In" on line 2'
    )
  })
})

describe('guess', () => {
  it('reads the columns of an export it has no preset for', () => {
    let csv = [
      'Rekening;Boekingsdatum;Valutadatum;Bedrag;Saldo;Munt;Tegenpartij;Naam van de tegenpartij;Straat en nummer;Postcode en gemeente;Mededeling',
      'BE68539007547034;13/01/2026;12/01/2026;-45,30;100,00;EUR;BE71096123456769;Supermarkt;Markt 1;9000 Gent;Boodschappen',
      'BE68539007547034;14/01/2026;14/01/2026;1.200,00;1.300,00;EUR;BE62510007547061;Werkgever NV;;;Loon',
    ].join('\r\n')

    expect(guess(csv)).toEqual({
      options: {
        delimiter: ';',
        decimal: ',',
        date: { order: 'DMY', separator: '/' },
        columns: {
          account: 'Rekening',
          booking_date: 'Boekingsdatum',
          value_date: 'Valutadatum',
          amount: 'Bedrag',
          balance: 'Saldo',
          currency: 'Munt',
          counterparty_name: 'Naam van de tegenpartij',
          counterparty_account: 'Tegenpartij',
          counterparty_address: ['Straat en nummer', 'Postcode en gemeente'],
          communication: 'Mededeling',
        },
      },
      assumed: [],
    })
  })

  it('reads the columns from their values when the names are unknown', () => {
    let csv = [
      'When,What,Nr,Received,Spent,Left',
      '2026-01-13,Coffee shop,000123456789012,,-3.50,96.50',
      '2026-01-14,Salary,000123456789013,"1,200.00",,"1,296.50"',
    ].join('\n')

    expect(guess(csv)).toEqual({
      options: {
        delimiter: ',',
        decimal: '.',
        date: { order: 'YMD', separator: '-' },
        columns: {
          booking_date: 'When',
          amount: { credit: 'Received', debit: 'Spent' },
          description: 'What',
        },
      },
      assumed: [],
    })
  })

  it('finds the header below more lines than the table has', () => {
    let csv = [
      'Boekingsdatum vanaf;01/01/2026',
      'Boekingsdatum tot en met;31/01/2026',
      'Laatste saldo;1.234,56 EUR',
      ';',
      'Rekening;Boekingsdatum;Bedrag;Devies',
      'BE68539007547034;28/01/2026;-8,40;EUR',
      'BE68539007547034;27/01/2026;-1.120,00;EUR',
    ].join('\r\n')

    expect(guess(csv).options.columns).toEqual({
      account: 'Rekening',
      booking_date: 'Boekingsdatum',
      amount: 'Bedrag',
      currency: 'Devies',
    })
  })

  it('reads a name as what it says only when its values fit', () => {
    let csv = [
      'Datum;Bedrag in EUR;Tegenpartij;Saldo',
      '13/01/2026;-12,40;BE12AB;1.234.567',
      '14/01/2026;2.650,00;BE34CD;1.237.217',
    ].join('\n')

    expect(guess(csv).options.columns).toEqual({
      booking_date: 'Datum',
      amount: 'Bedrag in EUR',
      counterparty_name: 'Tegenpartij',
      balance: 'Saldo',
    })
  })

  it('reads several thousands separators as such', () => {
    let csv = 'Datum;Bedrag\n13/01/2026;-12\n14/01/2026;1.234.567\n'

    expect(guess(csv)).toMatchObject({ options: { decimal: ',' }, assumed: [] })
  })

  it('says which settings no value settled', () => {
    let csv = 'Datum;Bedrag\n01/02/2026;-12\n03/04/2026;1.500\n'

    expect(guess(csv)).toMatchObject({
      options: { decimal: ',', date: { order: 'DMY', separator: '/' } },
      assumed: ['date', 'decimal'],
    })
  })

  it.each([
    [
      'Datum;Bedrag\n01/02/2026;1\n'.replaceAll(';', ''),
      'Expected a CSV file with at least two columns',
    ],
    ['01/02/2026;1,00\n02/02/2026;2,00\n', 'Expected a header with column names on line 1'],
    [
      'Wanneer;Wat\nmorgen;koffie\n',
      'Expected a column with dates, got "Wanneer", "Wat" on line 1',
    ],
    [
      'Datum;Wat\n01/02/2026;koffie\n',
      'Expected a column with amounts, got "Datum", "Wat" on line 1',
    ],
  ])('throws on %j', (csv, message) => {
    expect(() => guess(csv)).toThrow(new Error(message))
  })
})
