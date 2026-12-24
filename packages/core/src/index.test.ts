import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { isoDate, isValidCreditorReference, isValidIban, normalizeIban, parseDate, quote } from '.'
import { parseDecimalAmount } from '.'
import { formatStructuredCommunication, parseStructuredCommunication } from './be.ts'

it.each([
  ['1.234,56', ',', 1234560],
  ['1 234,56', ',', 1234560],
  ['1\u00a0234,56', ',', 1234560],
  ['1\u202f234\u202f567,8', ',', 1234567800],
  ['-8,45', ',', -8450],
  ['+5', ',', 5000],
  ['1234567,891', ',', 1234567891],
  ['1,234.56', '.', 1234560],
  ['18.150', '.', 18150],
  ['0.10000', '.', 100],
  ['-0,00', ',', 0],
] as const)('should parse %j with %j as the decimal mark', (value, decimal, expected) => {
  expect(parseDecimalAmount(value, { decimal })).toBe(expected)
})

it.each([
  ['1.23,45', ','], // thousands groups have 3 digits
  ['1.23.456,7', ','],
  ['1.234 567,8', ','], // one kind of thousands separator
  ['1234.567', ','], // a separator after 4 digits
  ['12,3456', ','], // a 4th decimal that isn't 0
  ['1,234,5', '.'],
  ['', ','],
  ['--1', ','],
  ['1,', ','],
  [',5', ','],
  ['1e3', '.'],
  ['99999999999999', '.'], // larger than Number.MAX_SAFE_INTEGER in thousandths
] as const)('should not parse %j with %j as the decimal mark', (value, decimal) => {
  expect(() => parseDecimalAmount(value, { decimal })).toThrow()
})

it('should only quote the start of an amount or a date in an error', () => {
  let value = `1${'0'.repeat(200)}x`

  expect(() => parseDecimalAmount(value, { decimal: ',' })).toThrow(
    `Expected an amount, got "1${'0'.repeat(39)}…"`
  )
  expect(() => parseDate(value, { order: 'DMY', separator: '/' })).toThrow(
    `Expected a date like DD/MM/YYYY, got "1${'0'.repeat(39)}…"`
  )
})

it('should parse every amount the way a bank formats it', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: -(10 ** 13), max: 10 ** 13 }),
      fc.constantFrom(',', '.'),
      fc.constantFrom(null, 'mark', ' ', '\u00a0', '\u202f'),
      fc.integer({ min: 0, max: 3 }),
      fc.boolean(),
      (thousandths, decimal, grouping, extraZeros, plus) => {
        // Written independently of the parser: whole units, grouped from the right
        let units = String(Math.floor(Math.abs(thousandths) / 1000))
        let separator = grouping === 'mark' ? (decimal === ',' ? '.' : ',') : grouping
        if (separator !== null) units = units.replace(/\B(?=(\d{3})+$)/g, separator)
        let fraction =
          String(Math.abs(thousandths) % 1000).padStart(3, '0') + '0'.repeat(extraZeros)
        let sign = thousandths < 0 ? '-' : plus ? '+' : ''

        expect(parseDecimalAmount(`${sign}${units}${decimal}${fraction}`, { decimal })).toBe(
          thousandths
        )
      }
    )
  )
})

it('should agree with the calendar on which dates exist', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1000, max: 9999 }),
      fc.integer({ min: 0, max: 13 }),
      fc.integer({ min: 0, max: 32 }),
      (year, month, day) => {
        let date = new Date(Date.UTC(year, month - 1, day))
        let exists =
          date.getUTCFullYear() === year &&
          date.getUTCMonth() === month - 1 &&
          date.getUTCDate() === day
        if (exists) {
          expect(isoDate(year, month, day)).toBe(date.toISOString().slice(0, 10))
        } else {
          expect(() => isoDate(year, month, day)).toThrow()
        }
      }
    )
  )
})

