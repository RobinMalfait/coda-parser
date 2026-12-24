import * as path from 'path'
import { it, expect, vi } from 'vitest'
import { parse, stringify, type Movement, type Statement } from '.'

import { readFile } from 'fs/promises'

// Complete the given records with a default header, balances and trailer such that they form a valid
// statement
function statement(...records: string[]) {
  let find = (type: string) => records.find((record) => record[0] === type)
  let movements = records.filter((record) => record[0] === '2' || record[0] === '3')
  let oldBalance = find('1')
  let newBalance = find('8')

  let signed = (zone: string) => Number(zone.slice(1)) * (zone[0] === '1' ? -1 : 1)
  let zone = (amount: number) => (amount < 0 ? '1' : '0') + `${Math.abs(amount)}`.padStart(15, '0')

  let amounts = movements
    .filter((record) => /^21.{4}0000/.test(record))
    .map((record) => signed(record.slice(31, 47)))
  let sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0)

  // Derive the balances from each other
  let account =
    oldBalance?.slice(5, 42) ?? newBalance?.slice(4, 41) ?? '001548226815 EUR0BE'.padEnd(37)
  let old = oldBalance
    ? signed(oldBalance.slice(42, 58))
    : newBalance
      ? signed(newBalance.slice(41, 57)) - sum(amounts)
      : 4004100

  return [
    find('0') ??
      `0000024122520105${' '.repeat(18)}${'CODELICIOUS'.padEnd(26)}${'GEBABEBB'.padEnd(11)}09029308273 00000${' '.repeat(39)}2`,
    oldBalance ?? `10155${account}${zone(old)}241224${'CODELICIOUS'.padEnd(61)}255`,
    ...movements,
    newBalance ?? `8155${account}${zone(old + sum(amounts))}241225${' '.repeat(64)}0`,
    ...records.filter((record) => record[0] === '4'),
    `9${' '.repeat(15)}${`${movements.length + 2}`.padStart(6, '0')}${[-1, 1]
      .map((sign) => zone(sum(amounts.filter((amount) => amount * sign > 0))).slice(1))
      .join('')}${' '.repeat(75)}2`,
  ].join('\n')
}

it('should parse every statement in a file', () => {
  // The multiple file code of the first trailer says another file is following
  let first = `${statement(`4 00010000${' '.repeat(22)}${'FIRST STATEMENT'.padEnd(95)}0`).slice(0, -1)}1`
  let second = statement(`4 00010000${' '.repeat(22)}${'SECOND STATEMENT'.padEnd(95)}0`)

  expect(parse(`${first}\n${second}`)).toMatchObject([
    { free_communications: [{ text: 'FIRST STATEMENT' }], trailer: { multiple_file_code: 1 } },
    { free_communications: [{ text: 'SECOND STATEMENT' }], trailer: { multiple_file_code: 2 } },
  ])
})

it('should throw when a statement follows the last file', () => {
  let file = statement()

  expect(() => parse(`${file}\n${file}`)).toThrow(
    'Expected the end of the file after the last file, got a header record on line 5'
  )
  expect(() => parse(`${file.slice(0, -1)}3`)).toThrow('Unknown multiple file code: "3" on line 4')
})

it('should parse the header', () => {
  expect(
    parse(
      statement(
        '0000018011520105        0938409934CODELICIOUS               GEBABEBB   09029308273 00001          984309          834080       2'
      )
    )[0].header
  ).toMatchInlineSnapshot(`
    {
      "account": {
        "bic": "GEBABEBB",
        "identification_number": "09029308273",
        "name": "CODELICIOUS",
      },
      "application_code": "05",
      "bank_identification_number": "201",
      "date": "2015-01-18",
      "duplicate": false,
      "external_application_code": "00001",
      "file_reference": "0938409934",
      "related_reference": "834080",
      "transaction_reference": "984309",
      "version": 2,
    }
  `)
})

it('should parse the old balance (#1)', () => {
  let [{ account, balance }] = parse(
    statement(
      '10155001548226815 EUR0BE                  0000000004004100241214CODELICIOUS               PROFESSIONAL ACCOUNT               255'
    )
  )

  expect({ account, ...balance.old }).toMatchInlineSnapshot(`
    {
      "account": {
        "country": "BE",
        "currency": "EUR",
        "description": "PROFESSIONAL ACCOUNT",
        "extension_zone": "",
        "name": "CODELICIOUS",
        "number": "001548226815",
        "qualification_code": "0",
        "type": 0,
        "type_description": "Belgian account number",
      },
      "balance": 4004100,
      "coda_sequence_number": "255",
      "date": "2014-12-24",
      "sequence_number": "155",
    }
  `)
})

it('should parse the old balance (#2)', () => {
  let [{ account, balance }] = parse(
    statement(
      '13155001548226815 EUR0BE                  0000000004004100241214CODELICIOUS               PROFESSIONAL ACCOUNT               255'
    )
  )

  expect({ account, ...balance.old }).toMatchInlineSnapshot(`
    {
      "account": {
        "currency": "",
        "description": "PROFESSIONAL ACCOUNT",
        "name": "CODELICIOUS",
        "number": "001548226815 EUR0BE",
        "type": 3,
        "type_description": "IBAN of the foreign account number",
      },
      "balance": 4004100,
      "coda_sequence_number": "255",
      "date": "2014-12-24",
      "sequence_number": "155",
    }
  `)
})

it('should parse information 3.1 (#1)', () => {
  expect(
    parse(
      statement(
        '21000100000007500005482        0000000001767820251214004800000'.padEnd(115) +
          '25121421400 1',
        '31000100010007500005482        004800001001BVBA.BAKKER PIET                                                                  0 0'
      )
    )[0].movements[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "communication": {
          "address": "",
          "code": 1,
          "code_description": "Data concerning the counterparty",
          "identification_code": "",
          "locality": "",
          "name": "BVBA.BAKKER PIET",
          "type": "structured",
        },
        "detail_sequence": "0001",
        "reference_number": "0007500005482",
        "sequence": "0001",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "04",
          "family_description": "Cards",
          "transaction": "80",
          "transaction_description": "<Unknown>",
          "type": "0",
        },
      },
    ]
  `)
})

it('should parse information 3.1 (#2)', () => {
  expect(
    parse(
      statement(
        '21000100000007500005482        0000000001767820251214004800000'.padEnd(115) +
          '25121421400 1',
        '31000100073403076534383000143  335370000ekeningING Plus BE12 3215 1548 2121 EUR Compte à vue BE25 3215 2158 2315             0 1'
      )
    )[0].movements[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "communication": {
          "type": "unstructured",
          "value": "ekeningING Plus BE12 3215 1548 2121 EUR Compte à vue BE25 3215 2158 2315",
        },
        "detail_sequence": "0007",
        "reference_number": "3403076534383000143",
        "sequence": "0001",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "35",
          "family_description": "Closing (periodical settlements for interest, costs, ...)",
          "transaction": "37",
          "transaction_description": "Costs",
          "type": "3",
        },
      },
    ]
  `)
})

