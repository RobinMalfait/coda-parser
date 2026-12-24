import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { parse, toStatements } from './mt940.ts'

// A card payment in another currency, in the layout of bunq's export, with the original amount and
// the rate on the last line of `:86:`. The expected amounts come from the generated digits.
let payment = fc.record({
  mark: fc.constantFrom('C', 'D'),
  euros: fc.nat({ max: 999_999 }),
  cents: fc.nat({ max: 99 }),
  original: fc.record({
    units: fc.nat({ max: 10 ** 9 }),
    decimals: fc.stringMatching(/^\d{1,3}$/),
    currency: fc.constantFrom('USD', 'GBP', 'PLN', 'EUR'),
  }),
  rate: fc.stringMatching(/^[1-9]\d{0,2}\.\d{1,5}$/),
})

function file({
  mark,
  euros,
  cents,
  original,
  rate,
}: typeof payment extends fc.Arbitrary<infer T> ? T : never) {
  let amount = euros * 100 + cents
  let closing = 100_000_000 + (mark === 'C' ? amount : -amount)
  let money = (hundredths: number) =>
    `${Math.trunc(hundredths / 100)},${`${hundredths % 100}`.padStart(2, '0')}`
  return [
    'BUNQNL2A',
    '940',
    'BUNQNL2A',
    ':20:3f2a9c1b7d4e5a60',
    ':25:NL86BUNQ2000000001 EUR',
    ':28:00002',
    `:60F:C250101EUR${money(100_000_000)}`,
    `:61:2501010101${mark}${money(amount)}NMSCNONREF`,
    ':86:/NAME/Shop/REMI/Card payment',
    `${original.units}.${original.decimals} ${original.currency}, 1 ${original.currency} = ${rate} EUR`,
    `:62F:C250101EUR${money(closing)}`,
    '-',
  ].join('\n')
}

it('should give the original amount the sign of the transaction, in another currency only', () => {
  fc.assert(
    fc.property(payment, (input) => {
      let [statement] = parse(file(input))
      let [{ transactions }] = toStatements([statement])
      let { units, decimals, currency } = input.original
      let thousandths = units * 1000 + Number(decimals.padEnd(3, '0'))

      // bunq writes it without a sign, which the preset's own result keeps
      expect(statement.transactions[0].instructed_amount).toEqual({
        amount: thousandths,
        currency,
        rate: Number(input.rate),
      })
      expect(transactions[0].instructed_amount).toEqual(
        currency === 'EUR'
          ? null
          : {
              amount: input.mark === 'D' ? 0 - thousandths : thousandths,
              currency,
              rate: Number(input.rate),
            }
      )
      // A debit of 0 is 0, not -0
      if (thousandths === 0 && currency !== 'EUR') {
        expect(Object.is(transactions[0].instructed_amount!.amount, 0)).toBe(true)
      }
    })
  )
})

it('should throw on an original amount that is not a safe integer in thousandths', () => {
  fc.assert(
    fc.property(
      payment,
      fc.bigInt({ min: 9_007_199_254_741n, max: 10n ** 20n }),
      (input, units) => {
        let large = file(input).replace(
          `${input.original.units}.${input.original.decimals} `,
          `${units}.${input.original.decimals} `
        )

        expect(() => parse(large)).toThrow('Expected a smaller amount')
      }
    )
  )
})
