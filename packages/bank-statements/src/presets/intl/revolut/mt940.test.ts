import { describe, expect, it } from 'vitest'
import { parse, toStatements } from './mt940.ts'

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
      'Expected subfields such as ^20…, got "FORUM GDANSK\\n^22/OCMT/PLN 55.00/RATE/4.4…" in transaction 1 of statement 1'
    )
  })

  it('should throw on a subfield inside a line, which could be part of a name', () => {
    let forged = file.replace(
      '^23MASTERCARD 516760XXXXXX8298',
      '^20Promo ^32Someone Else\n^32Jan Kowalski'
    )

    expect(() => parse(forged)).toThrow(
      'Expected subfields such as ^20…, got "^20FORUM GDANSK\\n^22/OCMT/PLN 55.00/RATE/…" in transaction 1 of statement 1'
    )
  })

  it('should keep a ^ that does not start a subfield in the value', () => {
    let [{ transactions }] = parse(file.replace('^20FORUM GDANSK', '^20FORUM ^_^ GDANSK'))

    expect(transactions[0].subfields[0]).toEqual({ code: '20', value: 'FORUM ^_^ GDANSK' })
  })

  it('should map to the shared statements, with the counterparty of subfields 32 and 38', () => {
    let transfer = file.replace(
      '^23MASTERCARD 516760XXXXXX8298',
      '^32Jan Kowalski\n^38PL61 1090 1014 0000 0712 1981 2874'
    )
    let [{ account, transactions }] = toStatements(parse(transfer))

    expect(account).toEqual({
      number: 'LT98325000000000000001',
      iban: 'LT98325000000000000001',
      bic: null,
      currency: 'EUR',
    })
    expect(transactions[0].counterparty).toEqual({
      name: 'Jan Kowalski',
      account: {
        number: 'PL61 1090 1014 0000 0712 1981 2874',
        iban: 'PL61109010140000071219812874',
        bic: null,
        currency: null,
      },
      address: null,
      ultimate: null,
    })
  })

  it('should leave out an account in subfield 38 that is not an IBAN', () => {
    let transfer = file.replace(
      '^23MASTERCARD 516760XXXXXX8298',
      '^32Jan Kowalski\n^38PL61109010140000071219812875'
    )
    let [{ transactions }] = toStatements(parse(transfer))

    expect(transactions[0].counterparty).toMatchObject({ name: 'Jan Kowalski', account: null })
  })

  it('should leave the counterparty empty without subfields 32 and 38', () => {
    let [{ transactions }] = toStatements(parse(file))

    expect(transactions[0].counterparty).toMatchObject({ name: null, account: null })
  })
})