it('should parse information 3.2', () => {
  expect(
    parse(
      statement(
        '21000100000007500005482        0000000001767820251214004800000'.padEnd(115) +
          '25121421400 1',
        '31000100010007500005482        004800000'.padEnd(125) + '1 0',
        '3200010001MAIN STREET 928                    5480 SOME CITY                                                                  0 0'
      )
    )[0].movements[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "communication": {
          "type": "unstructured",
          "value": "MAIN STREET 928 5480 SOME CITY",
        },
        "detail_sequence": "0001",
        "reference_number": "0007500005482",
        "sequence": "0001",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "04",
          "family_description": "Cards",
          "transaction": "80",
          "transaction_description": "<Unknown>",
          "type": "0",
        },
      },
    ]
  `)
})

it('should parse information 3.3', () => {
  expect(
    parse(
      statement(
        '21000100000007500005482        0000000001767820251214004800000'.padEnd(115) +
          '25121421400 1',
        '31000100010007500005482        004800000'.padEnd(125) + '1 0',
        '3200010001'.padEnd(125) + '1 0',
        '3300010001SOME INFORMATION ABOUT THIS TRANSACTION                                                                            0 0'
      )
    )[0].movements[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "communication": {
          "type": "unstructured",
          "value": "SOME INFORMATION ABOUT THIS TRANSACTION",
        },
        "detail_sequence": "0001",
        "reference_number": "0007500005482",
        "sequence": "0001",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "04",
          "family_description": "Cards",
          "transaction": "80",
          "transaction_description": "<Unknown>",
          "type": "0",
        },
      },
    ]
  `)
})

it('should parse message 4 (#1)', () => {
  expect(
    parse(
      statement(
        '4 00010005                      THIS IS A PUBLIC MESSAGE                                                                       0'
      )
    )[0].free_communications
  ).toMatchInlineSnapshot(`
    [
      {
        "detail_sequence": "0005",
        "sequence": "0001",
        "text": "THIS IS A PUBLIC MESSAGE",
      },
    ]
  `)
})

it('should parse message 4 (#2)', () => {
  expect(
    parse(
      statement(
        '4 00020000                                              ACCOUNT INFORMATION                                                    1'
      )
    )[0].free_communications
  ).toMatchInlineSnapshot(`
    [
      {
        "detail_sequence": "0000",
        "sequence": "0002",
        "text": "ACCOUNT INFORMATION",
      },
    ]
  `)
})

it('should keep the whitespace between the records of a single free communication', () => {
  expect(
    parse(
      statement(
        `4 00010000${' '.repeat(22)}${'THE FIRST LINE'.padEnd(80)}${' '.repeat(15)}1`,
        `4 00010001${' '.repeat(22)}${'THE SECOND LINE'.padEnd(80)}${' '.repeat(15)}0`
      )
    )[0].free_communications
  ).toMatchObject([{ sequence: '0001', text: 'THE FIRST LINE THE SECOND LINE' }])
})

it('should not merge different free communications', () => {
  // The link code only says that another record 4 is following. The sequence number tells whether it
  // belongs to the same free communication.
  expect(
    parse(
      statement(
        `4 00010000${' '.repeat(22)}${'THE FIRST MESSAGE'.padEnd(80)}${' '.repeat(15)}1`,
        `4 00020000${' '.repeat(22)}${'THE SECOND MESSAGE'.padEnd(80)}${' '.repeat(15)}0`
      )
    )[0].free_communications
  ).toMatchObject([
    { sequence: '0001', text: 'THE FIRST MESSAGE' },
    { sequence: '0002', text: 'THE SECOND MESSAGE' },
  ])
})

it('should nest details in the movement they belong to', () => {
  let movement = (sequence: string, detail: string, type: string, amount: string) =>
    `21${sequence}${detail}${' '.repeat(21)}0${amount.padStart(15, '0')}251214${type}01500000${' '.repeat(53)}2512142140${'0 0'}`

  // Totalled by the bank (2), its details (6 and 7) and the details of a detail (9)
  let [{ movements }] = parse(
    statement(
      movement('0001', '0000', '2', '100000'),
      movement('0001', '0001', '7', '60000'),
      movement('0001', '0002', '9', '50000'),
      movement('0001', '0003', '9', '10000'),
      movement('0001', '0004', '6', '40000'),
      movement('0002', '0000', '0', '5000')
    )
  )

  expect(movements).toMatchObject([
    {
      amount: 100000,
      details: [
        { amount: 60000, details: [{ amount: 50000 }, { amount: 10000 }] },
        { amount: 40000, details: [] },
      ],
    },
    { amount: 5000, details: [] },
  ])
})

it('should not nest details without their total', () => {
  // In a "separate application" the details are in a different file than the total
  let detail = (detail: string) =>
    `210001${detail}${' '.repeat(21)}0000000000005000251214601500000${' '.repeat(53)}25121421400 0`

  let account = '001548226815 EUR0BE'.padEnd(37)
  let file = (code: string) =>
    statement(
      `0000024122520105${' '.repeat(55)}09029308273 ${code}${' '.repeat(39)}2`,
      `10155${account}${'0'.repeat(16)}241224${' '.repeat(61)}255`,
      detail('0001'),
      detail('0002'),
      `8000${account}${'0'.repeat(16)}241225${' '.repeat(64)}0`
    )

  expect(parse(file('00001'))[0].movements).toMatchObject([
    { detail_sequence: '0001', details: [] },
    { detail_sequence: '0002', details: [] },
  ])

  // Elsewhere they would be movements that aren't part of the totals and the balances
  expect(() => parse(file('00000'))).toThrow('Expected the total of the detail on line 3')
  expect(() => parse(statement(detail('0001')))).toThrow(
    'Expected the total of the detail on line 3'
  )
})

