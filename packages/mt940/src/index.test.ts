import { expect, it } from 'vitest'
import { parse, type Statement } from '.'

function message(...lines: string[]) {
  return [...lines, '-'].join('\n')
}

// A statement with the given statement lines, which opens with a balance of 0
function statement(lines: string[], closing = 'C250210EUR0,') {
  return message(
    ':20:REFERENCE',
    ':25:NL41INGB0751121886',
    ':28C:28',
    ':60F:C250210EUR0,',
    ...lines,
    `:62F:${closing}`
  )
}

it('should parse every field of a statement', () => {
  // The field examples of ING's "Swift MT940 & MT942 reporting formats in InsideBusiness Payments"
  expect(
    parse(
      [
        '{1:F01INGBNL2AAXXX0000000000}{2:I940INGBNL2AXXXXN}{3:{108:MT940 001}}{4:',
        ':20:P10345244441',
        ':21:NONREF',
        ':25P:NL41INGB0751121886EUR',
        'INGBNL2A',
        ':28C:28/1',
        ':60F:C250210EUR1799,55',
        ':61:2502100210C1799,55NTRFEREF//ABCDE99999',
        '/TRCD/00100/',
        ':86:/IREF/MAIN100//CNTP/NL41INGB0751121812/INGBNL2AXXX/BIERVERBO',
        'ND N.V.///REMI/USTD//2510000/',
        ':61:2502110211DR99,NCHGNONREF',
        ':62M:C250211EUR3500,10',
        ':64:C250210EUR1799,55',
        ':65:C250211EUR1899,55',
        ':65:C250212EUR1999,23',
        ':86:/SUM/2/1/1799,55/99,00/',
        '-}{5:{CHK:9D8A5B7E2C41}}',
      ].join('\r\n')
    )
  ).toEqual([
    {
      type: 'statement',
      envelope: {
        basic_header: 'F01INGBNL2AAXXX0000000000',
        application_header: 'I940INGBNL2AXXXXN',
        user_header: '{108:MT940 001}',
        trailer: '{CHK:9D8A5B7E2C41}',
      },
      transaction_reference: 'P10345244441',
      related_reference: 'NONREF',
      account: { identification: 'NL41INGB0751121886EUR', identifier_code: 'INGBNL2A' },
      statement_number: '28',
      sequence_number: '1',
      opening_balance: {
        amount: 1799550,
        date: '2025-02-10',
        currency: 'EUR',
        intermediate: false,
      },
      transactions: [
        {
          value_date: '2025-02-10',
          entry_date: '2025-02-10',
          mark: 'C',
          funds_code: null,
          amount: 1799550,
          transaction_type: 'N',
          identification_code: 'TRF',
          account_owner_reference: 'EREF',
          account_servicer_reference: 'ABCDE99999',
          supplementary_details: '/TRCD/00100/',
          information:
            '/IREF/MAIN100//CNTP/NL41INGB0751121812/INGBNL2AXXX/BIERVERBO\nND N.V.///REMI/USTD//2510000/',
        },
        {
          value_date: '2025-02-11',
          entry_date: '2025-02-11',
          mark: 'D',
          funds_code: 'R',
          amount: -99000,
          transaction_type: 'N',
          identification_code: 'CHG',
          account_owner_reference: 'NONREF',
          account_servicer_reference: null,
          supplementary_details: null,
          information: null,
        },
      ],
      closing_balance: { amount: 3500100, date: '2025-02-11', currency: 'EUR', intermediate: true },
      closing_available_balance: { amount: 1799550, date: '2025-02-10', currency: 'EUR' },
      forward_available_balances: [
        { amount: 1899550, date: '2025-02-11', currency: 'EUR' },
        { amount: 1999230, date: '2025-02-12', currency: 'EUR' },
      ],
      information: '/SUM/2/1/1799,55/99,00/',
    },
  ])
})

it('should parse a statement without envelope or optional fields', () => {
  // Adapted from the example in National Bank of Canada's "Electronic statements in SWIFT format"
  expect(
    parse(
      message(
        ':20:2131200000013576',
        ':25:006000117654321',
        ':28C:38',
        ':60M:D230101CAD15500,',
        ':62F:D230101CAD15500,'
      )
    )
  ).toEqual([
    {
      type: 'statement',
      envelope: null,
      transaction_reference: '2131200000013576',
      related_reference: null,
      account: { identification: '006000117654321', identifier_code: null },
      statement_number: '38',
      sequence_number: null,
      opening_balance: {
        amount: -15500000,
        date: '2023-01-01',
        currency: 'CAD',
        intermediate: true,
      },
      transactions: [],
      closing_balance: {
        amount: -15500000,
        date: '2023-01-01',
        currency: 'CAD',
        intermediate: false,
      },
      closing_available_balance: null,
      forward_available_balances: [],
      information: null,
    },
  ])
})

