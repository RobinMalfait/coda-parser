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
let amount = fc.integer({ min: -(10 ** 15 - 1), max: 10 ** 15 - 1 }).map((thousandths) => ({
  sign: thousandths < 0 ? '1' : '0',
  zone: `${Math.abs(thousandths)}`.padStart(15, '0'),
  value: thousandths,
}))

let transaction = fc.record({
  amount,
  date,
  reference: text(21),
  communication: text(53 + 53 + 43),
  customer_reference: text(35),
  counterparty: fc.record({
    name: text(35),
    number: fc.stringMatching(/^([A-Z0-9]{1,34})?$/),
    currency: fc.constantFrom('EUR', 'USD', ''),
  }),
  // Up to 3.1 (73 characters), 3.2 (105 characters) and 3.3 (90 characters)
  information: fc.array(text(73 + 105 + 90), { maxLength: 2 }),
})

// Type 2 = total, type 6 = detail of 2, type 7 = detail of 2 with its own details, type 9 = detail
// of 7
let movement = fc.record({
  transaction,
  details: fc.array(fc.record({ transaction, details: fc.array(transaction, { maxLength: 2 }) }), {
    maxLength: 3,
  }),
})

let statement = fc
  .record({
    date,
    name: text(26),
    number: digits(12),
    sequence: digits(3),
    old: amount,
    new: amount,
    movements: fc.array(movement, { maxLength: 4 }),
    messages: fc.array(text(80 * 3), { maxLength: 3 }),
  })
  .map((input) => {
    let lines = [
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
    ]

    let expectedMovements = input.movements.map((movement, i) => {
      let sequence = `${i + 1}`.padStart(4, '0')
      let detail = 0

      // Writes all records of a single transaction, and returns what we expect to parse
      function write(type: string, input: (typeof movement)['transaction'], details: unknown[]) {
        let id = { 1: '2', 3: sequence, 7: `${detail++}`.padStart(4, '0') }
        let part2 = input.communication.length > 53 || input.customer_reference !== ''
        let part3 =
          input.communication.length > 106 ||
          Object.values(input.counterparty).some((value) => value !== '')
        let link = input.information.length > 0 ? '1' : '0'

        lines.push(
          record({
            ...id,
            2: '1',
            11: input.reference.padEnd(21),
            32: input.amount.sign,
            33: input.amount.zone,
            48: input.date.zone,
            54: `${type}0150000`,
            62: '0',
            63: input.communication.slice(0, 53).padEnd(53),
            116: input.date.zone,
            122: '000',
            125: '0',
            126: part2 || part3 ? '1' : '0',
            128: part2 || part3 ? '0' : link,
          })
        )
        if (part2) {
          lines.push(
            record({
              ...id,
              2: '2',
              11: input.communication.slice(53, 106).padEnd(53),
              64: input.customer_reference.padEnd(35),
              126: part3 ? '1' : '0',
              128: part3 ? '0' : link,
            })
          )
        }
        if (part3) {
          lines.push(
            record({
              ...id,
              2: '3',
              11: input.counterparty.number.padEnd(34) + input.counterparty.currency.padEnd(3),
              48: input.counterparty.name.padEnd(35),
              83: input.communication.slice(106).padEnd(43),
              126: '0',
              128: link,
            })
          )
        }

        for (let information of input.information) {
          let id = { 1: '3', 3: sequence, 7: `${detail++}`.padStart(4, '0') }
          let zones = [information.slice(0, 73), information.slice(73, 178), information.slice(178)]

          lines.push(
            record({
              ...id,
              2: '1',
              11: input.reference.padEnd(21),
              32: `${type}0150000`,
              40: '0',
              41: zones[0].padEnd(73),
              126: zones[1] ? '1' : '0',
              128: '0',
            })
          )
          if (zones[1]) {
            lines.push(
              record({
                ...id,
                2: '2',
                11: zones[1].padEnd(105),
                126: zones[2] ? '1' : '0',
                128: '0',
              })
            )
          }
          if (zones[2]) {
            lines.push(record({ ...id, 2: '3', 11: zones[2].padEnd(90), 126: '0', 128: '0' }))
          }
        }

        return {
          sequence,
          amount: input.amount.value,
          value_date: input.date.value,
          reference_number: input.reference,
          communication: { type: 'unstructured', value: input.communication },
          customer_reference: input.customer_reference,
          counterparty: {
            name: input.counterparty.name,
            account: { number: input.counterparty.number, currency: input.counterparty.currency },
          },
          information: input.information.map((value) => ({
            communication: { type: 'unstructured', value },
          })),
          details,
        }
      }

      // The details are written after their parent, so they are filled in afterwards
      let details: unknown[] = []
      let expected = write(movement.details.length > 0 ? '2' : '0', movement.transaction, details)
      for (let detail of movement.details) {
        let nested: unknown[] = []
        details.push(write(detail.details.length > 0 ? '7' : '6', detail.transaction, nested))
        for (let transaction of detail.details) nested.push(write('9', transaction, []))
      }
      return expected
    })

    lines.push(
      record({
        1: '8',
        2: input.sequence,
        5: input.number,
        18: 'EUR',
        42: input.new.sign,
        43: input.new.zone,
        58: input.date.zone,
        128: input.messages.length > 0 ? '1' : '0',
      })
    )

    input.messages.forEach((message, i) => {
      let zones = message.match(/.{1,80}/g) ?? ['']
      zones.forEach((zone, j) => {
        let last = i === input.messages.length - 1 && j === zones.length - 1
        lines.push(
          record({
            1: '4',
            3: `${i + 1}`.padStart(4, '0'),
            7: `${j}`.padStart(4, '0'),
            33: zone.padEnd(80),
            128: last ? '0' : '1',
          })
        )
      })
    })

    lines.push(record({ 1: '9', 17: '000000', 23: '0'.repeat(15), 38: '0'.repeat(15), 128: '2' }))

    return {
      lines,
      expected: {
        header: { date: input.date.value, account: { name: input.name } },
        balance: {
          old: { balance: input.old.value, sequence_number: input.sequence },
          new: { balance: input.new.value, sequence_number: input.sequence },
        },
        movements: expectedMovements,
        free_communications: input.messages.map((text) => ({ text })),
      },
    }
  })

