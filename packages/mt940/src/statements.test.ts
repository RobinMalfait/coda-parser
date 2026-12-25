import { describe, expect, it } from 'vitest'
import { parse, sniff, toStatements } from '.'

// The field examples of ING's "Swift MT940 & MT942 reporting formats in InsideBusiness Payments"
let ing = [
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
  ':61:2502110211RD99,NCHGNONREF',
  ':62M:C250211EUR3698,10',
  '-}{5:{CHK:9D8A5B7E2C41}}',
].join('\r\n')

// A statement for the account in field 25, which opens and closes with a balance of 0
function statement(account: string) {
  return [
    ':20:REFERENCE',
    `:25:${account}`,
    ':28C:1',
    ':60F:C250210EUR0,',
    ':62F:C250210EUR0,',
    '-',
  ].join('\n')
}

describe('toStatements', () => {
  it('should map every field that MT940 has', () => {
    let parsed = parse(ing)

    expect(toStatements(parsed)).toEqual([
      {
        account: {
          number: 'NL41INGB0751121886EUR',
          iban: 'NL41INGB0751121886',
          bic: 'INGBNL2A',
          currency: 'EUR',
        },
        sequence: '28/1',
        created_at: null,
        opening_balance: { amount: 1799550, currency: 'EUR', date: '2025-02-10' },
        closing_balance: { amount: 3698100, currency: 'EUR', date: '2025-02-11' },
        transactions: [
          {
            amount: 1799550,
            currency: 'EUR',
            status: 'booked',
            booking_date: '2025-02-10',
            value_date: '2025-02-10',
            bank_reference: 'ABCDE99999',
            end_to_end_id: null,
            mandate_id: null,
            creditor_id: null,
            code: { iso: null, proprietary: { issuer: 'SWIFT', code: 'NTRF' } },
            purpose: null,
            category_purpose: null,
            return: null,
            instructed_amount: null,
            counterparty: { name: null, account: null, address: null, ultimate: null },
            communication: {
              type: 'unstructured',
              value:
                '/IREF/MAIN100//CNTP/NL41INGB0751121812/INGBNL2AXXX/BIERVERBO\nND N.V.///REMI/USTD//2510000/',
            },
            details: [],
            source: parsed[0].transactions[0],
          },
          {
            amount: 99000,
            currency: 'EUR',
            status: 'booked',
            booking_date: '2025-02-11',
            value_date: '2025-02-11',
            bank_reference: null,
            end_to_end_id: null,
            mandate_id: null,
            creditor_id: null,
            code: { iso: null, proprietary: { issuer: 'SWIFT', code: 'NCHG' } },
            purpose: null,
            category_purpose: null,
            return: { type: 'reversal', reason: null },
            instructed_amount: null,
            counterparty: { name: null, account: null, address: null, ultimate: null },
            communication: null,
            details: [],
            source: parsed[0].transactions[1],
          },
        ],
        source: parsed[0],
      },
    ])
  })

  it('should map a report without balances, and leave out its expected entries', () => {
    let parsed = parse(
      [
        ':20:REFERENCE',
        ':25:NL41INGB0751121886EUR',
        ':28C:3/1',
        ':34F:EUR0,',
        ':13D:2502101200+0100',
        ':61:2502100210D99,NCHGNONREF',
        ':61:250211EC1799,55NTRFEREF//ABCDE99999',
        '-',
      ].join('\n')
    )

    expect(toStatements(parsed)).toEqual([
      {
        account: {
          number: 'NL41INGB0751121886EUR',
          iban: 'NL41INGB0751121886',
          bic: null,
          currency: 'EUR',
        },
        sequence: '3/1',
        created_at: '2025-02-10',
        opening_balance: null,
        closing_balance: null,
        transactions: [
          {
            amount: -99000,
            currency: 'EUR',
            status: 'booked',
            booking_date: '2025-02-10',
            value_date: '2025-02-10',
            bank_reference: null,
            end_to_end_id: null,
            mandate_id: null,
            creditor_id: null,
            code: { iso: null, proprietary: { issuer: 'SWIFT', code: 'NCHG' } },
            purpose: null,
            category_purpose: null,
            return: null,
            instructed_amount: null,
            counterparty: { name: null, account: null, address: null, ultimate: null },
            communication: null,
            details: [],
            source: parsed[0].transactions[0],
          },
        ],
        source: parsed[0],
      },
    ])
  })

  it('should keep the statement number without a sequence number', () => {
    let [{ sequence }] = toStatements(parse(statement('NL41INGB0751121886')))

    expect(sequence).toBe('1')
  })

  it.each([
    ['an IBAN', 'NL41INGB0751121886', 'NL41INGB0751121886'],
    ['an IBAN in groups of 4', 'NL41 INGB 0751 1218 86', 'NL41INGB0751121886'],
    ['an IBAN and the currency', 'NL86BUNQ2000000001 EUR', 'NL86BUNQ2000000001'],
    ['an IBAN, a slash and the currency', 'BE68539007547034/EUR', 'BE68539007547034'],
    ['an IBAN with wrong check digits', 'NL41INGB0751121812', null],
    ['an IBAN and another currency', 'NL41INGB0751121886USD', null],
    ['an account number', '006000117654321', null],
  ])('should read the IBAN of %s', (_, account, iban) => {
    let [mapped] = toStatements(parse(statement(account)))

    expect(mapped.account).toEqual({ number: account, iban, bic: null, currency: 'EUR' })
  })
})

describe('sniff', () => {
  it.each([
    ['a message', statement('NL41INGB0751121886')],
    ['a message in an envelope', ing],
    [
      'a message with a header of its own',
      `BUNQNL2A\n940\nBUNQNL2A\n${statement('NL41INGB0751121886')}`,
    ],
    ['a file that ends after the opening balance', ':20:REFERENCE\n:60F:C250210EUR0,'],
    ['an intermediate opening balance', statement('NL41INGB0751121886').replace(':60F:', ':60M:')],
    ['a file with a byte order mark', `\ufeff${statement('NL41INGB0751121886')}`],
    [
      'an interim transaction report',
      ':20:REFERENCE\n:25:NL41INGB0751121886\n:28C:1\n:34F:EUR0,\n:13D:2502101200+0100\n-',
    ],
  ])('should recognize %s', (_, file) => {
    expect(sniff(file)).toBe(true)
  })

  it.each([
    [
      'a CODA file',
      '0000002012612005        0000000000ACME NV                   KREDBEBB   00000000000 00000                                       2',
    ],
    [
      'a CAMT file',
      '<?xml version="1.0"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">',
    ],
    ['a CSV file', 'Datum;Bedrag;Omschrijving\n10/02/2025;-12,50;:20: and :60F:'],
    ['a message without opening balance', ':20:REFERENCE\n:25:NL41INGB0751121886\n:28C:1\n-'],
    ['an opening balance before the reference', ':60F:C250210EUR0,\n:20:REFERENCE'],
    ['a floor limit before the reference', ':34F:EUR0,\n:20:REFERENCE'],
    ['tags that are not at the start of a line', ' :20:REFERENCE\n :60F:C250210EUR0,'],
    ['an empty file', ''],
  ])('should not recognize %s', (_, file) => {
    expect(sniff(file)).toBe(false)
  })
})
