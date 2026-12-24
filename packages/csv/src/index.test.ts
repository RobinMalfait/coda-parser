import { describe, expect, it } from 'vitest'
import { decode, guess, parse, toStatements, type Options } from '.'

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

  it('reads lines that end with a carriage return alone', () => {
    let csv = 'Datum;Bedrag;Info\r01/02/2026;1,50;"Say\rhi"\r02/02/2026;2;\r'

    let { transactions } = parse(csv, options)

    expect(transactions.map(({ line, cells }) => ({ line, cells }))).toEqual([
      { line: 2, cells: ['01/02/2026', '1,50', 'Say\rhi'] },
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

  it('reads a zero debit as 0, not -0', () => {
    let { transactions } = parse('Datum;credit;debet\n01/02/2026;;0,00\n', {
      ...options,
      columns: { booking_date: 'Datum', amount: { credit: 'credit', debit: 'debet' } },
    })

    expect(Object.is(transactions[0].amount, 0)).toBe(true)
  })

  it('leaves out an optional column given as undefined', () => {
    let { transactions } = parse('Datum;Bedrag\n01/02/2026;1\n', {
      ...options,
      columns: { booking_date: 'Datum', amount: 'Bedrag', currency: undefined },
    })

    expect(transactions[0]).toMatchObject({ amount: 1000, currency: null })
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
    // The WHATWG Encoding Standard's index-windows-1252: the 5 unassigned bytes stay the C1 control
    // characters of the same value
    expect(decode(new Uint8Array([0x81, 0x8a, 0x8d, 0x8f, 0x90, 0x9d, 0x9f, 0xff]))).toBe(
      '\u0081\u0160\u008d\u008f\u0090\u009d\u0178\u00ff'
    )
  })

  it('decodes 20 MB of Windows-1252 in well under a second', () => {
    // `Café` and a line break, over and over: one character per byte took 2.6 s
    let bytes = new Uint8Array(20_000_000)
    for (let i = 0; i < bytes.length; i += 5) bytes.set([0x43, 0x61, 0x66, 0xe9, 0x0a], i)

    let start = performance.now()
    let text = decode(bytes)
    let elapsed = performance.now() - start

    expect(text.slice(0, 5)).toBe('Café\n')
    expect(text).toHaveLength(bytes.length)
    expect(elapsed).toBeLessThan(1000)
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
    [
      'Datum;Bedrag\n01/02/2026;1\r02/02/2026;1\n',
      'Expected a line feed after a carriage return on line 2',
    ],
    [
      'Datum;Bedrag\r01/02/2026;1\r\n',
      'Expected a carriage return without a line feed to end line 2, like the lines before it',
    ],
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

    // The error quotes at most 40 characters of what's in the file
    expect(() =>
      parse(`Datum;Bedrag;Munt\n01/02/2026;1;${'Jan Peeters '.repeat(10)}\n`, {
        ...options,
        columns,
      })
    ).toThrow(
      new Error(
        `Expected an ISO 4217 currency code, got "${'Jan Peeters '.repeat(4).slice(0, 40)}…" in column "Munt" on line 2`
      )
    )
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

  it('reads the decimal mark from the columns that hold money only', () => {
    // `1.500` could be either, which a reference or a date with points doesn't settle
    for (let reference of ['ABC', '12.34', '01.02.26']) {
      let csv = `Datum;Bedrag;Referentie\n24/12/2026;1.500;${reference}\n`
      let { options, assumed } = guess(csv)

      expect(options).toMatchObject({ decimal: ',', columns: { amount: 'Bedrag' } })
      expect(assumed).toEqual(['decimal'])
      expect(parse(csv, options).transactions[0].amount).toBe(1_500_000)
    }

    // A column it doesn't know the name of can hold money, but `01.02.26` isn't an amount
    let csv = 'Datum;Bedrag;Kenmerk\n13/02/2026;12.50;01.02.26\n14/02/2026;-3.10;03.04.26\n'
    let { options } = guess(csv)
    expect(options).toMatchObject({ decimal: '.', columns: { amount: 'Bedrag' } })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([12_500, -3_100])
  })

  it('leaves out the columns whose name another one has, which parse can not refer to', () => {
    let csv = 'Datum;Bedrag;Omschrijving;Omschrijving\n24/12/2026;1,00;Koffie;Thee\n'
    let { options } = guess(csv)

    expect(options.columns).toEqual({ booking_date: 'Datum', amount: 'Bedrag' })
    expect(parse(csv, options).transactions[0].amount).toBe(1000)
  })

  it('reads the dates and the amount from columns that fill every row, which parse requires', () => {
    // Both columns named `Datum` are left out, and so are the columns that miss a date or an amount
    let csv =
      'Datum;Datum;Valuta;Wanneer;X;Y\n13/01/2026;13/01/2026;;13/01/2026;-1,50;-2,50\n14/01/2026;14/01/2026;14/01/2026;14/01/2026;;-3,50\n'
    let { options } = guess(csv)

    expect(options.columns).toMatchObject({ booking_date: 'Wanneer', amount: 'Y' })
    expect(parse(csv, options).transactions.map((row) => row.amount)).toEqual([-2500, -3500])
  })

  it('reads a file with tens of thousands of columns in well under a second', () => {
    // A file of 2 rows, 40,000 columns of text, took 6.5 s
    let text = (value: (i: number) => string) =>
      Array.from({ length: 40_000 }, (_, i) => value(i)).join(';')
    let csv = `Datum;Bedrag;${text((i) => `c${i}`)}\n24/12/2026;1,00;${text(() => 'x')}\n`

    let start = performance.now()
    let { options } = guess(csv)
    let elapsed = performance.now() - start

    expect(options.columns).toMatchObject({ booking_date: 'Datum', amount: 'Bedrag' })
    expect(elapsed).toBeLessThan(1000)
  })

  it('finds the credit and debit columns among thousands of amounts in well under a second', () => {
    // 6,000 columns of amounts took 5.2 s, comparing every pair of them
    let names = Array.from({ length: 6_000 }, (_, i) => `c${i}`)
    let amounts = Array.from({ length: 6_000 }, (_, i) => `${i},50`)
    let csv = `Datum;${names.join(';')};X;Y\n24/12/2026;${amounts.join(';')};1,00;\n25/12/2026;${amounts.join(';')};;2,00\n`

    let start = performance.now()
    let { options } = guess(csv)
    let elapsed = performance.now() - start

    expect(options.columns.amount).toEqual({ credit: 'Y', debit: 'X' })
    expect(elapsed).toBeLessThan(1000)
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
      'Expected a column with dates in the header on line 1, which has 2 columns',
    ],
    [
      'Datum;Wat\n01/02/2026;koffie\n',
      'Expected a column with amounts in the header on line 1, which has 2 columns',
    ],
    [
      'Datum van de verrichting zoals de bank ze boekte;Valutadatum;Bedrag\n13/01/2026;2026-01-14;1\n',
      'Expected the columns "Datum van de verrichting zoals de bank z…" and "Valutadatum" to have dates in the same format',
    ],
    // The header is a guess, so a row of payments without one isn't quoted
    [
      '20261224;12,50;Jan Peeters\n20261225;-3,00;Piet Janssens\n',
      'Expected a column with dates in the header on line 1, which has 3 columns',
    ],
  ])('throws on %j', (csv, message) => {
    expect(() => guess(csv)).toThrow(new Error(message))
  })
})

describe('toStatements', () => {
  let columns = {
    account: 'Rekening',
    booking_date: 'Datum',
    value_date: 'Valuta',
    amount: 'Bedrag',
    currency: 'Munt',
    counterparty_name: 'Naam',
    counterparty_account: 'Tegenrekening',
    counterparty_bic: 'BIC',
    counterparty_address: ['Straat', 'Gemeente'],
    communication: 'Bericht',
    structured_communication: 'OGM',
    bank_reference: 'Ref',
  }
  let header =
    'Rekening;Datum;Valuta;Bedrag;Munt;Naam;Tegenrekening;BIC;Straat;Gemeente;Bericht;OGM;Ref'

  it('maps each row to a transaction of its account', () => {
    let table = parse(
      [
        header,
        'BE68 5390 0754 7034;03/01/2026;02/01/2026;-1.120,00;EUR;Fluvius;BE71 0961 2345 6769;GKCCBEBB;Kerkstraat 1;1000 Brussel;;+++090/9337/55493+++;R1',
        'BE68 5390 0754 7034;04/01/2026;;12,50;EUR;;;;;;Factuur 12;;',
        '378-1568321-22;05/01/2026;;-3,00;EUR;Winkel;378-0000000-00;;;;+++090/9337/55493+++;;',
      ].join('\n'),
      { ...options, columns }
    )

    let statements = toStatements(table)

    expect(
      statements.map(({ account, transactions }) => ({ account, count: transactions.length }))
    ).toEqual([
      {
        account: {
          number: 'BE68 5390 0754 7034',
          iban: 'BE68539007547034',
          bic: null,
          currency: 'EUR',
        },
        count: 2,
      },
      { account: { number: '378-1568321-22', iban: null, bic: null, currency: 'EUR' }, count: 1 },
    ])
    expect(statements[0]).toMatchObject({
      sequence: null,
      created_at: null,
      opening_balance: null,
      closing_balance: null,
      source: table,
    })
    expect(statements[0].transactions[0]).toEqual({
      amount: -1120000,
      currency: 'EUR',
      status: 'booked',
      booking_date: '2026-01-03',
      value_date: '2026-01-02',
      bank_reference: 'R1',
      end_to_end_id: null,
      mandate_id: null,
      creditor_id: null,
      code: { iso: null, proprietary: null },
      purpose: null,
      category_purpose: null,
      return: null,
      instructed_amount: null,
      counterparty: {
        name: 'Fluvius',
        account: {
          number: 'BE71 0961 2345 6769',
          iban: 'BE71096123456769',
          bic: 'GKCCBEBB',
          currency: null,
        },
        address: { lines: ['Kerkstraat 1', '1000 Brussel'], country: null },
        ultimate: null,
      },
      communication: { type: 'structured', scheme: 'BE', reference: '090933755493' },
      details: [],
      source: table.transactions[0],
    })
    expect(statements[0].transactions[1]).toMatchObject({
      counterparty: { name: null, account: null, address: null },
      communication: { type: 'unstructured', value: 'Factuur 12' },
    })
    // A structured communication in the column of the free one, as Belfius writes it
    expect(statements[1].transactions[0].communication).toEqual({
      type: 'structured',
      scheme: 'BE',
      reference: '090933755493',
    })
  })

  it('reads a creditor reference, and a row without a communication', () => {
    let table = parse(
      'Datum;Bedrag;Bericht\n01/02/2026;1;RF18 5390 0754 7034\n02/02/2026;2;\n03/02/2026;3;RF19 5390 0754 7034\n',
      { ...options, columns: { booking_date: 'Datum', amount: 'Bedrag', communication: 'Bericht' } }
    )

    expect(
      toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })[0].transactions.map(
        (transaction) => transaction.communication
      )
    ).toEqual([
      { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' },
      null,
      // The check digits are wrong, so it's no creditor reference
      { type: 'unstructured', value: 'RF19 5390 0754 7034' },
    ])
  })

  it('reads a structured communication only where it can not be a free one by chance', () => {
    let table = parse(
      [
        'Datum;Bedrag;OGM;Bericht',
        // 12 digits that pass modulo 97 in the column for structured communications
        '01/02/2026;1;090933755493;',
        // No scheme reads it, so it's unknown, as CAMT and CODA map it
        '02/02/2026;2;+++090/9337/55494+++;',
        // In the free column, only written as a structured communication
        '03/02/2026;3;;090933755493',
        '04/02/2026;4;;***090/9337/55493***',
      ].join('\n'),
      {
        ...options,
        columns: {
          booking_date: 'Datum',
          amount: 'Bedrag',
          structured_communication: 'OGM',
          communication: 'Bericht',
        },
      }
    )

    expect(
      toStatements(table, { account: 'BE68539007547034', currency: 'EUR' })[0].transactions.map(
        (transaction) => transaction.communication
      )
    ).toEqual([
      { type: 'structured', scheme: 'BE', reference: '090933755493' },
      { type: 'unknown', value: '+++090/9337/55494+++' },
      { type: 'unstructured', value: '090933755493' },
      { type: 'structured', scheme: 'BE', reference: '090933755493' },
    ])
  })

  it('makes one statement of an IBAN written with and without spaces', () => {
    let table = parse(
      'Rekening;Datum;Bedrag\nBE68 5390 0754 7034;01/02/2026;1\nBE68539007547034;02/02/2026;2\nKONTO-7;03/02/2026;3\n',
      { ...options, columns: { account: 'Rekening', booking_date: 'Datum', amount: 'Bedrag' } }
    )

    let statements = toStatements(table, { currency: 'EUR' })

    expect(
      statements.map((statement) => [
        statement.account,
        statement.transactions.map((transaction) => transaction.amount),
      ])
    ).toEqual([
      [
        { number: 'BE68 5390 0754 7034', iban: 'BE68539007547034', bic: null, currency: 'EUR' },
        [1000, 2000],
      ],
      [{ number: 'KONTO-7', iban: null, bic: null, currency: 'EUR' }, [3000]],
    ])
  })

  it('gives an account in several currencies no currency', () => {
    let table = parse(
      `${header}\nBE68539007547034;01/02/2026;;1;EUR;;;;;;;;\nBE68539007547034;01/02/2026;;1;USD;;;;;;;;\n`,
      {
        ...options,
        columns,
      }
    )

    let [statement] = toStatements(table)

    expect(statement.account.currency).toBeNull()
    expect(statement.transactions.map((transaction) => transaction.currency)).toEqual([
      'EUR',
      'USD',
    ])
  })

  it('takes the account and the currency from the options only when a row has none', () => {
    let table = parse(
      `${header}\nBE68539007547034;01/02/2026;;1;USD;;;;;;;;\n;01/02/2026;;1;;;;;;;;;\n`,
      {
        ...options,
        columns,
      }
    )

    let statements = toStatements(table, { account: 'BE71096123456769', currency: 'EUR' })

    expect(
      statements.map((statement) => [statement.account.number, statement.account.currency])
    ).toEqual([
      ['BE68539007547034', 'USD'],
      ['BE71096123456769', 'EUR'],
    ])
  })

  it.each([
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { currency: 'EUR' },
      'Expected an account number on line 2, in an account column or the account option',
    ],
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { account: 'BE68539007547034' },
      'Expected a currency on line 2, in a currency column or the currency option',
    ],
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { account: ' ', currency: 'EUR' },
      'Expected an account number in the account option, got an empty one',
    ],
    [
      'Datum;Bedrag;OGM\n01/02/2026;1;\n',
      { account: 'BE68539007547034', currency: 'euro' },
      'Expected an ISO 4217 currency code, got "euro" in the currency option',
    ],
  ])('throws on %j with %j', (csv, statementOptions, message) => {
    let table = parse(csv, {
      ...options,
      columns: { booking_date: 'Datum', amount: 'Bedrag', structured_communication: 'OGM' },
    })
    expect(() => toStatements(table, statementOptions)).toThrow(new Error(message))
  })
})
