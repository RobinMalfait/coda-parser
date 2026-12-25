import { describe, expect, it } from 'vitest'
import { parse, toStatements } from './mt940.ts'

// Unverified: this follows the layout of one Wise export that an open source project anonymized,
// with made-up accounts and amounts. Replace it with an anonymized export once someone shares one.
let file = [
  '{1:F01TRWIGB2LAXXX0000000000}{2:I940000012345678N}{4:',
  ':20:12345678/26/1',
  ':25:GB31TRWI23145600000001',
  ':28C:1',
  ':60F:C260331JPY0,',
  // The newest transaction comes first
  ':61:260517D51571,FMSCNONREF',
  'CARD-3802617048',
  ':61:260515C100000,FMSCNONREF',
  'TRANSFER-2134191896',
  ':86:/EXCH/43,5034/',
  ':61:260417C269000,FMSCNONREF',
  'TRANSFER-2081544402',
  ':86:/EXCH/44,2099/',
  ':62F:C260630JPY317429,',
  '-}',
].join('\r\n')

describe('Wise MT940 (unverified)', () => {
  it('should read the transaction ids and the exchange rates', () => {
    let [statement] = parse(file)

    expect(statement).toMatchObject({
      envelope: { basic_header: 'F01TRWIGB2LAXXX0000000000' },
      account: { identification: 'GB31TRWI23145600000001' },
      opening_balance: { amount: 0, date: '2026-03-31', currency: 'JPY' },
      closing_balance: { amount: 317429000, date: '2026-06-30', currency: 'JPY' },
    })
    expect(
      statement.transactions.map(({ value_date, amount, id, exchange_rate }) => ({
        value_date,
        amount,
        id,
        exchange_rate,
      }))
    ).toEqual([
      { value_date: '2026-05-17', amount: -51571000, id: 'CARD-3802617048', exchange_rate: null },
      {
        value_date: '2026-05-15',
        amount: 100000000,
        id: 'TRANSFER-2134191896',
        exchange_rate: 43.5034,
      },
      {
        value_date: '2026-04-17',
        amount: 269000000,
        id: 'TRANSFER-2081544402',
        exchange_rate: 44.2099,
      },
    ])
  })

  it.each(['Coffee', 'CARD-38026170A8', 'card-3802617048', 'CARD-'])(
    'should throw on supplementary details that are not a Wise id: %s',
    (id) => {
      expect(() => parse(file.replace('CARD-3802617048', id))).toThrow(
        `Expected a Wise transaction id, got "${id}" in transaction 1 of statement 1`
      )
    }
  )

  it('should throw on an MT942 report, which Wise is not known to export', () => {
    let report = file.replace(':60F:C260331JPY0,', ':34F:JPY0,\r\n:13D:2606301200+0100')

    expect(() => parse(report.replace(':62F:C260630JPY317429,\r\n', ''))).toThrow(
      'Expected an MT 940 statement, got an MT 942 report in statement 1'
    )
  })

  it('should throw on information that is not an exchange rate', () => {
    expect(() => parse(file.replace('/EXCH/43,5034/', 'Top-up'))).toThrow(
      'Expected /EXCH/…/, got "Top-up" in transaction 2 of statement 1'
    )
  })

  it('should map to the shared statements, with the Wise ids as the bank references', () => {
    let [statement] = toStatements(parse(file))

    expect(statement.account).toEqual({
      number: 'GB31TRWI23145600000001',
      iban: 'GB31TRWI23145600000001',
      bic: null,
      currency: 'JPY',
    })
    expect(statement.transactions.map(({ bank_reference }) => bank_reference)).toEqual([
      'CARD-3802617048',
      'TRANSFER-2134191896',
      'TRANSFER-2081544402',
    ])
  })
})