it('should parse every statement in a file', () => {
  let first = message(':20:FIRST', ':25:1', ':28C:1', ':60F:C250101EUR0,', ':62F:C250101EUR0,')
  let second = message(':20:SECOND', ':25:1', ':28C:2', ':60F:C250102EUR0,', ':62F:C250102EUR0,')
  let wrapped = (text: string) => `{1:F01INGBNL2AAXXX0000000000}{4:\n${text}}`

  expect(parse(`${first}\n\n${second}\n`)).toMatchObject([
    { transaction_reference: 'FIRST' },
    { transaction_reference: 'SECOND' },
  ])
  expect(parse(`${wrapped(first)}\n${wrapped(second)}`)).toMatchObject([
    { transaction_reference: 'FIRST' },
    { transaction_reference: 'SECOND' },
  ])
})

it('should parse the blocks of an envelope on separate lines', () => {
  let text = message(':20:REF', ':25:1', ':28C:1', ':60F:C250101EUR0,', ':62F:C250101EUR0,')

  expect(
    parse(['{1:F01INGBNL2AAXXX0000000000}', '{2:I940INGBNL2AXXXXN}', '{4:', `${text}}`].join('\n'))
  ).toMatchObject([
    {
      envelope: {
        basic_header: 'F01INGBNL2AAXXX0000000000',
        application_header: 'I940INGBNL2AXXXXN',
        user_header: null,
        trailer: null,
      },
    },
  ])

  // A text block without header, and a trailer on the next line
  expect(parse(`{4:\n${text}}\n{5:{CHK:123456789ABC}}`)).toMatchObject([
    {
      envelope: {
        basic_header: null,
        application_header: null,
        user_header: null,
        trailer: '{CHK:123456789ABC}',
      },
    },
  ])
})

it.each([
  // C = Credit
  ['C', 1250],
  // D = Debit
  ['D', -1250],
  // RC = Reversal of Credit (debit entry)
  ['RC', -1250],
  // RD = Reversal of Debit (credit entry)
  ['RD', 1250],
])('should parse the debit/credit mark %s', (mark, amount) => {
  let closing = amount < 0 ? 'D250101EUR1,25' : 'C250101EUR1,25'
  let [{ transactions }] = parse(statement([`:61:250101${mark}1,25NTRFNONREF`], closing))

  expect(transactions).toMatchObject([{ mark, amount, funds_code: null }])
})

it('should parse the funds code, the 3rd character of the currency code', () => {
  // E.g. German banks write `CR` for a credit in EUR
  let [{ transactions }] = parse(
    statement([':61:2601020102CR500,NTRFNONREF', ':61:260102RDR1,NTRFNONREF'], 'C250210EUR501,')
  )

  expect(transactions).toMatchObject([
    { mark: 'C', funds_code: 'R', amount: 500000 },
    { mark: 'RD', funds_code: 'R', amount: 1000 },
  ])
})

it.each([
  ['0,', 0],
  ['1,', 1000],
  ['1,5', 1500],
  ['1,25', 1250],
  ['1,234', 1234],
  // Zeros after the 3rd decimal don't change the amount
  ['1,2300', 1230],
  ['12345678901,23', 12345678901230],
])('should parse the amount %s', (zone, amount) => {
  let [{ opening_balance }] = parse(
    message(':20:REF', ':25:1', ':28C:1', `:60F:C250101EUR${zone}`, `:62F:C250101EUR${zone}`)
  ) as Statement[]

  expect(opening_balance.amount).toBe(amount)
})

it('should not return -0 for a debit of zero', () => {
  let [{ opening_balance, transactions }] = parse(
    message(
      ':20:REF',
      ':25:1',
      ':28C:1',
      ':60F:D250101EUR0,',
      ':61:250101D0,NTRFNONREF',
      ':62F:C250101EUR0,'
    )
  ) as Statement[]

  expect(Object.is(opening_balance.amount, 0)).toBe(true)
  expect(Object.is(transactions[0].amount, 0)).toBe(true)
})

