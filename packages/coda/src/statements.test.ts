import { readFile } from 'fs/promises'
import { expect, it } from 'vitest'
import { parse, sniff, toStatements } from '.'

// Writes a record based on the 1-based positions from the specification, independent from the
// offsets used in the parser
function record(zones: Record<number, string>) {
  let line = ''
  for (let [position, value] of Object.entries(zones)) {
    if (line.length >= Number(position)) throw new Error(`Overlapping zone at ${position}`)
    line = line.padEnd(Number(position) - 1) + value
  }
  if (line.length !== 128) throw new Error(`Expected 128 characters, got ${line.length}`)
  return line
}

let amount = (thousandths: number) => ({
  sign: thousandths < 0 ? '1' : '0',
  zone: `${Math.abs(thousandths)}`.padStart(15, '0'),
})

// Records 2.1, 2.2 and 2.3 of a movement, the communication is the whole zone of 53 + 53 + 43
// characters, starting with its type (0 or 1) at position 62
function movement(input: {
  id: string
  amount: number
  type?: string
  structured?: boolean
  communication?: string
  customer_reference?: string
  bic?: string
  r_type?: string
  r_reason?: string
  category_purpose?: string
  purpose?: string
  counterparty?: string
  name?: string
  link?: boolean
}) {
  let communication = (input.communication ?? '').padEnd(149)
  let { sign, zone } = amount(input.amount)
  return [
    record({
      1: '21',
      3: input.id,
      11: 'BANKREF'.padEnd(21),
      32: sign,
      33: zone,
      48: '241226',
      54: `${input.type ?? '0'}0150000`,
      62: input.structured ? '1' : '0',
      63: communication.slice(0, 53),
      116: '241226',
      122: '155',
      125: '0',
      126: '1',
      128: '0',
    }),
    record({
      1: '22',
      3: input.id,
      11: communication.slice(53, 106),
      64: (input.customer_reference ?? '').padEnd(35),
      99: (input.bic ?? '').padEnd(11),
      113: (input.r_type ?? '').padEnd(1),
      114: (input.r_reason ?? '').padEnd(4),
      118: (input.category_purpose ?? '').padEnd(4),
      122: (input.purpose ?? '').padEnd(4),
      126: '1',
      128: '0',
    }),
    record({
      1: '23',
      3: input.id,
      11: (input.counterparty ?? '').padEnd(37),
      48: (input.name ?? '').padEnd(35),
      83: communication.slice(106),
      126: '0',
      128: input.link ? '1' : '0',
    }),
  ]
}

// A statement for account BE68 5390 0754 7034 (structure 2) with the given movements, the new
// balance and trailer are derived from their totals
function file(movements: { amount: number; records: string[] }[], applicationCode = '00000') {
  let account = 'BE68539007547034'.padEnd(34) + 'EUR'
  let old = 1000000
  let debit = 0
  let credit = 0
  for (let { amount } of movements) {
    if (amount < 0) debit -= amount
    else credit += amount
  }
  let records = [
    record({
      1: '1',
      2: '2',
      3: '155',
      6: account,
      43: amount(old).sign,
      44: amount(old).zone,
      59: '231226',
      65: 'CODELICIOUS'.padEnd(26),
      91: 'PROFESSIONAL ACCOUNT'.padEnd(35),
      126: '255',
    }),
    ...movements.flatMap(({ records }) => records),
    record({
      1: '8',
      2: '155',
      5: account,
      42: amount(old + credit - debit).sign,
      43: amount(old + credit - debit).zone,
      58: '241226',
      128: '0',
    }),
  ]

  return [
    record({
      1: '0',
      2: '0000',
      6: '241226',
      12: '539',
      15: '05',
      35: 'CODELICIOUS'.padEnd(26),
      61: 'HBKABE22'.padEnd(11),
      72: '00000000000',
      84: applicationCode,
      128: '2',
    }),
    ...records,
    record({
      1: '9',
      17: `${records.length}`.padStart(6, '0'),
      23: amount(debit).zone,
      38: amount(credit).zone,
      128: '2',
    }),
  ].join('\n')
}

it('should recognize a CODA file', async () => {
  let sample = await readFile(new URL('./samples/sample1.cod', import.meta.url), 'utf8')
  let lines = sample.split('\n')

  expect(sniff(sample)).toBe(true)
  expect(sniff(lines.map((line) => line.trimEnd()).join('\r\n'))).toBe(true)
  expect(sniff(`\uFEFF\n${sample}`)).toBe(true)
  expect(sniff(file([]))).toBe(true)
})

it.each([
  ['an empty file', ''],
  [
    'a CAMT file',
    '<?xml version="1.0"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">',
  ],
  ['an MT940 file', ':20:STARTUMSE\n:25:BE68539007547034\n:28C:00001/001\n:60F:C241225EUR10000,00'],
  ['a CSV file', 'Datum;Bedrag;Rekening\n24/12/2026;-9,68;BE68539007547034'],
  ['another application code', file([]).replace('0000024122653905', '0000024122653906')],
  ['a header record that is too long', `${file([]).split('\n')[0]}X`],
])('should not recognize %s', (_, text) => {
  expect(sniff(text)).toBe(false)
})