it('should add information to the movement that precedes it', () => {
  let movement = (detail: string) =>
    `210001${detail}${'REF-1'.padEnd(21)}0000000001767820251214001120000${' '.repeat(53)}25121421400 1`
  let information = (detail: string, reference: string, text: string) =>
    `310001${detail}${reference.padEnd(21)}001120000${text.padEnd(73)}${' '.repeat(12)}0 0`

  let [{ movements }] = parse(
    statement(
      movement('0000'),
      information('0001', 'REF-1', 'FIRST'),
      movement('0002'),
      // Not every bank repeats the reference number of the movement
      information('0003', 'REF-2', 'SECOND')
    )
  )

  expect(movements).toMatchObject([
    {
      information: [{ communication: { value: 'FIRST' } }],
      details: [{ information: [{ communication: { value: 'SECOND' } }] }],
    },
  ])
})

it('should parse an empty file', () => {
  // An empty file consists of records 0, 1 and 9
  let lines = statement().split('\n')
  let trailer = lines[3].replace('000002', '000001')
  let [result] = parse([lines[0], lines[1], trailer].join('\n'))

  expect(result.movements).toEqual([])
  expect(result.balance.old.balance).toBe(4004100)
  expect(result.balance.new).toBe(null)
})

it('should parse a file without trailing whitespace and with empty lines', () => {
  let contents = statement(`4 00010000${' '.repeat(22)}${'MESSAGE'.padEnd(95)}0`)
  let stripped = contents.replace(/ +$/gm, '').replaceAll('\n', '\n\n')

  expect(parse(stripped)).toEqual(parse(contents))
})

it('should throw a helpful error when the file is corrupt', () => {
  let [header, oldBalance, newBalance, trailer] = statement().split('\n')
  let movement = `2100010000${' '.repeat(21)}0000000001767820251214001120000${' '.repeat(53)}25121421400 1`
  let part2 = `2200020000${' '.repeat(115)}0 0`
  let information = `3100020001${' '.repeat(21)}001120000${' '.repeat(85)}0 0`
  let error = (...lines: string[]) => expect(() => parse(lines.join('\n')))

  error(oldBalance, newBalance, trailer).toThrow('Expected a header record on line 1')
  error(header, newBalance, trailer).toThrow('Missing old balance in statement on line 1')
  error(header, oldBalance, newBalance).toThrow('Missing trailer record in statement on line 1')
  error(header, `19${oldBalance.slice(2)}`, trailer).toThrow('Unknown account structure: 9')
  error(header, oldBalance, part2, trailer).toThrow(/^Unexpected record "22" on line 3$/)
  error(header, oldBalance, trailer, newBalance).toThrow('after the trailer record on line 4')
  error(header, oldBalance, movement, part2, trailer).toThrow('Record 22 on line 4 does not belong')
  error(header, oldBalance, movement, information, trailer).toThrow(
    'Information record on line 4 does not belong to the previous movement'
  )
})

it('should throw when the next code does not match the parts that follow', () => {
  let movement = (next: string) =>
    `2100010000${' '.repeat(21)}0000000000000000251214001120000${' '.repeat(53)}2512142140${next} 0`
  let part = (type: string, next: string) => `${type}00010000${' '.repeat(115)}${next} 0`
  let error = (...records: string[]) => expect(() => parse(statement(...records)))

  error(movement('1'), part('22', '0')).not.toThrow()
  error(movement('1'), part('23', '0')).not.toThrow()
  error(movement('1'), part('22', '1'), part('23', '0')).not.toThrow()
  error(movement('0'), part('22', '0')).toThrow('Expected the next code to be 1, got "0" on line 3')
  error(movement('1')).toThrow('Expected the next code to be 0, got "1" on line 3')
  error(movement('1'), part('22', '1')).toThrow('Expected the next code to be 0, got "1" on line 4')
  error(movement('1'), part('22', '0'), part('23', '0')).toThrow(
    'Expected the next code to be 1, got "0" on line 4'
  )
})

it('should throw when a value is invalid', () => {
  let lines = statement(
    `2100010000${' '.repeat(21)}0000000001767820251214001120000${' '.repeat(53)}25121421400 0`
  ).split('\n')
  let error = (line: number, position: number, value: string) =>
    expect(() =>
      parse(
        lines
          .map((contents, i) =>
            i === line - 1
              ? contents.slice(0, position - 1) +
                value +
                contents.slice(position - 1 + value.length)
              : contents
          )
          .join('\n')
      )
    )

  // Amounts
  error(2, 44, '00000000000X000').toThrow('Expected a number, got "00000000000X000" on line 2')
  error(3, 33, '           1000').toThrow('Expected a number, got "           1000" on line 3')
  error(3, 33, ' '.repeat(15)).toThrow('Expected a number')
  error(5, 23, '-00000000000100').toThrow('Expected a number, got "-00000000000100" on line 5')

  // Dates
  error(1, 6, '000000').toThrow('Expected a date, got "000000" on line 1')
  error(3, 48, '310225').toThrow('Expected a date, got "310225" on line 3')
  error(3, 48, '011325').toThrow('Expected a date, got "011325" on line 3')
  error(3, 48, '000125').toThrow('Expected a date, got "000125" on line 3')
  error(3, 48, '290225').toThrow('Expected a date, got "290225" on line 3')
  error(3, 48, '290224').not.toThrow() // Leap year
  error(3, 48, '1 0125').toThrow('Expected a date, got "1 0125" on line 3')
  error(3, 48, ' '.repeat(6)).toThrow('Expected a date')

  // Sequence numbers
  error(3, 3, '000X').toThrow('Expected a number, got "000X" on line 3')

  // Codes
  error(1, 2, '0001').toThrow('Expected the zeros to be 0000, got "0001" on line 1')
  error(1, 15, '99').toThrow('Expected the application code to be 05, got "99" on line 1')
  error(1, 128, '1').toThrow('Expected the version code to be 2, got "1" on line 1')
  error(2, 2, ' ').toThrow('Expected a number, got " " on line 2')
  error(3, 54, 'X?ZZ!!00').toThrow('Expected a number, got "X?ZZ!!00" on line 3')
})

it('should throw when a record is longer than 128 characters', () => {
  let [header, oldBalance, newBalance, trailer] = statement().split('\n')
  let file = (oldBalance: string) => [header, oldBalance, newBalance, trailer].join('\n')

  expect(() => parse(file(`${oldBalance.padEnd(128)}EXTRA`))).toThrow(
    'Expected at most 128 characters, got 133 on line 2'
  )
  expect(parse(file(`${oldBalance.padEnd(128)}   `))).toEqual(parse(file(oldBalance)))
})

