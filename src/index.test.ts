import * as path from 'path'
import { it, expect } from 'vitest'
import { parse } from '.'

import { readFile } from 'fs/promises'

// Complete the given records with a default header, balances and trailer such that they form a valid
// statement
function statement(...records: string[]) {
  let first = (type: string, fallback: string) =>
    records.find((record) => record[0] === type) ?? fallback

  return [
    first(
      '0',
      `0000024122520105${' '.repeat(18)}${'CODELICIOUS'.padEnd(26)}${'GEBABEBB'.padEnd(11)}09029308273 00000${' '.repeat(39)}2`
    ),
    first(
      '1',
      `10155001548226815 EUR0BE${' '.repeat(18)}0000000004004100241224${'CODELICIOUS'.padEnd(61)}255`
    ),
    ...records.filter((record) => record[0] === '2' || record[0] === '3'),
    first('8', `8155001548226815 EUR0BE${' '.repeat(18)}0000000004004100241225${' '.repeat(64)}0`),
    ...records.filter((record) => record[0] === '4'),
    first('9', `9${' '.repeat(15)}000000${'0'.repeat(30)}${' '.repeat(75)}2`),
  ].join('\n')
}

it('should parse every statement in a file', () => {
  let first = statement(`4 00010000${' '.repeat(22)}${'FIRST STATEMENT'.padEnd(95)}0`)
  let second = statement(`4 00010000${' '.repeat(22)}${'SECOND STATEMENT'.padEnd(95)}0`)

  expect(parse(`${first}\n${second}`)).toMatchObject([
    { free_communications: [{ text: 'FIRST STATEMENT' }] },
    { free_communications: [{ text: 'SECOND STATEMENT' }] },
  ])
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
      "date": 2015-01-18T00:00:00.000Z,
      "duplicate": false,
      "external_application_code": "00001",
      "file_reference": "0938409934",
      "record_identification": "0",
      "related_reference": "834080",
      "transaction_reference": "984309",
      "version": 2,
    }
  `)
})

it('should parse the old balance (#1)', () => {
  expect(
    parse(
      statement(
        '10155001548226815 EUR0BE                  0000000004004100241214CODELICIOUS               PROFESSIONAL ACCOUNT               255'
      )
    )[0].balance.old
  ).toMatchInlineSnapshot(`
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
      "balance": 4004.1,
      "coda_sequence_number": "255",
      "date": 2014-12-24T00:00:00.000Z,
      "record_identification": "1",
      "sequence_number": "155",
    }
  `)
})

it('should parse the old balance (#2)', () => {
  expect(
    parse(
      statement(
        '13155001548226815 EUR0BE                  0000000004004100241214CODELICIOUS               PROFESSIONAL ACCOUNT               255'
      )
    )[0].balance.old
  ).toMatchInlineSnapshot(`
    {
      "account": {
        "currency": "",
        "description": "PROFESSIONAL ACCOUNT",
        "name": "CODELICIOUS",
        "number": "001548226815 EUR0BE",
        "type": 3,
        "type_description": "IBAN of the foreign account number",
      },
      "balance": 4004.1,
      "coda_sequence_number": "255",
      "date": 2014-12-24T00:00:00.000Z,
      "record_identification": "1",
      "sequence_number": "155",
    }
  `)
})

it('should parse information 3.1 (#1)', () => {
  expect(
    parse(
      statement(
        '31000100010007500005482        004800001001BVBA.BAKKER PIET                                                                  1 0'
      )
    )[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "article_code": "1",
        "communication": {
          "address": "",
          "identification_code": "",
          "locality": "",
          "name": "BVBA.BAKKER PIET",
        },
        "communication_type": "structured",
        "detail_sequence": "0001",
        "record_identification": "3",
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
        '31000100073403076534383000143  335370000ekeningING Plus BE12 3215 1548 2121 EUR Compte à vue BE25 3215 2158 2315             0 1'
      )
    )[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "article_code": "1",
        "communication": "ekeningING Plus BE12 3215 1548 2121 EUR Compte à vue BE25 3215 2158 2315",
        "communication_type": "unstructured",
        "detail_sequence": "0007",
        "record_identification": "3",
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
        '3200010001MAIN STREET 928                    5480 SOME CITY                                                                  0 0'
      )
    )[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "article_code": "2",
        "communication": "MAIN STREET 928 5480 SOME CITY",
        "detail_sequence": "0001",
        "record_identification": "3",
        "sequence": "0001",
      },
    ]
  `)
})

it('should parse information 3.3', () => {
  expect(
    parse(
      statement(
        '3300010001SOME INFORMATION ABOUT THIS TRANSACTION                                                                            0 0'
      )
    )[0].information
  ).toMatchInlineSnapshot(`
    [
      {
        "article_code": "3",
        "communication": "SOME INFORMATION ABOUT THIS TRANSACTION",
        "detail_sequence": "0001",
        "record_identification": "3",
        "sequence": "0001",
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
        "record_identification": "4",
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
        "record_identification": "4",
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

it('should keep information records that do not belong to a movement', () => {
  let movement = (detail: string) =>
    `210001${detail}${'REF-1'.padEnd(21)}0000000001767820251214001120000${' '.repeat(53)}25121421400 1`
  let information = (sequence: string, reference: string, text: string) =>
    `31${sequence}0002${reference.padEnd(21)}001120000${text.padEnd(73)}${' '.repeat(12)}0 0`

  let result = parse(
    statement(
      // Both movements have the same sequence and reference number, therefore the information record
      // belongs to both of them
      movement('0000'),
      movement('0001'),
      information('0001', 'REF-1', 'MATCHED'),
      information('0002', 'REF-2', 'UNMATCHED')
    )
  )[0]

  expect(result.movements).toMatchObject([
    { information: [{ communication: 'MATCHED' }] },
    { information: [{ communication: 'MATCHED' }] },
  ])
  expect(result.information).toMatchObject([{ communication: 'UNMATCHED' }])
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
      "account": {
        "country": "BE",
        "currency": "EUR",
        "extension_zone": "",
        "number": "001548226815",
        "qualification_code": "0",
        "type": 0,
        "type_description": "Belgian account number",
      },
      "balance": -500012.1,
      "date": 2015-05-12T00:00:00.000Z,
      "link_code": "0",
      "record_identification": "8",
      "sequence_number": "225",
    }
  `)
})