it.each([
  // Value date 1 January, booked on 31 December of the year before
  ['2501011231', { value_date: '2025-01-01', entry_date: '2024-12-31' }],
  // Value date 31 December, booked on 2 January of the next year
  ['2412310102', { value_date: '2024-12-31', entry_date: '2025-01-02' }],
  // bunq books card payments before their value date
  ['2502010101', { value_date: '2025-02-01', entry_date: '2025-01-01' }],
  ['2403010229', { value_date: '2024-03-01', entry_date: '2024-02-29' }],
  ['250101', { value_date: '2025-01-01', entry_date: null }],
])('should parse the dates of statement line %s', (dates, expected) => {
  let [{ transactions }] = parse(statement([`:61:${dates}C0,NTRFNONREF`]))

  expect(transactions).toMatchObject([expected])
})

it.each([
  ['Value date that does not exist', ':61:250230C0,NTRFNONREF', 'Expected a date, got "250230"'],
  [
    'February 29 a year away',
    ':61:2503010229C0,NTRFNONREF',
    'Expected an entry date within half a year of 2025-03-01, got "0229"',
  ],
  [
    'Entry date that does not exist',
    ':61:2501011301C0,NTRFNONREF',
    'Expected an entry date within half a year of 2025-01-01, got "1301"',
  ],
  // 183 days after 1 January 2024 and 183 days before 1 January 2025
  [
    'Entry date as far in the year before as in the year after',
    ':61:2407020101C0,NTRFNONREF',
    'Expected an entry date within half a year of 2024-07-02, got "0101"',
  ],
  [
    'SWIFT transfer that is not a message type',
    ':61:250101C0,SABCNONREF',
    'Expected the message type of a SWIFT transfer, got "SABC"',
  ],
  [
    'SWIFT transfer below MT 100',
    ':61:250101C0,S099NONREF',
    'Expected the message type of a SWIFT transfer, got "S099"',
  ],
  ['Unknown mark', ':61:250101X0,NTRFNONREF', 'Expected a statement line'],
  ['Unknown transaction type', ':61:250101C0,XTRFNONREF', 'Expected a statement line'],
  ['Amount without comma', ':61:250101C1250NTRFNONREF', 'Expected an amount, got "1250"'],
  ['Amount without integer part', ':61:250101C,5NTRFNONREF', 'Expected an amount, got ",5"'],
  ['Amount with a dot', ':61:250101C1.25NTRFNONREF', 'Expected a statement line'],
  [
    'Amount with 4 decimals',
    ':61:250101C1,2345NTRFNONREF',
    'Expected at most 3 decimals, got "1,2345"',
  ],
  [
    'Amount of 16 characters',
    ':61:250101C12345678901234,5NTRFNONREF',
    'Expected an amount, got "12345678901234,5"',
  ],
  ['Amount with 2 commas', ':61:250101C1,2,3NTRFNONREF', 'Expected an amount, got "1,2,3"'],
  ['Without reference', ':61:250101C0,NTRF', 'Expected a value, got ""'],
  ['Empty bank reference', ':61:250101C0,NTRFNONREF//', 'Expected a value, got ""'],
  [
    'Funds code of another currency',
    ':61:250101CD0,NTRFNONREF',
    'Expected the funds code R of EUR, got D',
  ],
  [
    'Supplementary details of 2 lines',
    ':61:250101C0,NTRFNONREF\nfirst\nsecond',
    'Expected at most 2 lines',
  ],
  [
    'Information of 7 lines',
    ':61:250101C0,NTRFNONREF\n:86:1\n2\n3\n4\n5\n6\n7',
    'Expected at most 6 line(s)',
  ],
])('should throw on a statement line with: %s', (_, line, error) => {
  expect(() => parse(statement([line]))).toThrow(error)
  expect(() => parse(statement([line]))).toThrow(/on line \d+$/)
})

it('should parse the references of a statement line', () => {
  let [{ transactions }] = parse(
    statement([
      // A SWIFT transfer, with the message type as identification code
      ':61:250101C0,S103030550192//030550192',
      // Revolut writes the merchant as the reference
      ':61:250101D0,NMSCFORUM GDANSK',
      // Wise writes its transaction id as supplementary details
      ':61:250101D0,FMSCNONREF',
      'CARD-3802617048',
    ])
  )

  expect(transactions).toMatchObject([
    {
      transaction_type: 'S',
      identification_code: '103',
      account_owner_reference: '030550192',
      account_servicer_reference: '030550192',
      supplementary_details: null,
    },
    {
      transaction_type: 'N',
      identification_code: 'MSC',
      account_owner_reference: 'FORUM GDANSK',
      account_servicer_reference: null,
    },
    {
      transaction_type: 'F',
      identification_code: 'MSC',
      account_owner_reference: 'NONREF',
      supplementary_details: 'CARD-3802617048',
    },
  ])
})