it.each([
  ['3/01/2026', 'DMY', '/', '2026-01-03'], // KBC
  ['25.12.2026', 'DMY', '.', '2026-12-25'], // Keytrade
  ['21-05-2024', 'DMY', '-', '2024-05-21'], // Triodos
  ['12/25/2026', 'MDY', '/', '2026-12-25'],
  ['2026-02-28', 'YMD', '-', '2026-02-28'],
  ['29/02/2024', 'DMY', '/', '2024-02-29'],
] as const)('should parse %j as %j', (value, order, separator, expected) => {
  expect(parseDate(value, { order, separator })).toBe(expected)
})

it.each([
  ['29/02/2026', 'DMY', '/'], // not a leap year
  ['12/25/2026', 'DMY', '/'], // there is no 25th month
  ['3/01/26', 'DMY', '/'], // the year needs 4 digits
  ['003/01/2026', 'DMY', '/'],
  ['03-01-2026', 'DMY', '/'],
  ['03/01/2026 10:00', 'DMY', '/'],
  ['', 'YMD', '-'],
] as const)('should not parse %j', (value, order, separator) => {
  expect(() => parseDate(value, { order, separator })).toThrow()
})

// Published examples: ISO 13616 and the European Committee for Banking Standards' register
let ibans = [
  'BE68539007547034',
  'GB82WEST12345698765432',
  'NL91ABNA0417164300',
  'DE89370400440532013000',
]

it.each(ibans)('should accept the IBAN %s', (iban) => {
  expect(isValidIban(iban)).toBe(true)
})

it('should normalize IBANs as people write them', () => {
  expect(normalizeIban(' be68 5390\u00a00754 7034 ')).toBe('BE68539007547034')
})

// ISO 7064 MOD 97-10 detects every single changed character and every swap of two adjacent ones
it('should reject an IBAN with one character changed or two adjacent ones swapped', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...ibans),
      fc.nat(),
      fc.constantFrom(...'0123456789'),
      fc.boolean(),
      (iban, at, digit, swap) => {
        let i = 2 + (at % (iban.length - 3))
        let changed = swap
          ? iban.slice(0, i) + iban[i + 1] + iban[i] + iban.slice(i + 2)
          : iban.slice(0, i) + digit + iban.slice(i + 1)
        // The guarantee is for digits: a letter is written as two of them
        fc.pre(/\d/.test(iban[i]) && (!swap || /\d/.test(iban[i + 1])) && changed !== iban)
        expect(isValidIban(changed)).toBe(false)
      }
    )
  )
})

// These have valid check digits, but a digit in their country code
it.each([
  '',
  '1E29539007547034',
  'B138539007547034',
  'BE6853900754703X4',
  'be68539007547034',
  'BE68 5390 0754 7034',
])('should not accept %j as an IBAN', (value) => {
  expect(isValidIban(value)).toBe(false)
})

// ISO 7064 MOD 97-10 only computes the check digits 02 to 98. `00`, `01` and `99` leave the same
// remainder as the check digits 97 apart, which are the right ones for these.
it.each([
  ['BE00000000000002', 'BE97000000000002'],
  ['BE01000000000081', 'BE98000000000081'],
  ['BE99000000000063', 'BE02000000000063'],
])('should not accept %s, only %s', (invalid, valid) => {
  expect(isValidIban(invalid)).toBe(false)
  expect(isValidIban(valid)).toBe(true)
})

it('should only accept the check digits 02 to 98 in a creditor reference', () => {
  expect(isValidCreditorReference('RF0072')).toBe(false)
  expect(isValidCreditorReference('RF9772')).toBe(true)
})

// The example from ISO 11649
it('should accept a creditor reference', () => {
  expect(isValidCreditorReference('RF18539007547034')).toBe(true)
  expect(isValidCreditorReference('RF18539007547035')).toBe(false)
  expect(isValidCreditorReference('RF19539007547034')).toBe(false)
})

// From the examples in Febelfin's CAMT.053 guidelines
it.each(['111050940656', '111050940858', '+++111/0509/40656+++', '***111/0509/40858***'])(
  'should accept the structured communication %j',
  (value) => {
    expect(parseStructuredCommunication(value)).toBe(value.replace(/\D/g, ''))
  }
)

it.each([
  '+++111/0509/40656***', // different delimiters
  '+++111/0509/40656', // only one delimiter
  '++111/0509/40656++',
  '1110/509/40656', // a slash after the 4th digit
  '111//0509/40656',
  '11105094065', // 11 digits
  '1110509406566',
])('should not accept %j as a structured communication', (value) => {
  expect(parseStructuredCommunication(value)).toBe(null)
})