it('should count the blank lines at the start of the file in the line numbers', () => {
  let [header, oldBalance, newBalance, trailer] = statement().split('\n')
  let invalid = `${oldBalance.slice(0, 43)}X${oldBalance.slice(44)}`

  expect(() => parse(['', '  ', header, invalid, newBalance, trailer].join('\n'))).toThrow(
    'Expected a number, got "X00000004004100" on line 4'
  )
  expect(() => parse(['\r', header, '', invalid, newBalance, trailer].join('\n'))).toThrow(
    'on line 4'
  )
})

it('should throw when a value in a structured communication is invalid', () => {
  let error = (communication: string) => expect(() => parseStructuredMovement(communication))

  // Original amount, and the date and time of a card payment
  error(`105${'X'.repeat(15)}`).toThrow('Expected a number, got "XXXXXXXXXXXXXXX" on line')
  error(`114${'0'.repeat(16)}2412252460`).toThrow('Expected a date, got "2412252460" on line')
})

it('should throw when a date in a structured communication is incomplete', () => {
  let error = (communication: string) => expect(() => parseStructuredMovement(communication))

  // Settlement date of a direct debit
  error('12701012 ').toThrow('Expected a date, got "01012 " on line')
  error('127 10125').toThrow('Expected a date, got " 10125" on line')

  // Date and time of a card payment
  error(`114${'0'.repeat(16)}241225103 `).toThrow('Expected a date, got "241225103 " on line')
  error(`114${'0'.repeat(16)}24122510  `).toThrow('Expected a date, got "24122510  " on line')
})

it('should parse a number (103) shorter than its zone without its padding', () => {
  expect(parseStructuredMovement('1031234567')).toMatchObject({ code: 103, value: '1234567' })
})

it('should read two-digit years as 20YY, whenever the file is parsed', async () => {
  // The century used to come from the clock when the module was loaded
  vi.useFakeTimers({ now: new Date('2150-06-01'), toFake: ['Date'] })
  vi.resetModules()
  try {
    let { parse } = await import('./index.ts')
    let [{ header, balance }] = parse(statement())
    expect({ created_at: header.date, old: balance.old.date }).toEqual({
      created_at: '2025-12-24',
      old: '2024-12-24',
    })
  } finally {
    vi.useRealTimers()
  }
})

it('should parse a date without a time in a structured communication', () => {
  expect(parseStructuredMovement(`114${'0'.repeat(16)}241225    `)).toMatchObject({
    date: '2025-12-24',
  })
})

it('should throw when records are missing, duplicated or in the wrong order', () => {
  let movement = (sequence: string) =>
    `21${sequence}${' '.repeat(21)}0000000001767820251214001120000${' '.repeat(53)}25121421400 0`
  let information = `3100010001${' '.repeat(21)}001120000${' '.repeat(85)}0 0`
  let message = (sequence: string) => `4 ${sequence}${' '.repeat(22)}${'MESSAGE'.padEnd(95)}0`
  let [header, oldBalance, newBalance, trailer] = statement().split('\n')
  let first = movement('00010000')
  let error = (...lines: string[]) => expect(() => parse(lines.join('\n')))

  error(header, oldBalance, oldBalance, newBalance, trailer).toThrow(
    'Duplicate or misplaced record on line 3'
  )
  error(header, oldBalance, newBalance, newBalance, trailer).toThrow(
    'Duplicate or misplaced record on line 4'
  )
  error(header, first, oldBalance, newBalance, trailer).toThrow(
    'Duplicate or misplaced record on line 3'
  )
  error(header, oldBalance, newBalance, first, trailer).toThrow(
    'Duplicate or misplaced record on line 4'
  )
  error(header, oldBalance, message('00010000'), newBalance, trailer).toThrow(
    'Duplicate or misplaced record on line 4'
  )
  error(header, oldBalance, first, first, newBalance, trailer).toThrow(
    'Duplicate or misplaced movement on line 4'
  )
  error(header, oldBalance, movement('00020000'), first, newBalance, trailer).toThrow(
    'Duplicate or misplaced movement on line 4'
  )
  error(header, oldBalance, first, information, information, newBalance, trailer).toThrow(
    'Duplicate or misplaced information record on line 5'
  )
  let informationWith = (detail: string) => information.replace('00010001', `0001${detail}`)
  error(
    header,
    oldBalance,
    first,
    informationWith('0002'),
    informationWith('0001'),
    trailer
  ).toThrow('Duplicate or misplaced information record on line 5')
  // Some banks give the first information record the detail number of its movement
  expect(() => parse(statement(first, informationWith('0000')))).not.toThrow()
  error(header, oldBalance, first, information, informationWith('0001'), trailer).toThrow(
    'Duplicate or misplaced information record on line 5'
  )
  error(header, oldBalance, newBalance, message('00010000'), message('00010000'), trailer).toThrow(
    'Duplicate or misplaced free communication on line 5'
  )

  // Only an empty file doesn't have a new balance
  error(header, oldBalance, first, trailer).toThrow('Missing new balance in statement on line 1')
  error(header, oldBalance, message('00010000'), trailer).toThrow('Missing new balance')
})

it('should allow sequence and detail numbers to start again after 9999', () => {
  let movement = (sequence: string) =>
    `21${sequence}${' '.repeat(21)}0000000000000000251214001120000${' '.repeat(53)}25121421400 0`
  let information = `3199999999${' '.repeat(21)}001120000${' '.repeat(85)}0 0`

  let [{ movements }] = parse(
    statement(
      movement('99990000'),
      movement('99999998'),
      information,
      movement('99990000'),
      movement('99990001'),
      movement('00000000'),
      movement('00010000')
    )
  )

  expect(movements).toMatchObject([
    {
      sequence: '9999',
      details: [
        { detail_sequence: '9998' },
        { detail_sequence: '0000' },
        { detail_sequence: '0001' },
      ],
    },
    { sequence: '0000' },
    { sequence: '0001' },
  ])
})

it('should parse the new balance', () => {
  expect(
    parse(
      statement(
        '8225001548226815 EUR0BE                  1000000500012100120515                                                                0'
      )
    )[0].balance.new
  ).toMatchInlineSnapshot(`
    {
      "balance": -500012100,
      "date": "2015-05-12",
      "sequence_number": "225",
    }
  `)
})