it('should keep information to the account owner about the statement apart from its lines', () => {
  let [statement] = parse(
    message(
      ':20:REF',
      ':25:1',
      ':28C:1',
      ':60F:C250101EUR0,',
      ':61:250101C0,NTRFNONREF',
      ':86:About the statement line',
      ':62F:C250101EUR0,',
      ':86:About the statement'
    )
  )

  expect(statement.transactions).toMatchObject([{ information: 'About the statement line' }])
  expect(statement.information).toBe('About the statement')
})

it('should allow empty lines between fields', () => {
  let [{ transactions }] = parse(
    statement([':61:250101C0,NTRFNONREF', ':86:/NAME/bunq/REMI/bunq Payday', '', ''])
  )

  expect(transactions).toMatchObject([{ information: '/NAME/bunq/REMI/bunq Payday' }])
})

it('should throw when the balances do not add up', () => {
  expect(() =>
    parse(
      message(
        ':20:REF',
        ':25:1',
        ':28C:1',
        ':60F:C250101EUR100,',
        ':61:250101D10,NTRFNONREF',
        ':61:250101C1,NTRFNONREF',
        ':62F:C250101EUR90,'
      )
    )
  ).toThrow('Expected the closing balance to be 91000, got 90000 on line 7')
})

it.each([
  [
    'File without statements',
    ['{1:F01INGBNL2AAXXX0000000000}'],
    'Expected the text block {4: at the end of the file',
  ],
  [
    'Text before the first field',
    ['ABNANL2A', ':20:REF'],
    'Expected a transaction reference number (:20:) on line 1',
  ],
  [
    'Missing end of the message',
    [':20:REF', ':25:1'],
    'Expected "-" to end the message that starts on line 1',
  ],
  [
    'Missing end of the envelope',
    ['{4:', ':20:REF', '-'],
    'Expected "-}" to end the message, got "-" on line 3',
  ],
  [
    'Text after the end of the message',
    [':20:REF', '-x'],
    'Expected "-" to end the message, got "-x" on line 2',
  ],
  [
    'Line starting with a hyphen',
    [':20:REF', ':86:PALMA ES 08', '-06-2023 04:59'],
    'Expected "-" to end the message, got "-06-2023 04:59" on line 3',
  ],
  [
    'Empty line in a field',
    [':20:REF', ':86:FIRST', '', 'SECOND', '-'],
    'Unexpected empty line on line 3',
  ],
  [
    'Unknown tag',
    [':20:REF', ':NS:22Test GmbH', '-'],
    'Expected a field tag, got ":NS:22Test GmbH" on line 2',
  ],
  [
    'Text block followed by text',
    ['{4::20:REF', '-}'],
    'Expected the text block to start on the next line, got "{4::20:REF" on line 1',
  ],
  ['Unknown block', ['{9:X}{4:', ':20:REF', '-}'], 'Expected a block, got "{9:X}{4:" on line 1'],
  ['Duplicate block', ['{1:A}{1:B}{4:', ':20:REF', '-}'], 'Duplicate block {1: on line 1'],
  ['Trailer without message', ['{5:{CHK:1}}'], 'Unexpected trailer block on line 1'],
  [
    'Next message without end',
    [':20:FIRST', ':20:SECOND', '-'],
    'Expected "-" to end the message, got ":20:" on line 2',
  ],
])('should throw on a file with: %s', (_, lines, error) => {
  expect(() => parse(lines.join('\n'))).toThrow(error)
})

