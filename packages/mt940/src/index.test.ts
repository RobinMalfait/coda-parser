import { expect, it } from 'vitest'
import { parse } from '.'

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
  )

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
  )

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
    'Field of an MT 942',
    [':20:REF', ':25:1', ':28C:1', ':13D:2304291300+0200'],
    'Expected an opening balance (:60F: or :60M:), got :13D: on line 4',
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