it('should parse movement 2.1', () => {
  expect(
    parse(
      statement(
        '21000100000001200002835        0000000001767820251214001120000112/4554/46812   813                                 25121421401 0'
      )
    )[0].movements
  ).toMatchInlineSnapshot(`
    [
      {
        "amount": 1767.82,
        "article_code": "1",
        "communication": "112/4554/46812 813",
        "communication_type": "unstructured",
        "detail_sequence": "0000",
        "entry_date": 2014-12-25T00:00:00.000Z,
        "globalisation_code": "0",
        "record_identification": "2",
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
        "value_date": 2014-12-25T00:00:00.000Z,
      },
    ]
  `)
})

it('should parse movement 2.2', () => {
  expect(
    parse(
      statement(
        '2200010000  ANOTHER MESSAGE                                           54875                       GEBCEEBB                   1 0'
      )
    )[0].movements
  ).toMatchInlineSnapshot(`
    [
      {
        "article_code": "2",
        "bic": "GEBCEEBB",
        "category_purpose": "",
        "communication": "ANOTHER MESSAGE",
        "customer_reference": "54875",
        "detail_sequence": "0000",
        "purpose": "",
        "r_reason": "",
        "r_transaction_type": "",
        "record_identification": "2",
        "sequence": "0001",
      },
    ]
  `)
})

it('should parse movement 2.3', () => {
  expect(
    parse(
      statement(
        '2300010000BE54805480215856                  EURBVBA.BAKKER PIET                         MESSAGE                              0 1'
      )
    )[0].movements
  ).toMatchInlineSnapshot(`
    [
      {
        "article_code": "3",
        "communication": "MESSAGE",
        "counterparty": {
          "account": {
            "currency": "EUR",
            "number": "BE54805480215856",
          },
          "name": "BVBA.BAKKER PIET",
        },
        "detail_sequence": "0000",
        "record_identification": "2",
        "sequence": "0001",
      },
    ]
  `)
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

  return movement.communication as unknown as Record<string, unknown>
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
    date: new Date('2025-12-24T10:30:00Z'),
    original_amount: 50,
    volume: 31.25,
    product_code_description: 'Diesel',
    unit_price: 1.6,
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
    payment_day: new Date('2025-12-24T10:30:00Z'),
    validation_date: new Date('2025-12-26'),
    sequence_number_validation: 789,
    original_amount_customer: 50,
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
    starting_date: new Date('2025-12-24'),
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
      `31000100010007500005482        004800001${zones.slice(0, 73)}${' '.repeat(12)}1 0`,
      `3200010001${zones.slice(73, 178)}${' '.repeat(10)}1 0`,
      `3300010001${zones.slice(178, 268)}${' '.repeat(25)}0 0`
    )
  )[0].information[0]

  return information.communication as unknown as Record<string, unknown>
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
    purchase_sale_date: new Date('2025-12-24'),
    nominal_value: 605,
  })
})

it.each([
  ['1', 'dividend'],
  ['2', 'interest'],
  ['0', '<Unknown>'], // Unused zone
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

  expect(communication).toMatchObject({ type, amount: 3.5, nominal_value: 35 })
})

it('should describe categories that cover multiple fees as a string', () => {
  let [information] = parse(
    statement(`31000100010007500005482        002012020${' '.repeat(85)}0 0`)
  )[0].information

  expect(information).toMatchObject({
    transaction_code: {
      category: '202',
      category_description: 'Advising commission\nAdditional advising commission',
    },
  })
})

it('should parse the trailer', () => {
  expect(
    parse(
      statement(
        '9               000015000000016837520000000003967220                                                                           1'
      )
    )[0].trailer
  ).toMatchInlineSnapshot(`
    {
      "credit_amount": 3967.22,
      "debit_amount": 16837.52,
      "number_of_records": 15,
      "record_identification": "9",
    }
  `)
})

// Sample 4 is not included because it is corrupt: some of its columns are shifted
it.each([
  { file: 'sample1.cod', movements: 4, old: 17752.12, new: 17832.12 },
  { file: 'sample2.cod', movements: 3, old: 25846, new: 23154.685 },
  { file: 'sample3.cod', movements: 3, old: 99999.99, new: 99999.99 },
  { file: 'sample5.cod', movements: 3, old: 4004.1, new: -500012.1 },
  { file: 'sample6.cod', movements: 3, old: 4004.1, new: -500012.1 },
  { file: 'sample7.cod', movements: 4, old: 17752.12, new: 17832.12 },
  { file: 'sample8.cod', movements: 2, old: 1293.45, new: 648.56 },
])('should parse $file', async ({ file, movements, ...balance }) => {
  let [result] = parse(await readFile(path.resolve(__dirname, 'samples', file), 'utf8'))

  expect(result.movements).toHaveLength(movements)
  expect(result.balance.old.balance).toBe(balance.old)
  expect(result.balance.new.balance).toBe(balance.new)
})