it.each([
  [
    'Missing account',
    [':20:REF', ':28C:1'],
    'Expected an account identification (:25: or :25P:), got :28C: on line 2',
  ],
  [
    'Field 28 of an MT 941',
    [':20:REF', ':25:1', ':28:00002'],
    'Expected a statement number (:28C:), got :28: on line 3',
  ],
  [
    'Missing closing balance',
    [':20:REF', ':25:1', ':28C:1', ':60F:C250101EUR0,'],
    'Expected a closing balance (:62F: or :62M:) in the message that starts on line 1',
  ],
  [
    'Two information fields',
    [
      ':20:REF',
      ':25:1',
      ':28C:1',
      ':60F:C250101EUR0,',
      ':61:250101C0,NTRFNONREF',
      ':86:A',
      ':86:B',
    ],
    'Expected a closing balance (:62F: or :62M:), got :86: on line 7',
  ],
  [
    'Statement line after the closing balance',
    [
      ':20:REF',
      ':25:1',
      ':28C:1',
      ':60F:C250101EUR0,',
      ':62F:C250101EUR0,',
      ':61:250101C0,NTRFNONREF',
    ],
    'Unexpected field :61: on line 6',
  ],
  [
    'Information about the statement of 7 lines',
    [
      ':20:REF',
      ':25:1',
      ':28C:1',
      ':60F:C250101EUR0,',
      ':62F:C250101EUR0,',
      ':86:1\n2\n3\n4\n5\n6\n7',
    ],
    'Expected at most 6 line(s), got 7 on line 6',
  ],
  [
    'Date/time indication without a floor limit',
    [':20:REF', ':25:1', ':28C:1', ':13D:2304291300+0200'],
    'Expected an opening balance or a floor limit (:60F: or :60M: or :34F:), got :13D: on line 4',
  ],
  [
    'Balance in another currency',
    [':20:REF', ':25:1', ':28C:1', ':60F:C250101EUR0,', ':62F:C250101USD0,'],
    'Expected the currency EUR, got USD on line 5',
  ],
  [
    'Statement number with letters',
    [':20:REF', ':25:1', ':28C:A1'],
    'Expected a statement number, got "A1" on line 3',
  ],
  [
    'Statement number of 6 digits',
    [':20:REF', ':25:1', ':28C:123456'],
    'Expected a statement number, got "123456" on line 3',
  ],
  ['Blank reference', [':20:   '], 'Expected a value, got "" on line 1'],
  ['Reference of 2 lines', [':20:REF', 'MORE'], 'Expected at most 1 line(s), got 2 on line 1'],
  ['Reference that starts with a slash', [':20:/REF'], 'got "/REF" on line 1'],
  ['Reference that ends with a slash', [':20:REF/'], 'got "REF/" on line 1'],
  ['Related reference with 2 slashes', [':20:REF', ':21:A//B'], 'got "A//B" on line 2'],
  // Option P has the identifier code on the next line, the field without an option doesn't
  [
    'Identifier code without option P',
    [':20:REF', ':25:NL41INGB0751121886', 'INGBNL2A'],
    'Expected at most 1 line(s), got 2 on line 2',
  ],
  [
    'Option P without identifier code',
    [':20:REF', ':25P:NL41INGB0751121886'],
    'Expected an account and identifier code, got "NL41INGB0751121886" on line 2',
  ],
  [
    'Identifier code that is not a BIC',
    [':20:REF', ':25P:NL41INGB0751121886', 'ING'],
    'Expected an account and identifier code, got "NL41INGB0751121886\\nING" on line 2',
  ],
  [
    'Balance without mark',
    [':20:REF', ':25:1', ':28C:1', ':60F:250101EUR0,'],
    'Expected a balance, got "250101EUR0," on line 4',
  ],
])('should throw on a message with: %s', (_, lines, error) => {
  expect(() => parse(message(...lines))).toThrow(error)
})

it('should parse a file that starts with a byte order mark', () => {
  let [{ transaction_reference }] = parse(
    '\ufeff' + message(':20:REF', ':25:1', ':28C:1', ':60F:C250101EUR0,', ':62F:C250101EUR0,')
  )

  expect(transaction_reference).toBe('REF')
})

// An error is about the start of a field, the rest is someone's payments
it('should only quote the start of a field in an error', () => {
  let lines = Array.from({ length: 1000 }, (_, i) => `Payment ${i} to Jan Peeters`)

  expect(() => parse(statement([':61:250101C0,NTRFNONREF', `:86:${lines.join('\n')}`]))).toThrow(
    /^Expected at most 6 line\(s\), got 1000 on line 6$/
  )
  expect(() =>
    parse(statement([`:61:250101C0,NTRFNONREF${'X'.repeat(1000)}`, 'more', 'and more']))
  ).toThrow(/^Expected at most 2 lines, got 3 on line 5$/)
  expect(() => parse(message(':20:REF', ':25:1', ':28C:1', `:60F:${'X'.repeat(1000)}`))).toThrow(
    `Expected a balance, got "${'X'.repeat(40)}…" on line 4`
  )
})

// 999999999999,00 is the largest amount in 15 characters with 2 decimals. Ten of them are more than
// Number.MAX_SAFE_INTEGER thousandths, where 0,001 is lost, so the debits would bring the total back
// to 0 instead of 0,001.
it('should throw when the statement lines add up past the safe integers', () => {
  let lines = [
    ...Array.from({ length: 10 }, () => ':61:250101C999999999999,00NTRFNONREF'),
    ...Array.from({ length: 10 }, () => ':61:250101D999999999999,00NTRFNONREF'),
  ]

  expect(() =>
    parse(
      message(':20:REF', ':25:1', ':28C:1', ':60F:C250101EUR0,001', ...lines, ':62F:C250101EUR0,')
    )
  ).toThrow(
    'Expected the statement lines to add up to a smaller amount in the message that starts on line 1'
  )
})

