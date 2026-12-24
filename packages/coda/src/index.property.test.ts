import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { parse, sniff, stringify, toStatements } from '.'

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
    return { zone: `${day}${month}${year.slice(2)}`, value: `${year}-${month}-${day}` }
  })

// Amounts are 12 positions + 3 decimals
function toAmount(thousandths: number) {
  return {
    sign: thousandths < 0 ? '1' : '0',
    zone: `${Math.abs(thousandths)}`.padStart(15, '0'),
    value: thousandths,
  }
}
let amount = fc.integer({ min: -(10 ** 15 - 1), max: 10 ** 15 - 1 }).map(toAmount)

// Account number and currency code, the layout depends on the account structure
let account = fc.oneof(
  fc
    .record({
      number: digits(12),
      qualification_code: digits(1),
      country: fc.constantFrom('BE', ''),
      extension_zone: text(15),
    })
    .map((value) => ({
      type: 0,
      zone: `${value.number} EUR${value.qualification_code}${value.country.padEnd(2)}   ${value.extension_zone.padEnd(15)}`,
      value: { ...value, currency: 'EUR' },
    })),
  fc
    .record({ number: fc.stringMatching(/^[A-Z0-9]{1,31}$/), extension_zone: text(3) })
    .map((value) => ({
      type: 2,
      zone: `${value.number.padEnd(31)}${value.extension_zone.padEnd(3)}USD`,
      value: { ...value, currency: 'USD' },
    })),
  fc.tuple(fc.constantFrom(1, 3), fc.stringMatching(/^[A-Z0-9]{1,34}$/)).map(([type, number]) => ({
    type,
    zone: `${number.padEnd(34)}USD`,
    value: { number, currency: 'USD' },
  }))
)