it('should parse movement 2.1', () => {
  expect(
    parse(
      statement(
        '21000100000001200002835        0000000001767820251214001120000112/4554/46812   813                                 25121421400 0'
      )
    )[0].movements
  ).toMatchInlineSnapshot(`
    [
      {
        "amount": 1767820,
        "bic": "",
        "category_purpose": "",
        "communication": {
          "type": "unstructured",
          "value": "112/4554/46812 813",
        },
        "counterparty": {
          "account": {
            "currency": "",
            "number": "",
          },
          "name": "",
        },
        "customer_reference": "",
        "detail_sequence": "0000",
        "details": [],
        "entry_date": "2014-12-25",
        "globalisation_code": "0",
        "information": [],
        "purpose": "",
        "r_reason": "",
        "r_transaction_type": "",
        "reference_number": "0001200002835",
        "sequence": "0001",
        "sequence_number": "214",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "01",
          "family_description": "Domestic or local SEPA credit transfers",
          "transaction": "12",
          "transaction_description": "<Unknown>",
          "type": "0",
        },
        "value_date": "2014-12-25",
      },
    ]
  `)
})

it('should be possible to add amounts without rounding errors', () => {
  // As decimals, 0.1 + 0.2 is 0.30000000000000004
  let movement = (sequence: string, amount: string) =>
    `21${sequence}0000${' '.repeat(21)}0${amount.padStart(15, '0')}25121400150000${'0'.padEnd(54)}25121421400 0`

  let [{ movements }] = parse(statement(movement('0001', '100'), movement('0002', '200')))

  expect(movements[0].amount + movements[1].amount).toBe(300)
})

it('should parse the largest possible amount', () => {
  let movement = `2100010000${' '.repeat(21)}1${'9'.repeat(15)}25121400150000${'0'.padEnd(54)}25121421400 0`

  expect(parse(statement(movement))[0].movements[0].amount).toBe(-999_999_999_999_999)
})

it('should not parse an empty amount with a debit sign as `-0`', () => {
  let movement = `2100010000${' '.repeat(21)}1${'0'.repeat(15)}25121400150000${'0'.padEnd(54)}25121421400 0`

  expect(parse(statement(movement))[0].movements[0].amount).toBe(0)
})

it('should parse movement 2.2', () => {
  expect(
    parse(
      statement(
        '21000100000001200002835        0000000001767820251214001120000'.padEnd(115) +
          '25121421401 0',
        '2200010000  ANOTHER MESSAGE                                           54875                       GEBCEEBB                   0 0'
      )
    )[0].movements
  ).toMatchInlineSnapshot(`
    [
      {
        "amount": 1767820,
        "bic": "GEBCEEBB",
        "category_purpose": "",
        "communication": {
          "type": "unstructured",
          "value": "ANOTHER MESSAGE",
        },
        "counterparty": {
          "account": {
            "currency": "",
            "number": "",
          },
          "name": "",
        },
        "customer_reference": "54875",
        "detail_sequence": "0000",
        "details": [],
        "entry_date": "2014-12-25",
        "globalisation_code": "0",
        "information": [],
        "purpose": "",
        "r_reason": "",
        "r_transaction_type": "",
        "reference_number": "0001200002835",
        "sequence": "0001",
        "sequence_number": "214",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "01",
          "family_description": "Domestic or local SEPA credit transfers",
          "transaction": "12",
          "transaction_description": "<Unknown>",
          "type": "0",
        },
        "value_date": "2014-12-25",
      },
    ]
  `)
})

it('should parse movement 2.3', () => {
  expect(
    parse(
      statement(
        '21000100000001200002835        0000000001767820251214001120000'.padEnd(115) +
          '25121421401 0',
        '2300010000BE54805480215856                  EURBVBA.BAKKER PIET                         MESSAGE                              0 1'
      )
    )[0].movements
  ).toMatchInlineSnapshot(`
    [
      {
        "amount": 1767820,
        "bic": "",
        "category_purpose": "",
        "communication": {
          "type": "unstructured",
          "value": "MESSAGE",
        },
        "counterparty": {
          "account": {
            "currency": "EUR",
            "number": "BE54805480215856",
          },
          "name": "BVBA.BAKKER PIET",
        },
        "customer_reference": "",
        "detail_sequence": "0000",
        "details": [],
        "entry_date": "2014-12-25",
        "globalisation_code": "0",
        "information": [],
        "purpose": "",
        "r_reason": "",
        "r_transaction_type": "",
        "reference_number": "0001200002835",
        "sequence": "0001",
        "sequence_number": "214",
        "transaction_code": {
          "category": "000",
          "category_description": "Net amount",
          "family": "01",
          "family_description": "Domestic or local SEPA credit transfers",
          "transaction": "12",
          "transaction_description": "<Unknown>",
          "type": "0",
        },
        "value_date": "2014-12-25",
      },
    ]
  `)
})

it.each([
  ['a foreign IBAN', 'BE54805480215856'.padEnd(34) + 'EUR', 'BE54805480215856', 'EUR'],
  ['a Belgian IBAN', 'BE34359648312345 EUR', 'BE34359648312345', 'EUR'],
  ['a Belgian account number', '001548226815 EUR0BE', '001548226815', 'EUR'],
  [
    'the maximum length',
    '1234567890123456789012345678901234USD',
    '1234567890123456789012345678901234',
    'USD',
  ],
  ['spaces', '1234 5678 90'.padEnd(34) + 'USD', '1234 5678 90', 'USD'],
  ['spaces, without currency', '1234 5678 90', '1234 5678 90', ''],
  ['no account', '', '', ''],
])('should parse a counterparty account with %s', (_, zone, number, currency) => {
  let [{ movements }] = parse(
    statement(
      `2100010000${' '.repeat(21)}0000000001767820251214001500000${' '.repeat(53)}25121421401 0`,
      `2300010000${zone.padEnd(37)}${' '.repeat(78)}0 0`
    )
  )

  expect(movements[0].counterparty.account).toEqual({ number, currency })
})

it('should parse unknown dates as `null`', () => {
  let zeros = (line: string, position: number) =>
    line.slice(0, position - 1) + '000000' + line.slice(position + 5)
  let movement = `2100010000${' '.repeat(21)}0000000001767820251214001500000${' '.repeat(53)}25121421400 0`
  let [header, oldBalance, record, newBalance, trailer] = statement(movement).split('\n')

  let [{ balance, movements }] = parse(
    [
      header,
      zeros(oldBalance, 59),
      zeros(zeros(record, 48), 116),
      zeros(newBalance, 58),
      trailer,
    ].join('\n')
  )

  expect(balance.old.date).toBe(null)
  expect(balance.new?.date).toBe(null)
  expect(movements).toMatchObject([{ value_date: null, entry_date: null }])
})

