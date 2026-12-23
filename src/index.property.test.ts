import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { parse } from '.'

// Writes a record based on the 1-based positions from the specification. This is intentionally
// independent from the offsets used in the parser.
//
// E.g.: `record({ 1: '4', 3: '0001', 7: '0000', 33: 'Hello', 128: '0' })`
function record(zones: Record<number, string>) {
  let line = ''
  for (let [position, value] of Object.entries(zones)) {
    if (line.length >= Number(position)) throw new Error(`Overlapping zone at ${position}`)
    line = line.padEnd(Number(position) - 1) + value
  }
  if (line.length !== 128) throw new Error(`Expected 128 characters, got ${line.length}`)
  return line
}

let digits = (length: number) =>
  fc.nat({ max: 10 ** length - 1 }).map((value) => `${value}`.padStart(length, '0'))

let text = (maxLength: number) =>
  fc
    .array(fc.stringMatching(/^[A-Za-z0-9.,/-]{1,12}$/), { maxLength: 20 })
    .map((words) => words.join(' ').slice(0, maxLength).trim())

let date = fc
  .date({ min: new Date('2000-01-01'), max: new Date('2099-12-31'), noInvalidDate: true })
  .map((value) => {
    let [year, month, day] = value.toISOString().slice(0, 10).split('-')
    return { zone: `${day}${month}${year.slice(2)}`, value: new Date(`${year}-${month}-${day}`) }
  })

// Amounts are 12 positions + 3 decimals
let amount = fc.integer({ min: -(10 ** 12), max: 10 ** 12 }).map((thousandths) => ({
  sign: thousandths < 0 ? '1' : '0',
  zone: `${Math.abs(thousandths)}`.padStart(15, '0'),
  value: thousandths / 1_000,
}))

let statement = fc
  .record({
    date,
    name: text(26),
    number: digits(12),
    sequence: digits(3),
    old: amount,
    new: amount,
    movements: fc.array(fc.record({ amount, date, communication: text(53) }), { maxLength: 5 }),
    messages: fc.array(text(80), { maxLength: 3 }),
  })
  .map((input) => ({
    input,
    lines: [
      record({
        1: '0',
        2: '0000',
        6: input.date.zone,
        12: '000',
        15: '05',
        35: input.name.padEnd(26),
        72: '0'.repeat(11),
        84: '00000',
        128: '2',
      }),
      record({
        1: '1',
        2: '0',
        3: input.sequence,
        6: input.number,
        19: 'EUR',
        43: input.old.sign,
        44: input.old.zone,
        59: input.date.zone,
        65: input.name.padEnd(26),
        126: input.sequence,
      }),
      ...input.movements.map((movement, i) =>
        record({
          1: '2',
          2: '1',
          3: `${i + 1}`.padStart(4, '0'),
          7: '0000',
          11: 'REF',
          32: movement.amount.sign,
          33: movement.amount.zone,
          48: movement.date.zone,
          54: '00150000',
          62: '0',
          63: movement.communication.padEnd(53),
          116: movement.date.zone,
          122: input.sequence,
          125: '0',
          126: '0',
          128: '0',
        })
      ),
      record({
        1: '8',
        2: input.sequence,
        5: input.number,
        18: 'EUR',
        42: input.new.sign,
        43: input.new.zone,
        58: input.date.zone,
        128: input.messages.length > 0 ? '1' : '0',
      }),
      ...input.messages.map((message, i) =>
        record({
          1: '4',
          3: `${i + 1}`.padStart(4, '0'),
          7: '0000',
          33: message.padEnd(80),
          128: i + 1 < input.messages.length ? '1' : '0',
        })
      ),
      record({ 1: '9', 17: '000000', 23: '0'.repeat(15), 38: '0'.repeat(15), 128: '2' }),
    ],
  }))

it('should parse multiple statements the same way as parsing each statement separately', async () => {
  await fc.assert(
    fc.property(
      fc.array(statement, { minLength: 1, maxLength: 4 }),
      fc.constantFrom('\n', '\r\n'),
      (statements, newline) => {
        let files = statements.map(({ lines }) => lines.join(newline))

        expect(parse(files.join(newline))).toEqual(files.flatMap((file) => parse(file)))
        expect(parse(files.join(newline))).toHaveLength(statements.length)
      }
    )
  )
})