it('should parse a statement number with its leading zeros', () => {
  let [{ statement_number, sequence_number }] = parse(
    message(':20:REF', ':25:1', ':28C:00002/00001', ':60F:C250101EUR0,', ':62F:C250101EUR0,')
  )

  expect({ statement_number, sequence_number }).toEqual({
    statement_number: '00002',
    sequence_number: '00001',
  })
})

// An MT 942 with the given fields after field 28C
function report(...lines: string[]) {
  return message(':20:REFERENCE', ':25:NL41INGB0751121886', ':28C:1/1', ...lines)
}

it('should parse every field of an interim transaction report', () => {
  // Example 1 of the MT 942 in Swift's Message Reference Guide, page 87
  expect(
    parse(
      message(
        ':20:345678',
        ':21:5678',
        ':25:123-45678',
        ':28C:124/1',
        ':34F:EURD100000,',
        ':34F:EURC50000,',
        ':13D:0906261200+0300',
        ':61:090626D120000,NCOLABCD//12345',
        ':61:090626C55000,NFEX99485//678922',
        ':90D:9EUR210000,',
        ':90C:87EUR385700,'
      )
    )
  ).toEqual([
    {
      type: 'report',
      envelope: null,
      transaction_reference: '345678',
      related_reference: '5678',
      account: { identification: '123-45678', identifier_code: null },
      statement_number: '124',
      sequence_number: '1',
      // Debit Floor Limit: euro 100,000, Credit Floor Limit: euro 50,000
      floor_limits: { currency: 'EUR', debit: 100000000, credit: 50000000 },
      // 26 June 2009, as of 12:00 Noon, in Helsinki
      created_at: '2009-06-26T12:00+03:00',
      transactions: [
        {
          value_date: '2009-06-26',
          entry_date: null,
          mark: 'D',
          funds_code: null,
          amount: -120000000,
          transaction_type: 'N',
          identification_code: 'COL',
          account_owner_reference: 'ABCD',
          account_servicer_reference: '12345',
          supplementary_details: null,
          information: null,
        },
        {
          value_date: '2009-06-26',
          entry_date: null,
          mark: 'C',
          funds_code: null,
          amount: 55000000,
          transaction_type: 'N',
          identification_code: 'FEX',
          account_owner_reference: '99485',
          account_servicer_reference: '678922',
          supplementary_details: null,
          information: null,
        },
      ],
      // Total Debits: 9, euro 210,000. Total Credits: 87, euro 385,700.
      debit_entries: { count: 9, currency: 'EUR', amount: 210000000 },
      credit_entries: { count: 87, currency: 'EUR', amount: 385700000 },
      information: null,
    },
  ])
})

it('should parse an interim transaction report in an envelope', () => {
  // The MT942 example of ING's "Swift MT940 & MT942 reporting formats in InsideBusiness Payments",
  // with field 13D as its description says ING always writes it
  let [parsed] = parse(
    [
      '{1:F01INGBNL2AAXXX0000000000}{2:I942INGBNL2AXXXXN}{4:',
      ':20:ING',
      ':25:NL41INGB0751121886EUR',
      ':28C:1/1',
      ':34F:EUR0,00',
      ':13D:2502101200+0100',
      ':61:2502100210D96760,11NTRFPREF//50410100036537',
      '/TRCD/00200/',
      ':86:/PREF/2502065NL41INGB08186677744022025//REMI/USTD//TOTAAL 21 VZ/',
      ':61:2502100210C1761,76NTRFEREF//50410800117403',
      '/TRCD/00100/',
      ':86:/EREF/250210160028180//CNTP/NL04BNGH0256432194/BNGHNL2G/GEMEENTE',
      'MAASEIK///REMI/USTD//2000012612-84413/',
      ':86:/NAME/Demo customer//BIC/INGBNL2A//SUM/1',
      '/1/96760,11/1761,76/',
      '-}',
    ].join('\r\n')
  )

  expect(parsed).toMatchObject({
    type: 'report',
    envelope: { application_header: 'I942INGBNL2AXXXXN' },
    floor_limits: { currency: 'EUR', debit: 0, credit: 0 },
    created_at: '2025-02-10T12:00+01:00',
    transactions: [
      { mark: 'D', amount: -96760110, supplementary_details: '/TRCD/00200/' },
      { mark: 'C', amount: 1761760, account_servicer_reference: '50410800117403' },
    ],
    debit_entries: null,
    credit_entries: null,
    information: '/NAME/Demo customer//BIC/INGBNL2A//SUM/1\n/1/96760,11/1761,76/',
  })
})