// Structured communications in movement records are spread over the communication zones of records
// 2.1 (53 characters), 2.2 (53 characters) and 2.3 (43 characters)
function parseStructuredMovement(communication: string) {
  let zones = communication.padEnd(53 + 53 + 43)
  let movement = parse(
    statement(
      `21000100000001200002835        0000000001767820251214001120001${zones.slice(0, 53)}25121421401 0`,
      `2200010000${zones.slice(53, 106)}${' '.repeat(62)}1 0`,
      `2300010000${' '.repeat(72)}${zones.slice(106, 149)}0 0`
    )
  )[0].movements[0]

  return movement.communication
}

it('should parse the full communication zone of movement 2.3', () => {
  let communication = parseStructuredMovement(
    [
      '127', // European direct debit (SEPA)
      '251214', // Settlement date
      '1', // Recurrent
      '1', // SEPA core
      '3', // Debtor disagrees
      'BE12ZZZ0123456789'.padEnd(35),
      'MANDATE-1'.padEnd(35),
      'INVOICE 42'.padEnd(62),
      '3', // Refund
      'MD06', // Reason
    ].join('')
  )

  expect(communication).toMatchObject({
    creditor_identification_code: 'BE12ZZZ0123456789',
    mandate_reference: 'MANDATE-1',
    communication: 'INVOICE 42',
    type_of_r_transaction: 3,
    type_of_r_transaction_description: 'Refund',
    reason: 'MD06',
  })
})

it('should parse a structured creditor reference of the maximum length (100)', () => {
  // RF + 2 check digits + max. 21 characters
  expect(parseStructuredMovement('100RF45123456789012345678901')).toMatchObject({
    value: 'RF45123456789012345678901',
  })
})

it('should narrow the type of a communication', () => {
  let communication = parseStructuredMovement('101123456789012')

  // These conditions are mostly here for TypeScript
  if (communication.type !== 'structured' || communication.code !== 101) {
    throw new Error('Expected a credit transfer with a structured communication')
  }

  expect(communication.value.length).toBe(12)
})

it('should keep the contents of unknown structured communications', () => {
  // E.g.: type 107 was removed in CODA 2.4, and new versions can introduce new types
  expect(parseStructuredMovement('107SOME  VALUE')).toEqual({
    type: 'unknown',
    code: '107',
    value: 'SOME  VALUE',
  })
})

it('should parse an ATM/POS debit (113)', () => {
  let communication = parseStructuredMovement(
    [
      '113',
      '6703230000002371', // Masked PAN
      '9', // Other card scheme
      '000123', // Terminal number
      '000456', // Sequence number
      '2412251030', // Date and time
      '9', // Fuel
      'STATION'.padEnd(16),
      'GENT'.padEnd(10),
      '000000000050000', // Original amount: 50.000
      '000100000000', // Rate: 1
      'EUR',
      '03125', // Volume: 31.25
      '03', // Diesel
      '01600', // Unit price: 1.600
    ].join('')
  )

  expect(communication).toMatchObject({
    card_scheme: 9,
    card_scheme_description: 'Other',
    date: '2025-12-24T10:30',
    original_amount: 50000,
    volume: 31.25,
    product_code_description: 'Diesel',
    unit_price: 1600,
  })
})

// Added in CODA 2.7
it.each([
  ['111', '4', 'Debit Mastercard'],
  ['111', '6', 'Visa debit'],
  ['113', '4', 'Debit Mastercard'],
  ['113', '6', 'Visa debit'],
  ['114', '4', 'Debit Mastercard'],
  ['114', '6', 'Visa debit'],
])('should describe the card scheme (%s): %s = %s', (type, scheme, description) => {
  // Only an ATM/POS debit (113) has a masked PAN in front of the card scheme
  let pan = type === '113' ? '6703230000002371' : ''

  expect(parseStructuredMovement(`${type}${pan}${scheme}`)).toMatchObject({
    card_scheme: Number(scheme),
    card_scheme_description: description,
  })
})

it('should parse the amount of interest of a term investment (126)', () => {
  let communication = parseStructuredMovement(
    [
      '126',
      'DEPOSIT'.padEnd(15),
      '000000100000000', // Deposit amount: 100 000
      '000000100000000', // Equivalent in the currency of the account: 100 000
      '241224', // Starting date
      '241225', // End date
      '000250000000', // Interest rate: 2.5
      '000000002500125', // Amount of interest: 2500.125
      'EUR',
      '000100000000', // Rate: 1
    ].join('')
  )

  expect(communication).toMatchObject({
    deposit_amount: 100_000_000,
    interest_rate: 2.5,
    amount_of_interest: 2_500_125,
    rate: 1,
  })
})

it('should parse a terminal cash deposit (115)', () => {
  let communication = parseStructuredMovement(
    [
      '115',
      '6703230000002371', // Masked PAN
      '3', // Private
      '000123', // Terminal number
      '000456', // Sequence number
      '2412251030', // Payment day and hour
      '261225', // Validation date
      '000789', // Sequence number of validation
      '000000000050000', // Original amount: 50.000
      'C', // Conformity code
      'BRANCH'.padEnd(16),
      'GENT'.padEnd(10),
      'MESSAGE'.padEnd(12),
    ].join('')
  )

  expect(communication).toMatchObject({
    payment_day: '2025-12-24T10:30',
    validation_date: '2025-12-26',
    sequence_number_validation: 789,
    original_amount_customer: 50000,
    conformity_code: 'C',
    identification_terminal: { name: 'BRANCH', locality: 'GENT' },
    message: 'MESSAGE',
  })
})

// "Some zones in the structured format part may remain unused (blank for alphanumeric zones or zeros
// for numeric zones)"
it.each([
  ['blank', ' '.repeat(6)],
  ['zeros', '000000'],
])('should parse unused dates (%s) in structured communications as `null`', (_, date) => {
  let communication = parseStructuredMovement(
    [
      '124',
      '4557520000001234'.padEnd(20), // Masked PAN
      '2', // Visa
      'INVOICE'.padEnd(12),
      'CLIENT'.padEnd(15),
      date,
    ].join('')
  )

  expect(communication).toMatchObject({ identification_number: 'CLIENT', date: null })
})

it('should parse the maturity date of a guarantee without fixed term (123) as `null`', () => {
  let communication = parseStructuredMovement(
    [
      '123',
      '241225', // Starting date
      '999999', // Maturity date
      '000000100000000', // Basic amount: 100 000
      '000150000000', // Percentage: 1.5
      '0090', // Term in days
      '1', // Minimum applicable
      'GUARANTEE'.padEnd(13),
    ].join('')
  )

  expect(communication).toMatchObject({
    starting_date: '2025-12-24',
    maturity_date: null,
    guarantee_number: 'GUARANTEE',
  })
})

