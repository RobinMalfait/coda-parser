import { describe, expect, it } from 'vitest'
import { parse } from './mt940.ts'

// Unverified: this follows the layout of a test in an open source project and the description of a
// commercial Odoo module, not a real export. Replace it with an anonymized export once someone shares
// one.
let file = [
  '{4:',
  ':20:REV1',
  ':25:LT98325000000000000001',
  ':28C:1/1',
  ':60F:C261001EUR500,00',
  ':61:261029D12,50NMSCFORUM GDANSK',
  ':86:^20FORUM GDANSK',
  '^22/OCMT/PLN 55.00/RATE/4.40',
  '^23MASTERCARD 516760XXXXXX8298',
  ':62F:C261029EUR487,50',
  '-}',
  // Each currency of the account has its own message
  '{4:',
  ':20:REV2',
  ':25:LT98325000000000000001',
  ':28C:1/1',
  ':60F:C261001GBP0,',
  ':62F:C261029GBP0,',
  '-}',
].join('\n')

describe('Revolut MT940 (unverified)', () => {
  it('should read a statement for each currency, and the subfields of the information', () => {
    let statements = parse(file)

    expect(statements).toMatchObject([
      { opening_balance: { currency: 'EUR' }, closing_balance: { amount: 487500 } },
      { opening_balance: { currency: 'GBP' }, transactions: [] },
    ])
    expect(statements[0].transactions).toMatchObject([
      {
        amount: -12500,
        account_owner_reference: 'FORUM GDANSK',
        subfields: [
          { code: '20', value: 'FORUM GDANSK' },
          { code: '22', value: '/OCMT/PLN 55.00/RATE/4.40' },
          { code: '23', value: 'MASTERCARD 516760XXXXXX8298' },
        ],
      },
    ])
  })

  it('should keep a line break inside a subfield', () => {
    let [{ transactions }] = parse(file.replace('^20FORUM GDANSK', '^20FORUM\nGDANSK'))

    expect(transactions[0].subfields[0]).toEqual({ code: '20', value: 'FORUM\nGDANSK' })
  })

  it('should throw on information without subfields', () => {
    expect(() => parse(file.replace('^20FORUM GDANSK', 'FORUM GDANSK'))).toThrow(
      'Expected subfields such as ^20…, got "FORUM GDANSK\\n^22/OCMT/PLN 55.00/RATE/4.40\\n^23MASTERCARD 516760XXXXXX8298" in transaction 1 of statement 1'
    )
  })
})