it('should parse everything that is in a statement, exactly once', async () => {
  await fc.assert(
    fc.property(statement, ({ lines, expected }) => {
      expect(parse(lines.join('\n'))).toMatchObject([expected])
    })
  )
})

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

// Every value in the result, including nested ones
function values(input: unknown): unknown[] {
  if (typeof input !== 'object' || input === null || input instanceof Date) return [input]
  return Object.values(input).flatMap(values)
}

it('should parse every type of structured communication, even when its zones are unused', async () => {
  await fc.assert(
    fc.property(
      statement,
      // Known types, and types that don't exist (yet)
      fc.oneof(fc.integer({ min: 100, max: 127 }), fc.integer({ min: 0, max: 999 })),
      fc.oneof(fc.integer({ min: 1, max: 11 }), fc.integer({ min: 0, max: 999 })),
      fc.constantFrom('0', ' '),
      ({ lines }, movementCode, informationCode, unused) => {
        let codes = [movementCode, informationCode].map((code) => `${code}`.padStart(3, '0'))
        let id = { 3: '9999', 7: '0000' }

        let [{ movements }] = parse(
          [
            lines[0],
            lines[1],
            record({
              ...id,
              1: '2',
              2: '1',
              32: '0',
              33: '0'.repeat(15),
              48: '000000',
              54: '00150000',
              62: '1',
              63: codes[0] + unused.repeat(50),
              116: '010125',
              122: '000',
              125: '0',
              126: '1',
              128: '0',
            }),
            record({ ...id, 1: '2', 2: '2', 11: unused.repeat(53), 126: '1', 128: '0' }),
            record({ ...id, 1: '2', 2: '3', 83: unused.repeat(43), 126: '0', 128: '1' }),
            record({
              ...id,
              1: '3',
              2: '1',
              32: '00150000',
              40: '1',
              41: codes[1] + unused.repeat(70),
              126: '1',
              128: '0',
            }),
            record({ ...id, 1: '3', 2: '2', 11: unused.repeat(105), 126: '1', 128: '0' }),
            record({ ...id, 1: '3', 2: '3', 11: unused.repeat(90), 126: '0', 128: '0' }),
            lines[lines.length - 1],
          ].join('\n')
        )

        for (let value of values(movements)) {
          expect(value).not.toBe(undefined)
          expect(value).not.toBe(NaN)
          if (value instanceof Date) expect(value.getTime()).not.toBe(NaN)
        }
      }
    ),
    { numRuns: 1_000 }
  )
})