it('should map a credit transfer to the shared transaction', () => {
  let [statement] = toStatements(
    parse(
      file([
        {
          amount: 125500,
          records: [
            ...movement({
              id: '00010000',
              amount: 125500,
              structured: true,
              communication: '101111050940656',
              customer_reference: 'E2E-2026-0001',
              bic: 'ABNANL2A',
              category_purpose: 'SUPP',
              purpose: 'GDDS',
              counterparty: 'NL91ABNA0417164300 EUR',
              name: 'ACME BV',
              link: true,
            }),
            // 001 = Data concerning the counterparty: name, street and locality
            record({
              1: '31',
              3: '00010001',
              11: 'BANKREF'.padEnd(21),
              32: '00150000',
              40: '1',
              41: '001' + ''.padEnd(70),
              126: '1',
              128: '0',
            }),
            record({
              1: '32',
              3: '00010001',
              11: 'KEIZERSGRACHT 1'.padEnd(35) + '1015 AMSTERDAM'.padEnd(35) + ''.padEnd(35),
              126: '0',
              128: '0',
            }),
          ],
        },
      ])
    )
  )

  expect(statement).toMatchObject({
    account: {
      number: 'BE68539007547034',
      iban: 'BE68539007547034',
      bic: 'HBKABE22',
      currency: 'EUR',
    },
    sequence: '155',
    created_at: '2026-12-24',
    opening_balance: { amount: 1000000, currency: 'EUR', date: '2026-12-23' },
    closing_balance: { amount: 1125500, currency: 'EUR', date: '2026-12-24' },
  })
  expect(statement.transactions).toHaveLength(1)
  let { source, ...transaction } = statement.transactions[0]
  expect(source).toBe(statement.source.movements[0])
  expect(transaction).toEqual({
    amount: 125500,
    currency: 'EUR',
    status: 'booked',
    booking_date: '2026-12-24',
    value_date: '2026-12-24',
    bank_reference: 'BANKREF',
    end_to_end_id: 'E2E-2026-0001',
    mandate_id: null,
    creditor_id: null,
    code: { iso: null, proprietary: { issuer: 'BBA', code: '0150000' } },
    purpose: 'GDDS',
    category_purpose: 'SUPP',
    return: null,
    instructed_amount: null,
    counterparty: {
      name: 'ACME BV',
      account: {
        number: 'NL91ABNA0417164300',
        iban: 'NL91ABNA0417164300',
        bic: 'ABNANL2A',
        currency: 'EUR',
      },
      address: { lines: ['KEIZERSGRACHT 1', '1015 AMSTERDAM'], country: null },
      ultimate: null,
    },
    communication: { type: 'structured', scheme: 'BE', reference: '111050940656' },
    details: [],
  })
})

it('should keep the parts of a globalisation as the details of one transaction', () => {
  let [statement] = toStatements(
    parse(
      file([
        {
          amount: -30000,
          records: [
            ...movement({
              id: '00010000',
              amount: -30000,
              type: '1',
              customer_reference: 'PMTINF-1',
            }),
            ...movement({ id: '00010001', amount: -10000, type: '5', customer_reference: 'E2E-1' }),
            ...movement({ id: '00010002', amount: -20000, type: '5', customer_reference: 'E2E-2' }),
          ],
        },
      ])
    )
  )

  expect(statement.transactions).toMatchObject([
    {
      amount: -30000,
      end_to_end_id: null,
      details: [
        { amount: -10000, end_to_end_id: 'E2E-1', details: [] },
        { amount: -20000, end_to_end_id: 'E2E-2', details: [] },
      ],
    },
  ])
  expect(statement.closing_balance?.amount).toBe(1000000 - 30000)
})

it('should map a returned SEPA direct debit', () => {
  // 127 = European direct debit (SEPA): settlement date, type, scheme, paid or reason, creditor's
  // identification code (35), mandate reference (35), communication (62), type of R transaction and
  // reason
  let communication =
    '127' +
    '241226' +
    '1' +
    '1' +
    '0' +
    'BE69ZZZ0123456789'.padEnd(35) +
    'MANDATE-42'.padEnd(35) +
    'INVOICE 2026-17'.padEnd(62) +
    '2' +
    'MD06'

  let [statement] = toStatements(
    parse(
      file([
        {
          amount: 4250,
          records: movement({
            id: '00010000',
            amount: 4250,
            structured: true,
            communication,
            r_type: '2',
            r_reason: 'MD06',
            counterparty: 'DE89370400440532013000',
          }),
        },
      ])
    )
  )

  expect(statement.transactions[0]).toMatchObject({
    mandate_id: 'MANDATE-42',
    creditor_id: 'BE69ZZZ0123456789',
    return: { type: 'return', reason: 'MD06' },
    communication: { type: 'unstructured', value: 'INVOICE 2026-17' },
    counterparty: {
      name: null,
      address: null,
      account: {
        number: 'DE89370400440532013000',
        iban: 'DE89370400440532013000',
        bic: null,
        currency: null,
      },
    },
  })
})