it('should only accept one pair of check digits for each structured communication', () => {
  fc.assert(
    fc.property(fc.stringMatching(/^\d{10}$/), (body) => {
      let valid = Array.from({ length: 100 }, (_, i) => body + String(i).padStart(2, '0')).filter(
        (digits) => parseStructuredCommunication(digits) !== null
      )
      expect(valid).toHaveLength(1)
    })
  )
})

it('should use 97 as the check digits when the remainder is 0', () => {
  // 0000000097 is 97 × 1, so its remainder is 0
  expect(parseStructuredCommunication('000000009797')).toBe('000000009797')
  expect(parseStructuredCommunication('000000009700')).toBe(null)
})

it('should format a structured communication', () => {
  expect(formatStructuredCommunication('111050940656')).toBe('+++111/0509/40656+++')
  expect(() => formatStructuredCommunication('111050940657')).toThrow()
})

it('should quote a value, cut to its start', () => {
  expect(quote('BE68539007547034')).toBe('"BE68539007547034"')
  expect(quote('/NAME/Jan Peeters/REMI/Invoice 2025-001 for December\n17.98 USD')).toBe(
    '"/NAME/Jan Peeters/REMI/Invoice 2025-001 …"'
  )
  expect(quote('a\nb')).toBe('"a\\nb"')
})

// ISO 7064 MOD 97-10, written with a BigInt instead of one character at a time: the check digits are
// 98 minus the remainder of the reference with `00` as its check digits and the first 4 characters
// moved to the end
function checkDigits(prefix: string, body: string) {
  let numeric = [...`${body}${prefix}00`]
    .map((char) => (/\d/.test(char) ? char : `${char.charCodeAt(0) - 55}`))
    .join('')
  return `${98n - (BigInt(numeric) % 97n)}`.padStart(2, '0')
}

it('should accept exactly one pair of check digits for each IBAN and creditor reference', () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.tuple(fc.stringMatching(/^[A-Z]{2}$/), fc.stringMatching(/^[A-Z0-9]{1,30}$/)),
        fc.tuple(fc.constant('RF'), fc.stringMatching(/^[A-Z0-9]{1,21}$/))
      ),
      ([prefix, body]) => {
        let isValid = (value: string) =>
          prefix === 'RF' ? isValidCreditorReference(value) : isValidIban(value)
        let valid = Array.from({ length: 100 }, (_, i) => String(i).padStart(2, '0')).filter(
          (check) => isValid(`${prefix}${check}${body}`)
        )

        expect(valid).toEqual([checkDigits(prefix, body)])
        expect(Number(valid[0])).toBeGreaterThanOrEqual(2)
        expect(Number(valid[0])).toBeLessThanOrEqual(98)
      }
    )
  )
})

it('should quote the first 40 characters of a value', () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200, unit: 'binary' }), (value) => {
      let quoted = JSON.parse(quote(value)) as string

      if (value.length <= 40) {
        expect(quoted).toBe(value)
      } else {
        expect(quoted).toBe(`${value.slice(0, 40)}…`)
      }
    })
  )
})

it('should read an amount or a date, or throw an error that quotes at most 40 characters', () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.string({ maxLength: 500 }),
        fc.stringMatching(/^[-+]?[0-9 .,]{0,500}$/),
        fc.stringMatching(/^[0-9/]{0,500}$/)
      ),
      fc.constantFrom(',', '.'),
      (value, decimal) => {
        for (let read of [
          () => parseDecimalAmount(value, { decimal }),
          () => parseDate(value, { order: 'DMY', separator: '/' }),
        ]) {
          let result
          try {
            result = read()
          } catch (error) {
            let [, quoted] = (error as Error).message.split(/got (?=")/)
            expect([...(JSON.parse(quoted) as string)].length).toBeLessThanOrEqual(41)
            continue
          }
          // A zero amount is 0, never -0
          if (typeof result === 'number') expect(Object.is(result, -0)).toBe(false)
        }
      }
    )
  )
})