// MT 942 - 8. Field 61, pages 80 and 81: EC = Expected Credit, ED = Expected Debit. RC is a debit entry and RD a
// credit entry, so they count in the debit and the credit totals.
it('should parse the marks of expected entries, and count reversals on the side they book', () => {
  let [parsed] = parse(
    report(
      ':34F:EUR0,',
      ':13D:2502101200+0100',
      ':61:250210EC1,NTRFNONREF',
      ':61:250210ED2,NTRFNONREF',
      ':61:250210RC4,NTRFNONREF',
      ':61:250210RD8,NTRFNONREF',
      ':90D:2EUR6,',
      ':90C:2EUR9,'
    )
  )

  expect(parsed.transactions.map(({ mark, amount }) => [mark, amount])).toEqual([
    ['EC', 1000],
    ['ED', -2000],
    ['RC', -4000],
    ['RD', 8000],
  ])
})

it.each([
  ['EC', ':61:250101EC1,NTRFNONREF'],
  ['ED', ':61:250101ED1,NTRFNONREF'],
])('should throw on the mark %s, of an expected entry, in a statement', (mark, line) => {
  expect(() => parse(statement([line]))).toThrow(
    `Expected one of the marks C, D, RC, RD, got "${mark}" on line 5`
  )
})

it.each([
  [
    'Debit floor limit without a credit floor limit',
    [':34F:EURD0,'],
    'Expected a floor limit without a debit/credit mark, got "EURD0," on line 4',
  ],
  [
    'Credit floor limit first',
    [':34F:EURC0,', ':34F:EURD0,'],
    'Expected a debit floor limit (D), got "EURC0," on line 4',
  ],
  [
    'Two floor limits without marks',
    [':34F:EUR0,', ':34F:EUR0,'],
    'Expected a debit floor limit (D), got "EUR0," on line 4',
  ],
  [
    'Second floor limit for debits',
    [':34F:EURD0,', ':34F:EURD0,'],
    'Expected a credit floor limit (C), got "EURD0," on line 5',
  ],
  [
    'Floor limits in another currency',
    [':34F:EURD0,', ':34F:USDC0,'],
    'Expected the currency EUR, got USD on line 5',
  ],
  ['Floor limit without amount', [':34F:EUR'], 'Expected an amount, got "" on line 4'],
  [
    'Missing date/time indication',
    [':34F:EUR0,', ':61:250101C1,NTRFNONREF'],
    'Expected a date/time indication (:13D:), got :61: on line 5',
  ],
  [
    'Date/time indication without offset',
    [':34F:EUR0,', ':13D:2502101200'],
    'Expected a date, time and offset, got "2502101200" on line 5',
  ],
  [
    'Hour 24',
    [':34F:EUR0,', ':13D:2502102400+0100'],
    'Expected a date, time and offset, got "2502102400+0100" on line 5',
  ],
  [
    'Minute 60',
    [':34F:EUR0,', ':13D:2502101260+0100'],
    'Expected a date, time and offset, got "2502101260+0100" on line 5',
  ],
  // The hour of the offset is in the range of 00 through 13
  [
    'Offset of 14 hours',
    [':34F:EUR0,', ':13D:2502101200+1400'],
    'Expected a date, time and offset, got "2502101200+1400" on line 5',
  ],
  [
    'Offset without a sign',
    [':34F:EUR0,', ':13D:2502101200 0100'],
    'Expected a date, time and offset, got "2502101200 0100" on line 5',
  ],
  [
    'Date that does not exist',
    [':34F:EUR0,', ':13D:2502301200+0100'],
    'Expected a date, got "250230" on line 5',
  ],
  [
    'Debit below the floor limit',
    [':34F:EURD100,', ':34F:EURC10,', ':13D:2502101200+0100', ':61:250210D99,99NTRFNONREF'],
    'Expected an amount of at least the floor limit of 100000, got 99990 on line 7',
  ],
  [
    'Credit below the floor limit',
    [':34F:EURD10,', ':34F:EURC100,', ':13D:2502101200+0100', ':61:250210C99,99NTRFNONREF'],
    'Expected an amount of at least the floor limit of 100000, got 99990 on line 7',
  ],
  [
    'Total in another currency',
    [':34F:EUR0,', ':13D:2502101200+0100', ':90D:0USD0,'],
    'Expected the currency EUR, got USD on line 6',
  ],
  [
    'Total without number',
    [':34F:EUR0,', ':13D:2502101200+0100', ':90C:EUR0,'],
    'Expected a number and sum of entries, got "EUR0," on line 6',
  ],
  [
    'Balance in a report',
    [':34F:EUR0,', ':13D:2502101200+0100', ':62F:C250210EUR0,'],
    'Unexpected field :62F: on line 6',
  ],
  [
    'Statement line after the totals',
    [':34F:EUR0,', ':13D:2502101200+0100', ':90D:0EUR0,', ':61:250210C1,NTRFNONREF'],
    'Unexpected field :61: on line 7',
  ],
])('should throw on a report with: %s', (_, lines, error) => {
  expect(() => parse(report(...lines))).toThrow(error)
})