let transaction = fc.record({
  entry_date: date,
  code: digits(2 + 2 + 3),
  sequence_number: digits(3),
  globalisation_code: digits(1),
  bic: text(11),
  r_transaction_type: fc.constantFrom('', '1', '2', '3', '4', '5'),
  r_reason: text(4),
  category_purpose: text(4),
  purpose: text(4),
  amount: fc.integer({ min: -(10 ** 14), max: 10 ** 14 }).map(toAmount),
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
    bank: digits(3),
    duplicate: fc.boolean(),
    file_reference: text(10),
    addressee: text(26),
    bic: text(11),
    identification_number: digits(11),
    external_application_code: digits(5),
    transaction_reference: text(16),
    related_reference: text(16),
    account,
    name: text(26),
    description: text(35),
    coda_sequence: digits(3),
    // The new balance has to fit as well
    old: fc.record({
      amount: fc.integer({ min: -(10 ** 14), max: 10 ** 14 }).map(toAmount),
      date,
      sequence: digits(3),
    }),
    // An empty file doesn't have a new balance
    new: fc.option(fc.record({ date, sequence: digits(3) })),
    // The sum of all amounts has to fit in the trailer record
    movements: fc.array(movement, { maxLength: 4 }),
    messages: fc.array(text(80 * 3), { maxLength: 3 }),
  })
  // Only an empty file doesn't have a new balance
  .filter((input) => input.new !== null || input.movements.length + input.messages.length === 0)
  .map((input) => {
    let newBalance = toAmount(
      input.movements.reduce(
        (total, { transaction }) => total + transaction.amount.value,
        input.old.amount.value
      )
    )
    let lines = [
      record({
        1: '0',
        2: '0000',
        6: input.date.zone,
        12: input.bank,
        15: '05',
        17: input.duplicate ? 'D' : ' ',
        25: input.file_reference.padEnd(10),
        35: input.addressee.padEnd(26),
        61: input.bic.padEnd(11),
        72: input.identification_number,
        84: input.external_application_code,
        89: input.transaction_reference.padEnd(16),
        105: input.related_reference.padEnd(16),
        128: '2',
      }),
      record({
        1: '1',
        2: `${input.account.type}`,
        3: input.old.sequence,
        6: input.account.zone,
        43: input.old.amount.sign,
        44: input.old.amount.zone,
        59: input.old.date.zone,
        65: input.name.padEnd(26),
        91: input.description.padEnd(35),
        126: input.coda_sequence,
      }),
    ]

    let expectedMovements = input.movements.map((movement, i) => {
      let sequence = `${i + 1}`.padStart(4, '0')
      let detail = 0

      // Writes all records of a single transaction, and returns what we expect to parse
      function write(type: string, input: (typeof movement)['transaction'], details: unknown[]) {
        let id = { 1: '2', 3: sequence, 7: `${detail++}`.padStart(4, '0') }
        let part2 =
          input.communication.length > 53 ||
          [
            input.customer_reference,
            input.bic,
            input.r_transaction_type,
            input.r_reason,
            input.category_purpose,
            input.purpose,
          ].some((value) => value !== '')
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
            54: `${type}${input.code}`,
            62: '0',
            63: input.communication.slice(0, 53).padEnd(53),
            116: input.entry_date.zone,
            122: input.sequence_number,
            125: input.globalisation_code,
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
              99: input.bic.padEnd(11),
              113: input.r_transaction_type.padEnd(1),
              114: input.r_reason.padEnd(4),
              118: input.category_purpose.padEnd(4),
              122: input.purpose.padEnd(4),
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

        for (let [i, information] of input.information.entries()) {
          let link = i + 1 < input.information.length ? '1' : '0'
          let id = { 1: '3', 3: sequence, 7: `${detail++}`.padStart(4, '0') }
          let zones = [information.slice(0, 73), information.slice(73, 178), information.slice(178)]

          lines.push(
            record({
              ...id,
              2: '1',
              11: input.reference.padEnd(21),
              32: `${type}${input.code}`,
              40: '0',
              41: zones[0].padEnd(73),
              126: zones[1] ? '1' : '0',
              128: zones[1] ? '0' : link,
            })
          )
          if (zones[1]) {
            lines.push(
              record({
                ...id,
                2: '2',
                11: zones[1].padEnd(105),
                126: zones[2] ? '1' : '0',
                128: zones[2] ? '0' : link,
              })
            )
          }
          if (zones[2]) {
            lines.push(record({ ...id, 2: '3', 11: zones[2].padEnd(90), 126: '0', 128: link }))
          }
        }

        return {
          sequence,
          amount: input.amount.value,
          value_date: input.date.value,
          entry_date: input.entry_date.value,
          transaction_code: {
            type,
            family: input.code.slice(0, 2),
            transaction: input.code.slice(2, 4),
            category: input.code.slice(4),
          },
          sequence_number: input.sequence_number,
          globalisation_code: input.globalisation_code,
          bic: input.bic,
          r_transaction_type: input.r_transaction_type,
          r_reason: input.r_reason,
          category_purpose: input.category_purpose,
          purpose: input.purpose,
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

    if (input.new !== null) {
      lines.push(
        record({
          1: '8',
          2: input.new.sequence,
          5: input.account.zone,
          42: newBalance.sign,
          43: newBalance.zone,
          58: input.new.date.zone,
          128: input.messages.length > 0 ? '1' : '0',
        })
      )
    }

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

    let total = (sign: string) =>
      input.movements
        .filter(({ transaction }) => transaction.amount.sign === sign)
        .reduce((total, { transaction }) => total + Math.abs(transaction.amount.value), 0)
    lines.push(
      record({
        1: '9',
        17: `${lines.filter((line) => /^[1238]/.test(line)).length}`.padStart(6, '0'),
        23: `${total('1')}`.padStart(15, '0'),
        38: `${total('0')}`.padStart(15, '0'),
        // Another file is following, which most files write even when none is
        128: '1',
      })
    )

    return {
      lines,
      expected: {
        header: {
          date: input.date.value,
          bank_identification_number: input.bank,
          duplicate: input.duplicate,
          file_reference: input.file_reference,
          account: {
            name: input.addressee,
            bic: input.bic,
            identification_number: input.identification_number,
          },
          external_application_code: input.external_application_code,
          transaction_reference: input.transaction_reference,
          related_reference: input.related_reference,
        },
        account: {
          type: input.account.type,
          name: input.name,
          description: input.description,
          ...input.account.value,
        },
        balance: {
          old: {
            balance: input.old.amount.value,
            date: input.old.date.value,
            sequence_number: input.old.sequence,
            coda_sequence_number: input.coda_sequence,
          },
          new: input.new && {
            balance: newBalance.value,
            date: input.new.date.value,
            sequence_number: input.new.sequence,
          },
        },
        movements: expectedMovements,
        free_communications: input.messages.map((text) => ({ text })),
        trailer: { multiple_file_code: 1 },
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

it('should recognize every statement as CODA, also without trailing whitespace', async () => {
  await fc.assert(
    fc.property(statement, fc.boolean(), ({ lines }, trim) => {
      expect(sniff(lines.map((line) => (trim ? line.trimEnd() : line)).join('\n'))).toBe(true)
    })
  )
})

it('should map every statement to transactions that add up to its balances', async () => {
  await fc.assert(
    fc.property(statement, ({ lines, expected }) => {
      let [{ opening_balance, closing_balance, transactions }] = toStatements(
        parse(lines.join('\n'))
      )

      expect(transactions.map(({ details }) => details.length)).toEqual(
        expected.movements.map(({ details }) => details.length)
      )
      if (opening_balance !== null && closing_balance !== null) {
        let total = transactions.reduce((total, { amount }) => total + amount, 0)
        expect(opening_balance.amount + total).toBe(closing_balance.amount)
      }
    })
  )
})

// Every value in the result, including nested ones
function values(input: unknown): unknown[] {
  if (typeof input !== 'object' || input === null) return [input]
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
            record({
              1: '8',
              2: '000',
              5: lines[1].slice(5, 42),
              42: lines[1].slice(42, 58),
              58: '000000',
              128: '0',
            }),
            record({ 1: '9', 17: '000008', 23: '0'.repeat(30), 128: '2' }),
          ].join('\n')
        )

        for (let value of values(movements)) {
          expect(value).not.toBe(undefined)
          expect(value).not.toBe(NaN)
        }
      }
    ),
    { numRuns: 1_000 }
  )
})

it('should stringify to the exact same records', async () => {
  await fc.assert(
    fc.property(fc.array(statement, { minLength: 1, maxLength: 3 }), (statements) => {
      let contents = statements
        .map(({ lines }, i) => {
          // 1 = another file is following, 2 = last file
          let last = i === statements.length - 1
          return lines.join('\n').slice(0, -1) + (last ? '2' : '1') + '\n'
        })
        .join('')

      expect(stringify(parse(contents))).toBe(contents)
    })
  )
})

let time = fc
  .tuple(fc.nat({ max: 23 }), fc.nat({ max: 59 }))
  .map((parts) => parts.map((part) => `${part}`.padStart(2, '0')).join(''))

let zones = {
  // Alphanumeric
  A: (length: number) => text(length).map((value) => value.padEnd(length)),
  // Blank
  B: (length: number) => fc.constant(' '.repeat(length)),
  // Numeric
  N: (length: number) => digits(length),
  // Date (DDMMYY, DDMMYYYY or DDMMYYHHMM)
  D: (length: number) =>
    fc.tuple(date, time).map(([{ zone, value }, time]) => {
      if (length === 8) return zone.slice(0, 4) + value.slice(0, 4)
      return length === 10 ? zone + time : zone
    }),
  // Signed amount (12 + 3), followed by the sign
  S: () => amount.map(({ zone, sign }) => zone + sign),
  // One of 1 or 2
  O: () => fc.constantFrom('1', '2'),
  // Lines of 35 characters
  L: (count: number) =>
    fc
      .array(
        text(35).filter((line) => line !== ''),
        { maxLength: count }
      )
      .map((lines) =>
        lines
          .map((line) => line.padEnd(35))
          .join('')
          .padEnd(count * 35)
      ),
}

// The layout of every structured communication, copied from the specification
let layouts = {
  // Types that don't exist (yet)
  '099': 'A100',
  '199': 'A100',

  '001': 'A70 A35 A35 A35',
  '002': 'L4',
  '004': 'L4',
  '005': 'L4',
  '006': 'A30 A3 S16 N3',
  '007': 'N7 N6 N15',
  '008': 'A70 A35',
  '009': 'A70 A35',
  '010': 'A13 A15 A13 A2 A15 A1 N12 A3 N4 A3 N12 N12 A40 A13 A8 N8 A30 D8 A24 N15',
  '011': 'A13 A15 A13 A2 A15 N12 A40 A3 N14 N1 N15 A24 A6 D6 N12 A3 N15',
  '100': 'A25',
  '101': 'N12',
  '102': 'N12',
  '103': 'N12',
  '105': 'N15 N15 N12 A3 A12 A2 N15',
  '106': 'N15 N15 N12 O1 N15',
  '108': 'N15 N15 N12 D6 D6',
  '111': 'N1 A6 N3 N6 D6 N6 D6 N1 A16 A10',
  '113': 'A16 N1 N6 N6 D10 N1 A16 A10 N15 N12 A3 N5 N2 N5',
  '114': 'N1 A6 N3 N6 D10 N1 A16 A10 A16',
  '115': 'A16 N1 N6 N6 D10 D6 N6 N15 A1 A16 A10 A12',
  '121': 'N15 D6 D6 D6 N11 A3 B3 A13 N12',
  '122': 'N4 N12 N15 O1 A13 D6',
  '123': 'D6 D6 N15 N12 N4 O1 A13',
  '124': 'A20 N1 A12 A15 D6',
  '125': 'N12 A15 N15 N15 N15 A3 D6 D6 N12 A13',
  '126': 'A15 N15 N15 D6 D6 N12 N15 A3 N12',
  '127': 'D6 N1 N1 N1 A35 A35 A62 N1 A4',
}

it.each(Object.entries(layouts))(
  'should stringify structured communication %s to the exact same records',
  async (code, layout) => {
    let communication = fc
      .tuple(
        ...layout
          .split(' ')
          .map((zone) => zones[zone[0] as keyof typeof zones](Number(zone.slice(1))))
      )
      .map((values) => code + values.join(''))

    await fc.assert(
      fc.property(communication, (communication) => {
        let isMovement = code.startsWith('1')
        let sizes = isMovement ? [53, 53, 43] : [73, 105, 90]
        let length = communication.trimEnd().length
        let part = (i: number) => {
          let start = sizes.slice(0, i).reduce((total, size) => total + size, 0)
          return communication.slice(start, start + sizes[i]).padEnd(sizes[i])
        }
        let needed = [true, length > sizes[0], length > sizes[0] + sizes[1]]
        let next = (i: number) => (needed[i + 1] ? '1' : '0')

        let movement = {
          1: '2',
          2: '1',
          3: '0001',
          7: '0000',
          32: '0',
          33: '0'.repeat(15),
          48: '010125',
          54: '00150000',
          116: '010125',
          122: '000',
          125: '0',
        }
        let id = isMovement ? { 1: '2', 3: '0001', 7: '0000' } : { 1: '3', 3: '0001', 7: '0001' }

        let records = isMovement
          ? [record({ ...movement, 62: '1', 63: part(0), 126: next(0), 128: '0' })]
          : [
              record({ ...movement, 62: '0', 126: '0', 128: '1' }),
              record({
                ...id,
                2: '1',
                32: '00150000',
                40: '1',
                41: part(0),
                126: next(0),
                128: '0',
              }),
            ]
        if (needed[1]) records.push(record({ ...id, 2: '2', 11: part(1), 126: next(1), 128: '0' }))
        if (needed[2]) {
          records.push(
            record({ ...id, 2: '3', [isMovement ? 83 : 11]: part(2), 126: '0', 128: '0' })
          )
        }

        let contents = [
          record({
            1: '0',
            2: '0000',
            6: '010125',
            12: '000',
            15: '05',
            72: '0'.repeat(11),
            84: '00000',
            128: '2',
          }),
          record({
            1: '1',
            2: '3',
            3: '000',
            6: 'BE54805480215856',
            40: 'EUR',
            43: '0',
            44: '0'.repeat(15),
            59: '010125',
            126: '000',
          }),
          ...records,
          record({
            1: '8',
            2: '000',
            5: 'BE54805480215856',
            39: 'EUR',
            42: '0',
            43: '0'.repeat(15),
            58: '010125',
            128: '0',
          }),
          record({
            1: '9',
            17: `${records.length + 2}`.padStart(6, '0'),
            23: '0'.repeat(30),
            128: '2',
          }),
        ].join('\n')

        expect(stringify(parse(contents))).toBe(`${contents}\n`)
      })
    )
  }
)

// Replaces the zone at a 1-based position from the specification
function replace(line: string, position: number, value: string) {
  return line.slice(0, position - 1) + value + line.slice(position - 1 + value.length)
}

let zoneAt = (line: string, position: number, length: number) =>
  line.slice(position - 1, position - 1 + length)

// The records of movements and information, with their part 2 and 3
let isMovementOrInformation = (line: string) => line[0] === '2' || line[0] === '3'

it('should throw on a record longer than 128 characters, unless the rest is blank', async () => {
  await fc.assert(
    fc.property(
      statement,
      fc.nat(),
      fc.string({ minLength: 1, maxLength: 10 }).filter((rest) => !/[\r\n]/.test(rest)),
      ({ lines }, n, rest) => {
        let i = n % lines.length
        let file = lines.with(i, lines[i] + rest).join('\n')

        if (rest.trim() === '') {
          expect(parse(file)).toEqual(parse(lines.join('\n')))
        } else {
          expect(() => parse(file)).toThrow(
            `Expected at most 128 characters, got ${128 + rest.length} on line ${i + 1}`
          )
        }
      }
    )
  )
})

it('should throw on a header of another version or application', async () => {
  let zone = fc.oneof(
    fc.record({
      name: fc.constant('zeros'),
      position: fc.constant(2),
      expected: fc.constant('0000'),
      value: fc.stringMatching(/^[0-9A-Z ]{4}$/),
    }),
    fc.record({
      name: fc.constant('application code'),
      position: fc.constant(15),
      expected: fc.constant('05'),
      value: fc.stringMatching(/^[0-9A-Z ]{2}$/),
    }),
    fc.record({
      name: fc.constant('version code'),
      position: fc.constant(128),
      expected: fc.constant('2'),
      value: fc.stringMatching(/^[0-9A-Z ]$/),
    })
  )

  await fc.assert(
    fc.property(
      statement,
      zone.filter(({ value, expected }) => value !== expected),
      ({ lines }, { name, position, expected, value }) => {
        let file = lines.with(0, replace(lines[0], position, value)).join('\n')
        expect(() => parse(file)).toThrow(
          `Expected the ${name} to be ${expected}, got "${value}" on line 1`
        )
      }
    )
  )
})

it('should throw on a transaction code or account structure that is not a number', async () => {
  let notADigit = fc.constantFrom(' ', 'X', '?', '-', '.')

  await fc.assert(
    fc.property(
      statement.filter(({ lines }) => lines.some((line) => line.startsWith('21'))),
      fc.nat(),
      fc.nat({ max: 7 }),
      notADigit,
      ({ lines }, n, offset, char) => {
        // Transaction code: positions 54-61 of record 2.1, and 32-39 of record 3.1
        let indexes = lines.flatMap((line, i) => (/^[23]1/.test(line) ? [i] : []))
        let i = indexes[n % indexes.length]
        let position = lines[i][0] === '2' ? 54 : 32
        let line = replace(lines[i], position + offset, char)

        expect(() => parse(lines.with(i, line).join('\n'))).toThrow(
          `Expected a number, got "${zoneAt(line, position, 8)}" on line ${i + 1}`
        )
      }
    )
  )

  await fc.assert(
    fc.property(statement, notADigit, ({ lines }, char) => {
      // Account structure: position 2 of record 1
      expect(() => parse(lines.with(1, replace(lines[1], 2, char)).join('\n'))).toThrow(
        `Expected a number, got "${char}" on line 2`
      )
    })
  )
})

it('should count blank lines at the start of the file in the line numbers', async () => {
  await fc.assert(
    fc.property(
      statement,
      fc.array(fc.constantFrom('', ' ', '\t', '\r', '  \r'), { minLength: 1, maxLength: 5 }),
      ({ lines }, blanks) => {
        // The old balance: positions 44-58
        let file = [...blanks, lines[0], replace(lines[1], 44, 'X'), ...lines.slice(2)]
        expect(() => parse(file.join('\n'))).toThrow(new RegExp(`on line ${blanks.length + 2}$`))
      }
    )
  )
})

it('should throw when a next code does not match the parts that follow', async () => {
  await fc.assert(
    fc.property(
      statement.filter(({ lines }) => lines.some(isMovementOrInformation)),
      fc.nat(),
      ({ lines }, n) => {
        let indexes = lines.flatMap((line, i) => (isMovementOrInformation(line) ? [i] : []))
        let i = indexes[n % indexes.length]

        // Next code: position 126
        let code = lines[i][125]
        let flipped = code === '1' ? '0' : '1'
        let file = lines.with(i, replace(lines[i], 126, flipped)).join('\n')

        expect(() => parse(file)).toThrow(
          `Expected the next code to be ${code}, got "${flipped}" on line ${i + 1}`
        )
      }
    )
  )
})

it('should throw on a statement after the last file', async () => {
  await fc.assert(
    fc.property(fc.array(statement, { minLength: 2, maxLength: 3 }), fc.nat(), (statements, n) => {
      // Multiple file code: position 128 of the trailer, 2 = last file
      let last = n % (statements.length - 1)
      let files = statements.map(({ lines }, i) =>
        lines
          .with(
            -1,
            replace(lines.at(-1)!, 128, i === last || i === statements.length - 1 ? '2' : '1')
          )
          .join('\n')
      )
      let header = statements
        .slice(0, last + 1)
        .reduce((total, { lines }) => total + lines.length, 1)

      expect(() => parse(files.join('\n'))).toThrow(
        `Expected the end of the file after the last file, got a header record on line ${header}`
      )
    })
  )
})

it('should throw on a detail without its total, which the totals and balances leave out', async () => {
  await fc.assert(
    fc.property(
      statement.filter(
        ({ expected }) =>
          expected.balance.new !== null &&
          expected.movements.some((movement) => movement.details.length === 0)
      ),
      fc.nat(),
      ({ lines, expected }, n) => {
        let candidates = expected.movements.filter((movement) => movement.details.length === 0)
        let { sequence } = candidates[n % candidates.length]

        // A bank that writes the movement as a detail (detail number 0001 instead of 0000) also
        // leaves it out of the trailer and the new balance
        let signed = (sign: string, zone: string) => (sign === '1' ? -1 : 1) * Number(zone)
        let zone = (value: number) => `${Math.abs(value)}`.padStart(15, '0')
        let first = lines.findIndex((line) => line.startsWith(`21${sequence}0000`))
        let amount = signed(lines[first][31], zoneAt(lines[first], 33, 15))
        let file = lines.map((line) => {
          // Not a separate application, where a detail can come without its total
          if (line[0] === '0') return replace(line, 84, '00000')
          if (line[0] === '2' && zoneAt(line, 3, 8) === `${sequence}0000`) {
            return replace(line, 7, '0001')
          }
          if (line[0] === '8') {
            let balance = signed(line[41], zoneAt(line, 43, 15)) - amount
            return replace(line, 42, (balance < 0 ? '1' : '0') + zone(balance))
          }
          if (line[0] === '9') {
            let position = amount < 0 ? 23 : 38
            return replace(
              line,
              position,
              zone(Number(zoneAt(line, position, 15)) - Math.abs(amount))
            )
          }
          return line
        })

        expect(() => parse(file.join('\n'))).toThrow(
          `Expected the total of the detail on line ${first + 1}`
        )
      }
    )
  )
})

it('should throw when the detail numbers of information records do not go up', async () => {
  // The index after record 3.1 at `i` and its parts 3.2 and 3.3
  let end = (lines: string[], i: number) => {
    let j = i + 1
    while (lines[j]?.[0] === '3' && lines[j][1] !== '1') j++
    return j
  }

  // Two information records of the same movement, one directly after the other
  let pairs = (lines: string[]) =>
    lines.flatMap((line, i) => {
      let j = end(lines, i)
      return line.startsWith('31') && lines[j]?.startsWith(`31${zoneAt(line, 3, 4)}`)
        ? [[i, j]]
        : []
    })

  await fc.assert(
    fc.property(
      statement.filter(({ lines }) => pairs(lines).length > 0),
      fc.nat(),
      ({ lines }, n) => {
        let candidates = pairs(lines)
        let [i, j] = candidates[n % candidates.length]
        let first = zoneAt(lines[i], 7, 4)
        let second = zoneAt(lines[j], 7, 4)

        // Swap the detail numbers (positions 7-10) of all parts of both records
        let file = lines.map((line, k) => {
          if (k >= i && k < j) return replace(line, 7, second)
          if (k >= j && k < end(lines, j)) return replace(line, 7, first)
          return line
        })

        expect(() => parse(file.join('\n'))).toThrow(
          `Duplicate or misplaced information record on line ${j + 1}`
        )
      }
    )
  )
})

it('should only quote the record identification of an unexpected record', async () => {
  await fc.assert(
    fc.property(
      statement,
      fc.constantFrom('5', '6', '7', 'A', 'X'),
      fc.stringMatching(/^[A-Z0-9 ]{0,127}$/),
      ({ lines }, type, rest) => {
        let line = `${type}${rest}`.padEnd(128)
        let file = [lines[0], lines[1], line, ...lines.slice(2)].join('\n')
        expect(() => parse(file)).toThrow(
          new RegExp(`^Unexpected record "${line.slice(0, 2)}" on line 3$`)
        )
      }
    )
  )
})

it('should stringify free communications whose detail number starts again after 9999', async () => {
  await fc.assert(
    fc.property(
      statement.filter(({ expected }) => expected.balance.new !== null),
      fc.oneof(digits(4), fc.constantFrom('9998', '9999')),
      // Longer than one record of 80 characters, so the detail number goes up
      fc.stringMatching(/^[A-Z0-9]{81,240}$/),
      ({ lines }, detail, text) => {
        let [result] = parse(lines.join('\n'))
        let free = [{ sequence: '0001', detail_sequence: detail, text }]
        let [{ free_communications }] = parse(stringify([{ ...result, free_communications: free }]))
        expect(free_communications).toEqual(free)
      }
    )
  )
})

it('should not stringify free communications without a new balance', async () => {
  await fc.assert(
    fc.property(statement, text(80).filter(Boolean), ({ lines }, text) => {
      let [result] = parse(lines.join('\n'))
      let free = [{ sequence: '0001', detail_sequence: '0000', text }]
      expect(() =>
        stringify([
          {
            ...result,
            balance: { ...result.balance, new: null },
            movements: [],
            free_communications: free,
          },
        ])
      ).toThrow('Expected a new balance before the free communications')
    })
  )
})

it('should only stringify the 4 lines that communications 002, 004 and 005 have', async () => {
  await fc.assert(
    fc.property(
      statement.filter(({ expected }) => expected.movements[0]?.information.length > 0),
      fc.constantFrom(2 as const, 4 as const, 5 as const),
      fc.array(fc.stringMatching(/^[A-Z0-9]{1,35}$/), { minLength: 1, maxLength: 6 }),
      ({ lines }, code, values) => {
        let [result] = parse(lines.join('\n'))
        let [movement] = result.movements
        let communication = {
          type: 'structured' as const,
          code,
          code_description: '',
          value: values.join('\n'),
        }
        let changed = {
          ...result,
          movements: [
            {
              ...movement,
              information: [{ ...movement.information[0], communication }],
            },
            ...result.movements.slice(1),
          ],
        }

        if (values.length > 4) {
          expect(() => stringify([changed])).toThrow(
            `Expected at most 4 lines, got ${values.length}`
          )
        } else {
          let [{ movements }] = parse(stringify([changed]))
          expect(movements[0].information[0].communication).toMatchObject({
            code,
            value: communication.value,
          })
        }
      }
    )
  )
})

// ISO 11649: with every letter written as a number (A = 10, …, Z = 35), the reference with `RF` and
// its check digits moved to the end leaves 1 when divided by 97
function creditorReference(body: string) {
  let number = BigInt([...`${body}RF00`].map((char) => parseInt(char, 36)).join(''))
  return `RF${`${98n - (number % 97n)}`.padStart(2, '0')}${body}`
}

it('should map an RF creditor reference with spaces or lowercase letters to its electronic form', async () => {
  await fc.assert(
    fc.property(
      statement.filter(({ expected }) => expected.movements.length > 0),
      fc.stringMatching(/^[A-Z0-9]{1,16}$/),
      fc.boolean(),
      ({ lines }, body, lowercase) => {
        let reference = creditorReference(body)
        // On paper, a reference is written in groups of 4 characters
        let printed = reference.match(/.{1,4}/g)!.join(' ')
        if (lowercase) printed = printed.toLowerCase()

        // Structured communication 100 in the communication zone of record 2.1 (positions 62-115)
        let i = lines.findIndex((line) => line.startsWith('21'))
        let line = replace(lines[i], 62, `1${`100${printed}`.padEnd(53)}`)
        let [statement] = toStatements(parse(lines.with(i, line).join('\n')))

        expect(statement.transactions[0].communication).toEqual({
          type: 'structured',
          scheme: 'RF',
          reference,
        })
      }
    )
  )
})