// Structured communications in information records are spread over the communication zones of
// records 3.1 (73 characters), 3.2 (105 characters) and 3.3 (90 characters)
function parseStructuredInformation(communication: string) {
  let zones = communication.padEnd(73 + 105 + 90)
  let information = parse(
    statement(
      '21000100000007500005482        0000000001767820251214004800000'.padEnd(115) +
        '25121421400 1',
      `31000100010007500005482        004800001${zones.slice(0, 73)}${' '.repeat(12)}1 0`,
      `3200010001${zones.slice(73, 178)}${' '.repeat(10)}1 0`,
      `3300010001${zones.slice(178, 268)}${' '.repeat(25)}0 0`
    )
  )[0].movements[0].information[0]

  return information.communication
}

it('should parse the currency of issue of a securities transaction (010)', () => {
  let communication = parseStructuredInformation(
    [
      '010',
      'ORDER'.padEnd(13),
      'FILE'.padEnd(15),
      'CUSTOMER'.padEnd(13),
      '02', // ISIN
      'BE0003565737'.padEnd(15),
      'U', // Per unit
      '000000100000', // Number: 10
      'EUR', // Currency of issue
      '0001', // Number per transaction unit
      'USD', // Currency of quotation
      '000000605000', // Stock exchange rate: 60.5
      '000110000000', // Exchange rate: 1.1
      'KBC GROUP'.padEnd(40),
      'BORDEREAU'.padEnd(13),
      ' '.repeat(8), // Coupon number
      ' '.repeat(8), // Coupon payment day
      'EURONEXT'.padEnd(30),
      '24122025', // Date of purchase/sale
      'PURCHASE'.padEnd(24),
      '000000000605000', // Nominal value: 605
    ].join('')
  )

  expect(communication).toMatchObject({
    currency: 'EUR',
    quotation_currency: 'USD',
    purchase_sale_date: '2025-12-24',
    nominal_value: 605000,
  })
})

it.each([
  ['1', 'dividend'],
  ['2', 'interest'],
  ['0', '<Unknown>'], // Unused zone
  ['7', '<Unknown>'],
])('should parse the type of amount of a coupon (011): %s = %s', (code, type) => {
  let communication = parseStructuredInformation(
    [
      '011',
      ' '.repeat(13 + 15 + 13), // References
      '02', // ISIN
      'BE0003565737'.padEnd(15),
      '000000100000', // Number: 10
      'KBC GROUP'.padEnd(40),
      'EUR',
      '00000003500000', // Amount of coupon: 3.5
      code,
      '000000000000000', // Foreign tax rate
      'COUPON'.padEnd(24),
      '000001', // Number of the coupon
      '241225', // Date
      '000100000000', // Exchange rate: 1
      'EUR',
      '000000000035000', // Nominal value: 35
    ].join('')
  )

  expect(communication).toMatchObject({
    amount_type: Number(code),
    amount_type_description: type,
    coupon_amount: 3.5,
    nominal_value: 35000,
  })
})

it('should describe categories that cover multiple fees as a string', () => {
  let [information] = parse(
    statement(
      '21000100000007500005482        0000000001767820251214004800000'.padEnd(115) +
        '25121421400 1',
      `31000100010007500005482        002012020${' '.repeat(85)}0 0`
    )
  )[0].movements[0].information

  expect(information).toMatchObject({
    transaction_code: {
      category: '202',
      category_description: 'Advising commission\nAdditional advising commission',
    },
  })
})

it('should parse the trailer', () => {
  let movement = (sequence: string, sign: string, amount: string) =>
    `21${sequence}${' '.repeat(21)}${sign}${amount.padStart(15, '0')}25121400150000${'0'.padEnd(54)}25121421400 0`

  expect(
    parse(
      statement(
        movement('00010000', '1', '9680'),
        movement('00010001', '1', '9680'), // Already included in the total
        movement('00020000', '1', '20'),
        movement('00030000', '0', '500')
      )
    )[0].trailer
  ).toEqual({
    // The old balance, movements and new balance
    number_of_records: 6,
    debit_amount: 9_700,
    credit_amount: 500,
    multiple_file_code: 2,
  })
})

it('should throw when the totals do not add up', () => {
  let lines = statement(
    `2100010000${' '.repeat(21)}0000000000009680251214001120000${' '.repeat(53)}25121421400 0`
  ).split('\n')
  let error = (line: number, position: number, value: string) =>
    expect(() =>
      parse(
        lines
          .map((contents, i) =>
            i === line - 1
              ? contents.slice(0, position - 1) +
                value +
                contents.slice(position - 1 + value.length)
              : contents
          )
          .join('\n')
      )
    )

  error(1, 1, '0').not.toThrow()
  error(5, 17, '000004').toThrow('Expected the number of records to be 4, got 3 on line 5')
  error(5, 23, '000000000000001').toThrow(
    'Expected the total debit amount to be 1, got 0 on line 5'
  )
  error(5, 38, '000000000000001').toThrow(
    'Expected the total credit amount to be 1, got 9680 on line 5'
  )
  error(4, 43, '000000000000001').toThrow('Expected the new balance to be 4013780, got 1 on line 4')
  error(4, 5, '999').toThrow('Expected the same account as the old balance on line 4')
})

it('should parse a separate application, where the balances are always zero', () => {
  let movement = `2100010000${' '.repeat(21)}0000000000009680251214001120000${' '.repeat(53)}25121421400 0`
  let account = '001548226815 EUR0BE'.padEnd(37)
  let file = (code: string) =>
    statement(
      `0000024122520105${' '.repeat(55)}09029308273 ${code}${' '.repeat(39)}2`,
      `10155${account}${'0'.repeat(16)}241224${' '.repeat(61)}255`,
      movement,
      `8000${account}${'0'.repeat(16)}241225${' '.repeat(64)}0`
    )

  expect(parse(file('00001'))[0].movements).toHaveLength(1)
  expect(() => parse(file('00000'))).toThrow('Expected the new balance to be 9680, got 0')
})

