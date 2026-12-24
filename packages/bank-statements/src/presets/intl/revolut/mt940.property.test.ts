import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { parse } from './mt940.ts'

// Text as Revolut could write it in `:86:`, also with a `^` that doesn't start a subfield. A line
// doesn't end with a blank, which the MT940 parser trims, and doesn't start like a field or the end of
// the message.
let text = fc
  .stringMatching(/^[A-Za-z0-9.\/^][A-Za-z0-9 .\/^]{0,29}$/)
  .filter((value) => !/\^\d\d/.test(value) && value === value.trimEnd())

// Each subfield starts on its own line with `^` and a number of 2 digits, and can continue on the
// next line. `:86:` has at most 6 lines.
let subfields = fc.array(
  fc.record({
    code: fc.stringMatching(/^\d{2}$/),
    lines: fc.tuple(fc.option(text, { nil: '' }), fc.array(text, { maxLength: 1 })),
  }),
  { minLength: 1, maxLength: 3 }
)

function file(information: string[]) {
  return [
    '{4:',
    ':20:REV1',
    ':25:LT98325000000000000001',
    ':28C:1/1',
    ':60F:C261001EUR500,00',
    ':61:261029D12,50NMSCFORUM GDANSK',
    `:86:${information.join('\n')}`,
    ':62F:C261029EUR487,50',
    '-}',
  ].join('\n')
}

let lines = (fields: typeof subfields extends fc.Arbitrary<infer T> ? T : never) =>
  fields.flatMap(({ code, lines: [first, rest] }) => [`^${code}${first}`, ...rest])

it('should read every subfield exactly once, with its lines', () => {
  fc.assert(
    fc.property(subfields, (fields) => {
      let [{ transactions }] = parse(file(lines(fields)))

      expect(transactions[0].subfields).toEqual(
        fields.map(({ code, lines: [first, rest] }) => ({
          code,
          value: [first, ...rest].join('\n'),
        }))
      )
    })
  )
})

// A merchant could call itself `Promo ^32Someone`, which would set the counterparty if it started a
// subfield
it('should throw on a subfield inside a line', () => {
  fc.assert(
    fc.property(
      subfields,
      fc.nat(),
      fc.nat(),
      fc.stringMatching(/^\d{2}$/),
      (fields, which, position, code) => {
        let information = lines(fields)
        let at = which % information.length
        // After the `^` and the code when the line starts a subfield, anywhere else otherwise
        let start = information[at].startsWith('^') ? 3 : 1
        let i = start + (position % (information[at].length - start + 1))
        fc.pre(i <= information[at].length && i > 0)

        let forged = information[at].slice(0, i) + `^${code}` + information[at].slice(i)
        expect(() => parse(file(information.with(at, forged)))).toThrow(
          'Expected subfields such as ^20…'
        )
      }
    )
  )
})