it('should map the return of a SEPA direct debit when record 2.2 leaves it blank', () => {
  let communication = `127241226110${'BE69ZZZ0123456789'.padEnd(35)}${'MANDATE-42'.padEnd(97)}1AC04`
  let [statement] = toStatements(
    parse(
      file([
        {
          amount: -4250,
          records: movement({ id: '00010000', amount: -4250, structured: true, communication }),
        },
      ])
    )
  )

  expect(statement.transactions[0].return).toEqual({ type: 'reject', reason: 'AC04' })
})

it('should map the ultimate debtor of a credit and the ultimate creditor of a debit', () => {
  // 008 = ultimate creditor, 009 = ultimate debtor: name (70) and identification code (35)
  let information = (id: string, code: string, name: string) => {
    let communication = `${code}${name.padEnd(70)}${'ID'.padEnd(35)}`
    return [
      record({
        1: '31',
        3: id,
        11: 'BANKREF'.padEnd(21),
        32: '00150000',
        40: '1',
        41: communication.slice(0, 73),
        126: '1',
        128: '0',
      }),
      record({ 1: '32', 3: id, 11: communication.slice(73).padEnd(105), 126: '0', 128: '0' }),
    ]
  }
  let records = (sequence: string, amount: number) => [
    ...movement({ id: `${sequence}0000`, amount, link: true }),
    ...information(`${sequence}0001`, '008', 'ULTIMATE CREDITOR'),
    ...information(`${sequence}0002`, '009', 'ULTIMATE DEBTOR'),
  ]

  let [statement] = toStatements(
    parse(
      file([
        { amount: 100, records: records('0001', 100) },
        { amount: -100, records: records('0002', -100) },
      ])
    )
  )

  expect(statement.transactions.map(({ counterparty }) => counterparty.ultimate)).toEqual([
    'ULTIMATE DEBTOR',
    'ULTIMATE CREDITOR',
  ])
})

it('should map the original amount of a transaction in another currency', () => {
  // 105 = Original amount: gross amount in the currency of the account (15), in the original
  // currency (15), rate (12, 4 + 8), currency (3), structured communication (12), country (2) and
  // the equivalent in EUR (15)
  let communication =
    '105' +
    '000000000092500' +
    '000000000100000' +
    '000092500000' +
    'USD' +
    ''.padEnd(12) +
    'US' +
    '000000000092500'

  let [statement] = toStatements(
    parse(
      file([
        {
          amount: -92500,
          records: movement({ id: '00010000', amount: -92500, structured: true, communication }),
        },
      ])
    )
  )

  expect(statement.transactions[0]).toMatchObject({
    amount: -92500,
    instructed_amount: { amount: -100000, currency: 'USD', rate: 0.925 },
    communication: null,
  })
})

it('should only accept references and accounts that pass their check digits', () => {
  let [statement] = toStatements(
    parse(
      file([
        {
          amount: 100,
          records: movement({
            id: '00010000',
            amount: 100,
            structured: true,
            communication: '101111050940657',
            counterparty: 'BE68539007547035 EUR',
          }),
        },
        {
          amount: 200,
          records: movement({
            id: '00020000',
            amount: 200,
            structured: true,
            communication: '100RF18539007547034',
          }),
        },
        {
          amount: 300,
          records: movement({ id: '00030000', amount: 300, communication: 'Thank you' }),
        },
        {
          amount: 400,
          records: movement({
            id: '00040000',
            amount: 400,
            structured: true,
            communication: '100rf18 5390 0754 7034',
          }),
        },
      ])
    )
  )

  expect(statement.transactions.map(({ communication }) => communication)).toEqual([
    { type: 'unknown', value: '111050940657' },
    { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' },
    { type: 'unstructured', value: 'Thank you' },
    // In the electronic form, as it is written on paper
    { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' },
  ])
  expect(statement.transactions[0].counterparty.account).toMatchObject({
    number: 'BE68539007547035',
    iban: null,
  })
})

it('should not return the balances of a separate application', () => {
  let movements = [{ amount: 0, records: movement({ id: '00010000', amount: 0 }) }]
  let separate = file(movements, '00001').replaceAll('0000000001000000', '0'.repeat(16))

  expect(toStatements(parse(separate))[0]).toMatchObject({
    opening_balance: null,
    closing_balance: null,
  })
  expect(toStatements(parse(file(movements)))[0].opening_balance).not.toBeNull()
})