// Sample 4 is not included because it is corrupt: some of its columns are shifted
it.each([
  { file: 'sample1.cod', movements: 4, details: 0, information: 4, old: 17752120, new: 17832120 },
  { file: 'sample2.cod', movements: 1, details: 2, information: 9, old: 25846000, new: 25836320 },
  { file: 'sample3.cod', movements: 1, details: 2, information: 0, old: 99999990, new: 99187300 },
  { file: 'sample5.cod', movements: 3, details: 0, information: 2, old: 4004100, new: 10307560 },
  { file: 'sample6.cod', movements: 3, details: 0, information: 2, old: 4004100, new: 7771917 },
  { file: 'sample7.cod', movements: 1, details: 3, information: 4, old: 17752120, new: 17677120 },
  { file: 'sample8.cod', movements: 2, details: 0, information: 0, old: 1293450, new: 648560 },
])('should parse $file', async ({ file, ...expected }) => {
  let contents = await readFile(path.resolve(__dirname, 'samples', file), 'utf8')
  let [{ movements, balance }] = parse(contents)
  let details = movements.flatMap((movement) => movement.details)

  expect({
    movements: movements.length,
    details: details.length,
    information: [...movements, ...details].flatMap((movement) => movement.information).length,
    old: balance.old.balance,
    new: balance.new?.balance,
  }).toEqual(expected)

  // The details add up to the total
  for (let movement of movements.filter((movement) => movement.details.length > 0)) {
    let total = movement.details.reduce((total, detail) => total + detail.amount, 0)
    expect(total).toBe(movement.amount)
  }
})

it.each([1, 2, 3, 5, 6, 7, 8])('should stringify sample%d.cod without losing data', async (i) => {
  let contents = await readFile(new URL(`./samples/sample${i}.cod`, import.meta.url), 'utf8')

  // `stringify` skips empty records, therefore the number of records can be different. It also
  // writes the multiple file code from where the statement is, where most files write 1.
  let withoutCount = ({
    trailer: { number_of_records, multiple_file_code, ...trailer },
    ...statement
  }: Statement) => ({
    ...statement,
    trailer,
  })

  expect(parse(stringify(parse(contents))).map(withoutCount)).toEqual(
    parse(contents).map(withoutCount)
  )
})

it('should calculate the trailer when stringifying', () => {
  let movement = (sequence: string, sign: string, amount: string) =>
    `21${sequence}0000${' '.repeat(21)}${sign}${amount.padStart(15, '0')}25121400150000${'0'.padEnd(54)}25121421400 0`
  let [result] = parse(statement(movement('0001', '1', '9680'), movement('0002', '0', '500')))

  result.movements[0].amount = -10_000
  expect(() => stringify([result])).toThrow('Expected the new balance to be')

  result.balance.new!.balance = result.balance.old.balance - 10_000 + 500

  expect(parse(stringify([result]))[0].trailer).toEqual({
    number_of_records: 4,
    debit_amount: 10_000,
    credit_amount: 500,
    multiple_file_code: 2,
  })
})

it('should not stringify values that do not fit in the file', () => {
  let movement = `2100010000${' '.repeat(21)}0${'9680'.padStart(15, '0')}25121400150000${'0'.padEnd(54)}25121421400 0`
  let stringifyWith = (changes: Partial<Movement>) => () => {
    let [result] = parse(statement(movement))
    return stringify([{ ...result, movements: [{ ...result.movements[0], ...changes }] }])
  }

  expect(stringifyWith({})).not.toThrow()
  expect(stringifyWith({ amount: 9.68 })).toThrow('whole number')
  expect(stringifyWith({ amount: 10 ** 15 })).toThrow('at most 15 digits')
  expect(stringifyWith({ customer_reference: 'x'.repeat(36) })).toThrow('at most 35 characters')
  expect(stringifyWith({ customer_reference: 'x'.repeat(100) })).toThrow(
    `Expected at most 35 characters, got 100: "${'x'.repeat(40)}…"`
  )
  expect(stringifyWith({ customer_reference: 'a\nb' })).toThrow('single line')
  expect(stringifyWith({ value_date: '2025-02-31' })).toThrow('Expected a date')
  expect(stringifyWith({ value_date: '14/12/2025' })).toThrow('Expected a date')
  expect(stringifyWith({ value_date: '1925-12-14' })).toThrow('Expected a date')
})

it('should not stringify what parse would read differently', () => {
  let movement = `2100010000${' '.repeat(21)}0${'9680'.padStart(15, '0')}25121400150000${'0'.padEnd(54)}25121421400 1`
  let information = `3100010001${' '.repeat(21)}001120000${' '.repeat(85)}0 0`
  let message = `4 00010000${' '.repeat(22)}${'MESSAGE'.padEnd(95)}0`
  let account = '2155BE68539007547034'.padEnd(35)
  let [result] = parse(
    statement(
      `1${account}ABCEUR${'0'.repeat(16)}241224${' '.repeat(61)}255`,
      movement,
      information,
      message
    )
  )
  let roundtrip = (changes: Partial<Statement>) => () =>
    parse(stringify([{ ...result, ...changes }]))

  // The extension zone of an IBAN of a Belgian account number
  expect(result.account).toMatchObject({ number: 'BE68539007547034', extension_zone: 'ABC' })
  expect(roundtrip({})()).toMatchObject([{ account: result.account }])
  expect(roundtrip({ account: { ...result.account, number: 'BE'.padEnd(32, '0') } })).toThrow(
    'Expected at most 31 characters, got 32'
  )

  // A free communication without a new balance, which only an empty file can have
  expect(roundtrip({ movements: [], balance: { ...result.balance, new: null } })).toThrow(
    'Expected a new balance before the free communications'
  )

  // The detail number of a free communication starts at 0000 again after 9999
  let text = 'X'.repeat(80) + 'Y'.repeat(80)
  expect(
    roundtrip({ free_communications: [{ sequence: '0001', detail_sequence: '9999', text }] })()
  ).toMatchObject([{ free_communications: [{ detail_sequence: '9999', text }] }])

  // At most 4 lines of 35 characters in communication 002, 004 and 005
  let [movementWithLines] = result.movements
  let withLines = (value: string) =>
    roundtrip({
      movements: [
        {
          ...movementWithLines,
          information: [
            {
              ...movementWithLines.information[0],
              communication: {
                type: 'structured',
                code: 2,
                code_description: 'Communication from the bank',
                value,
              },
            },
          ],
        },
      ],
    })
  expect(withLines('A\nB\nC\nD')()[0].movements[0].information[0].communication).toMatchObject({
    value: 'A\nB\nC\nD',
  })
  expect(withLines('A\nB\nC\nD\nE')).toThrow('Expected at most 4 lines, got 5')
})

it('should be possible to store statements as JSON', async () => {
  let contents = await readFile(new URL('./samples/sample1.cod', import.meta.url), 'utf8')
  let statements = parse(contents)

  expect(stringify(JSON.parse(JSON.stringify(statements)))).toBe(stringify(statements))
})