// The entries below the floor limit aren't in the message, but are in the totals: what isn't in the
// message is the difference between the totals and the entries that are, each one below the floor
// limit
it.each([
  ['every entry', ['D3,', 'D4,'], '2EUR7,', true],
  ['fewer entries than in the message', ['D3,', 'D4,'], '1EUR7,', false],
  ['a smaller sum than the entries in the message', ['D3,', 'D4,'], '2EUR6,99', false],
  ['a larger sum without more entries', ['D3,', 'D4,'], '2EUR7,01', false],
  ['entries that are not in the message, below the floor limit', ['D3,'], '3EUR4,998', true],
  ['entries that are not in the message, at the floor limit', ['D3,'], '3EUR5,', false],
  ['an entry that is not in the message, of zero', ['D3,'], '2EUR3,', true],
  ['a reversal of credit, which is a debit entry', ['RC3,'], '1EUR3,', true],
  ['an expected debit', ['ED3,'], '1EUR3,', true],
  ['a credit', ['C3,'], '1EUR3,', false],
])('should check debit totals with %s', (_, entries, total, valid) => {
  let read = () =>
    parse(
      report(
        ':34F:EURD1,',
        ':34F:EURC1,',
        ':13D:2502101200+0100',
        ...entries.map((entry) => `:61:250210${entry}NTRFNONREF`),
        `:90D:${total}`
      )
    )

  if (valid) {
    expect(read).not.toThrow()
  } else {
    expect(read).toThrow(
      `Expected the debit entries in the message, and the ones below the floor limit of 1000, to make`
    )
  }
})

it('should check credit totals against the credit floor limit', () => {
  let read = (total: string) =>
    parse(
      report(
        ':34F:EURD5,',
        ':34F:EURC1,',
        ':13D:2502101200+0100',
        ':61:250210C3,NTRFNONREF',
        `:90C:${total}`
      )
    )

  expect(read('2EUR3,999')[0]).toMatchObject({ credit_entries: { count: 2, amount: 3999 } })
  expect(() => read('2EUR4,')).toThrow(
    'Expected the credit entries in the message, and the ones below the floor limit of 1000, to make 2 entries of 4000, got 1 of 3000 in the message on line 8'
  )
})

// A floor limit of zero leaves nothing out, so the totals are the entries in the message
it('should check totals without entries below a floor limit of zero', () => {
  expect(() =>
    parse(report(':34F:EUR0,', ':13D:2502101200+0100', ':61:250210D3,NTRFNONREF', ':90D:2EUR3,'))
  ).toThrow(
    'Expected the debit entries in the message, and the ones below the floor limit of 0, to make 2 entries of 3000, got 1 of 3000 in the message on line 7'
  )
})

it('should throw when the entries of a report add up past the safe integers', () => {
  let lines = Array.from({ length: 10 }, () => ':61:250101C999999999999,00NTRFNONREF')

  expect(() =>
    parse(report(':34F:EUR0,', ':13D:2502101200+0100', ...lines, ':90C:10EUR0,'))
  ).toThrow(
    'Expected the statement lines to add up to a smaller amount in the message that starts on line 1'
  )
})

it('should parse a report without statement lines or totals', () => {
  let [parsed] = parse(report(':34F:EUR0,', ':13D:2502101200-0330', ':86:NO MOVEMENTS'))

  expect(parsed).toMatchObject({
    created_at: '2025-02-10T12:00-03:30',
    transactions: [],
    debit_entries: null,
    credit_entries: null,
    information: 'NO MOVEMENTS',
  })
})

it('should parse statements and reports in one file', () => {
  let file = [statement([]), report(':34F:EUR0,', ':13D:2502101200+0100'), statement([])].join('\n')

  expect(parse(file).map(({ type }) => type)).toEqual(['statement', 'report', 'statement'])
})
