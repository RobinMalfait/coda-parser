import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { isValidIban } from '@robinmalfait/bank-statement-core'
import { parse, sniff, toStatements } from '.'

// The generators write each field from its format in the specification, e.g. `1!a6!n3!a15d` for a
// balance, and know the expected value from what they wrote. They don't share code with the parser.

// x: a-z A-Z 0-9 / - ? : ( ) . , ' + and space. A line can't start with a colon or a hyphen, and the
// parser trims trailing blanks, so the generated text has neither.
let text = (maxLength: number) =>
  fc
    .array(fc.stringMatching(/^[A-Za-z0-9/?().,'+][A-Za-z0-9/?().,'+-]{0,11}$/), {
      minLength: 1,
      maxLength: 8,
    })
    .map((words) => words.join(' ').slice(0, maxLength).trim())

// 16x references can't contain `//`, which separates the two references of a statement line
let reference = text(16).filter((value) => !value.includes('//') && !value.endsWith('/'))

// Fields 20 and 21 must not start or end with a slash '/' and must not contain two consecutive
// slashes '//'
let messageReference = reference.filter((value) => !value.startsWith('/'))

let date = fc
  .date({ min: new Date('2000-01-01'), max: new Date('2099-12-31'), noInvalidDate: true })
  .map((value) => {
    let iso = value.toISOString().slice(0, 10)
    return { value, iso, zone: iso.slice(2).replaceAll('-', '') }
  })

let currency = fc.constantFrom('EUR', 'USD', 'GBP', 'JPY', 'BHD', 'PLN')

// 15d: the integer part has at least one digit, the decimal comma is mandatory. Amounts are written
// with 0 to 3 decimals, and sometimes with zeros after them.
let amount = fc
  .tuple(fc.nat({ max: 10 ** 9 - 1 }), fc.nat({ max: 3 }), fc.nat({ max: 999 }), fc.nat({ max: 1 }))
  .map(([integers, decimals, fraction, zeros]) => {
    let digits = `${fraction}`.padStart(3, '0').slice(0, decimals)
    let zone = `${integers},${digits}${'0'.repeat(zeros)}`
    return { zone, value: integers * 1000 + Number(digits.padEnd(3, '0')) }
  })
  .filter(({ zone }) => zone.length <= 15)

// 1!a6!n3!a15d
function balance(thousandths: number, date: string, currency: string) {
  let mark = thousandths < 0 ? 'D' : 'C'
  let integers = Math.floor(Math.abs(thousandths) / 1000)
  let decimals = `${Math.abs(thousandths) % 1000}`.padStart(3, '0')
  return `${mark}${date}${currency}${integers},${decimals}`
}

let bic = fc.stringMatching(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/)

let statementLine = fc.record({
  date,
  // The entry date is close to the value date, possibly in another year
  entry: fc.option(fc.integer({ min: -150, max: 150 })),
  mark: fc.constantFrom('C', 'D', 'RC', 'RD'),
  funds: fc.boolean(),
  amount,
  type: fc.oneof(
    // The message type of a SWIFT transfer, in the range 100-999
    fc.tuple(fc.constant('S'), fc.stringMatching(/^[1-9]\d{2}$/)),
    fc.tuple(fc.constantFrom('N', 'F'), fc.stringMatching(/^[A-Z0-9]{3}$/))
  ),
  owner: reference,
  servicer: fc.option(reference),
  supplementary: fc.option(text(34)),
  information: fc.option(fc.array(text(65), { minLength: 1, maxLength: 6 })),
})

let statement = fc
  .record({
    envelope: fc.option(
      fc.record({
        sender: bic,
        session: fc.stringMatching(/^\d{10}$/),
        receiver: bic,
        user: fc.option(fc.stringMatching(/^[A-Z0-9 ]{1,16}$/)),
        trailer: fc.option(fc.stringMatching(/^[0-9A-F]{12}$/)),
      })
    ),
    reference: messageReference,
    related: fc.option(messageReference),
    account: text(35),
    identifier: fc.option(bic),
    number: fc.stringMatching(/^\d{1,5}$/),
    sequence: fc.option(fc.stringMatching(/^\d{1,5}$/)),
    currency,
    // The closing balance has to fit in 15d as well
    opening: fc.record({
      amount: fc.integer({ min: -(10 ** 12), max: 10 ** 12 }),
      date,
      intermediate: fc.boolean(),
    }),
    lines: fc.array(statementLine, { maxLength: 8 }),
    closing: fc.record({ date, intermediate: fc.boolean() }),
    available: fc.option(
      fc.record({ amount: fc.integer({ min: -(10 ** 13), max: 10 ** 13 }), date })
    ),
    forward: fc.array(
      fc.record({ amount: fc.integer({ min: -(10 ** 13), max: 10 ** 13 }), date }),
      {
        maxLength: 2,
      }
    ),
    information: fc.option(fc.array(text(65), { minLength: 1, maxLength: 6 })),
  })
  .map((input) => {
    let lines: string[] = []
    let envelope = input.envelope && {
      basic_header: `F01${input.envelope.sender.padEnd(8).slice(0, 8)}A${input.envelope.sender.slice(8).padEnd(3, 'X')}${input.envelope.session}`,
      application_header: `I940${input.envelope.receiver.slice(0, 8)}X${input.envelope.receiver.slice(8).padEnd(3, 'X')}N`,
      user_header: input.envelope.user && `{108:${input.envelope.user}}`,
      trailer: input.envelope.trailer && `{CHK:${input.envelope.trailer}}`,
    }
    if (envelope) {
      let user = envelope.user_header ? `{3:${envelope.user_header}}` : ''
      lines.push(`{1:${envelope.basic_header}}{2:${envelope.application_header}}${user}{4:`)
    }

    lines.push(`:20:${input.reference}`)
    if (input.related !== null) lines.push(`:21:${input.related}`)
    if (input.identifier === null) {
      lines.push(`:25:${input.account}`)
    } else {
      lines.push(`:25P:${input.account}`, input.identifier)
    }
    lines.push(`:28C:${input.number}${input.sequence === null ? '' : `/${input.sequence}`}`)
    lines.push(
      `:60${input.opening.intermediate ? 'M' : 'F'}:${balance(input.opening.amount, input.opening.date.zone, input.currency)}`
    )

    // Where each statement line's amount is, to change it in a test
    let amounts: { line: number; column: number; zone: string }[] = []

    let total = input.opening.amount
    let transactions = input.lines.map((line) => {
      let entry =
        line.entry === null
          ? null
          : new Date(line.date.value.getTime() + line.entry * 24 * 60 * 60 * 1000)
              .toISOString()
              .slice(0, 10)

      // D and RC (reversal of credit) are debit entries, C and RD (reversal of debit) are credit
      // entries
      let signed = line.mark === 'D' || line.mark === 'RC' ? -line.amount.value : line.amount.value
      total += signed

      let funds = line.funds ? input.currency[2] : ''
      let servicer = line.servicer === null ? '' : `//${line.servicer}`
      let before = `:61:${line.date.zone}${entry === null ? '' : entry.slice(5).replace('-', '')}${line.mark}${funds}`
      amounts.push({ line: lines.length, column: before.length, zone: line.amount.zone })
      lines.push(`${before}${line.amount.zone}${line.type.join('')}${line.owner}${servicer}`)
      if (line.supplementary !== null) lines.push(line.supplementary)
      if (line.information !== null) lines.push(`:86:${line.information.join('\n')}`)

      return {
        value_date: line.date.iso,
        entry_date: entry,
        mark: line.mark,
        funds_code: line.funds ? input.currency[2] : null,
        amount: signed === 0 ? 0 : signed,
        transaction_type: line.type[0],
        identification_code: line.type[1],
        account_owner_reference: line.owner,
        account_servicer_reference: line.servicer,
        supplementary_details: line.supplementary,
        information: line.information && line.information.join('\n'),
      }
    })

    lines.push(
      `:62${input.closing.intermediate ? 'M' : 'F'}:${balance(total, input.closing.date.zone, input.currency)}`
    )
    if (input.available !== null) {
      lines.push(
        `:64:${balance(input.available.amount, input.available.date.zone, input.currency)}`
      )
    }
    for (let forward of input.forward) {
      lines.push(`:65:${balance(forward.amount, forward.date.zone, input.currency)}`)
    }
    if (input.information !== null) lines.push(`:86:${input.information.join('\n')}`)
    lines.push(envelope ? `-}${envelope.trailer ? `{5:${envelope.trailer}}` : ''}` : '-')

    let available = (value: { amount: number; date: (typeof input.opening)['date'] }) => ({
      amount: value.amount,
      date: value.date.iso,
      currency: input.currency,
    })

    return {
      lines,
      amounts,
      expected: {
        type: 'statement',
        envelope: envelope && { ...envelope },
        transaction_reference: input.reference,
        related_reference: input.related,
        account: { identification: input.account, identifier_code: input.identifier },
        statement_number: input.number,
        sequence_number: input.sequence,
        opening_balance: { ...available(input.opening), intermediate: input.opening.intermediate },
        transactions,
        closing_balance: {
          ...available({ amount: total, date: input.closing.date }),
          intermediate: input.closing.intermediate,
        },
        closing_available_balance: input.available && available(input.available),
        forward_available_balances: input.forward.map(available),
        information: input.information && input.information.join('\n'),
      },
    }
  })

// 15d, with 3 decimals
function decimal(thousandths: number) {
  return `${Math.floor(thousandths / 1000)},${`${thousandths % 1000}`.padStart(3, '0')}`
}

let two = (value: number) => `${value}`.padStart(2, '0')

// MT 942 - 8. Field 61, pages 80 and 81: D, RC (reversal of credit, a debit entry) and ED (expected debit)
// are debit entries, C, RD (reversal of debit, a credit entry) and EC (expected credit) are credit
// entries
let isDebit = (mark: string) => mark === 'D' || mark === 'RC' || mark === 'ED'

// The entries below the floor limit that aren't in the message, but are in the totals
let left = fc.array(fc.nat(), { maxLength: 5 })

// An MT 942: fields 20 to 28C, 34F (once, or once for debits and once for credits), 13D, the
// statement lines with their field 86, 90D, 90C and 86. The statement lines are at least the floor
// limit of their side.
let report = fc
  .record({
    reference: messageReference,
    related: fc.option(messageReference),
    account: text(35),
    identifier: fc.option(bic),
    number: fc.stringMatching(/^\d{1,5}$/),
    sequence: fc.option(fc.stringMatching(/^\d{1,5}$/)),
    currency,
    limits: fc.oneof(
      fc.nat({ max: 10 ** 9 }).map((limit) => ({ debit: limit, credit: limit, both: true })),
      fc.record({
        debit: fc.nat({ max: 10 ** 9 }),
        credit: fc.nat({ max: 10 ** 9 }),
        both: fc.constant(false),
      })
    ),
    // 6!n4!n1!x4!n: the time is HHMM, the offset is 00 to 13 hours and 00 to 59 minutes
    created: fc.record({
      date,
      hour: fc.nat({ max: 23 }),
      minute: fc.nat({ max: 59 }),
      sign: fc.constantFrom('+', '-'),
      offsetHour: fc.nat({ max: 13 }),
      offsetMinute: fc.nat({ max: 59 }),
    }),
    lines: fc.array(fc.tuple(statementLine, fc.constantFrom('C', 'D', 'EC', 'ED', 'RC', 'RD')), {
      maxLength: 8,
    }),
    debits: fc.option(left),
    credits: fc.option(left),
    information: fc.option(fc.array(text(65), { minLength: 1, maxLength: 6 })),
  })
  .map((input) => {
    let lines: string[] = [`:20:${input.reference}`]
    if (input.related !== null) lines.push(`:21:${input.related}`)
    if (input.identifier === null) {
      lines.push(`:25:${input.account}`)
    } else {
      lines.push(`:25P:${input.account}`, input.identifier)
    }
    lines.push(`:28C:${input.number}${input.sequence === null ? '' : `/${input.sequence}`}`)

    let { debit, credit, both } = input.limits
    if (both) {
      lines.push(`:34F:${input.currency}${decimal(debit)}`)
    } else {
      lines.push(
        `:34F:${input.currency}D${decimal(debit)}`,
        `:34F:${input.currency}C${decimal(credit)}`
      )
    }

    let { created } = input
    lines.push(
      `:13D:${created.date.zone}${two(created.hour)}${two(created.minute)}${created.sign}${two(created.offsetHour)}${two(created.offsetMinute)}`
    )

    let totals = { debit: { count: 0, amount: 0 }, credit: { count: 0, amount: 0 } }
    let transactions = input.lines.map(([line, mark]) => {
      let side = isDebit(mark) ? ('debit' as const) : ('credit' as const)
      let unsigned = input.limits[side] + line.amount.value
      totals[side].count += 1
      totals[side].amount += unsigned

      let entry =
        line.entry === null
          ? null
          : new Date(line.date.value.getTime() + line.entry * 24 * 60 * 60 * 1000)
              .toISOString()
              .slice(0, 10)
      let funds = line.funds ? input.currency[2] : ''
      let servicer = line.servicer === null ? '' : `//${line.servicer}`
      lines.push(
        `:61:${line.date.zone}${entry === null ? '' : entry.slice(5).replace('-', '')}${mark}${funds}${decimal(unsigned)}${line.type.join('')}${line.owner}${servicer}`
      )
      if (line.supplementary !== null) lines.push(line.supplementary)
      if (line.information !== null) lines.push(`:86:${line.information.join('\n')}`)

      return {
        value_date: line.date.iso,
        entry_date: entry,
        mark,
        funds_code: line.funds ? input.currency[2] : null,
        amount: side === 'debit' && unsigned !== 0 ? -unsigned : unsigned,
        transaction_type: line.type[0],
        identification_code: line.type[1],
        account_owner_reference: line.owner,
        account_servicer_reference: line.servicer,
        supplementary_details: line.supplementary,
        information: line.information && line.information.join('\n'),
      }
    })

    // Every entry that isn't in the message is below the floor limit, so a limit of 0 leaves none out
    let entries = (side: 'debit' | 'credit', left: number[] | null) => {
      if (left === null) return null
      let limit = input.limits[side]
      let rest = limit === 0 ? [] : left.map((amount) => amount % limit)
      return {
        count: totals[side].count + rest.length,
        currency: input.currency,
        amount: rest.reduce((total, amount) => total + amount, totals[side].amount),
      }
    }
    let debitEntries = entries('debit', input.debits)
    let creditEntries = entries('credit', input.credits)
    if (debitEntries) {
      lines.push(`:90D:${debitEntries.count}${input.currency}${decimal(debitEntries.amount)}`)
    }
    if (creditEntries) {
      lines.push(`:90C:${creditEntries.count}${input.currency}${decimal(creditEntries.amount)}`)
    }
    if (input.information !== null) lines.push(`:86:${input.information.join('\n')}`)
    lines.push('-')

    // C3: If the field 86 is the last field in the message and it is immediately preceded by field
    // 61, then that field 86 is considered to provide information about the preceding field 61
    let information = input.information && input.information.join('\n')
    let last = transactions.at(-1)
    if (!debitEntries && !creditEntries && last?.information === null) {
      last.information = information
      information = null
    }

    return {
      lines,
      totals,
      expected: {
        type: 'report',
        envelope: null,
        transaction_reference: input.reference,
        related_reference: input.related,
        account: { identification: input.account, identifier_code: input.identifier },
        statement_number: input.number,
        sequence_number: input.sequence,
        floor_limits: { currency: input.currency, debit, credit },
        created_at: `${created.date.iso}T${two(created.hour)}:${two(created.minute)}${created.sign}${two(created.offsetHour)}:${two(created.offsetMinute)}`,
        transactions,
        debit_entries: debitEntries,
        credit_entries: creditEntries,
        information,
      },
    }
  })

it('should parse everything that is in a report, exactly once', () => {
  fc.assert(
    fc.property(report, fc.constantFrom('\n', '\r\n'), ({ lines, expected }, newline) => {
      expect(parse(lines.join(newline))).toEqual([expected])
    })
  )
})

// The totals count every entry, also the ones below the floor limit that aren't in the message. So
// a total can't be less than the entries in the message, and only more by entries below the floor
// limit.
it('should throw when a total is less than the entries in the message', () => {
  fc.assert(
    fc.property(
      report.filter(
        ({ expected }) => expected.debit_entries !== null || expected.credit_entries !== null
      ),
      fc.constantFrom('count', 'amount'),
      fc.integer({ min: 1, max: 1000 }),
      ({ lines, totals, expected }, what, less) => {
        let tag = expected.debit_entries !== null ? ':90D:' : ':90C:'
        let side = tag === ':90D:' ? ('debit' as const) : ('credit' as const)
        let { count, amount } = totals[side]
        fc.pre(what === 'count' ? count >= less : amount >= less)

        let changed =
          what === 'count'
            ? `${tag}${count - less}${expected.floor_limits.currency}${decimal(amount)}`
            : `${tag}${count}${expected.floor_limits.currency}${decimal(amount - less)}`
        let at = lines.findIndex((line) => line.startsWith(tag))

        expect(() => parse(lines.with(at, changed).join('\n'))).toThrow(
          `Expected the ${side} entries in the message, and the ones below the floor limit of`
        )
      }
    )
  )
})

it('should throw when the entries that are not in the message reach the floor limit', () => {
  fc.assert(
    fc.property(
      report.filter(({ expected }) => expected.debit_entries !== null),
      fc.integer({ min: 1, max: 5 }),
      ({ lines, totals, expected }, missing) => {
        // `missing` entries of exactly the floor limit, or more than it
        let { currency, debit } = expected.floor_limits
        let { count, amount } = totals.debit
        let at = lines.findIndex((line) => line.startsWith(':90D:'))
        let changed = `:90D:${count + missing}${currency}${decimal(amount + missing * debit)}`

        expect(() => parse(lines.with(at, changed).join('\n'))).toThrow(
          `Expected the debit entries in the message, and the ones below the floor limit of ${debit}, to make`
        )
      }
    )
  )
})

it('should throw on a statement line below the floor limit of its side', () => {
  fc.assert(
    fc.property(
      report.filter(({ expected }) => expected.transactions.length > 0),
      fc.nat(),
      ({ lines, expected }, which) => {
        // Raise the floor limit of the side of one statement line to just above its amount
        let { currency } = expected.floor_limits
        let { mark, amount } = expected.transactions[which % expected.transactions.length]
        let side = isDebit(mark) ? 'D' : 'C'
        let above = Math.abs(amount) + 1
        let changed = lines.map((line) => {
          if (!line.startsWith(':34F:')) return line
          let limitMark = line[8]
          if (limitMark !== 'D' && limitMark !== 'C') return `:34F:${currency}${decimal(above)}`
          return limitMark === side ? `:34F:${currency}${side}${decimal(above)}` : line
        })

        expect(() => parse(changed.join('\n'))).toThrow(
          `Expected an amount of at least the floor limit of ${above}, got`
        )
      }
    )
  )
})

it('should recognize every report', () => {
  fc.assert(
    fc.property(report, fc.constantFrom('\n', '\r\n'), ({ lines }, newline) => {
      expect(sniff(lines.join(newline))).toBe(true)
    })
  )
})

// A report has no balances, and its expected entries aren't booked
it('should map every report to the shared shape', () => {
  fc.assert(
    fc.property(report, ({ lines, expected }) => {
      let [mapped] = toStatements(parse(lines.join('\n')))
      let { currency } = expected.floor_limits

      expect(mapped.account.number).toBe(expected.account.identification)
      expect(mapped.account.currency).toBe(currency)
      expect(mapped.created_at).toBe(expected.created_at.slice(0, 10))
      expect(mapped.opening_balance).toBeNull()
      expect(mapped.closing_balance).toBeNull()
      expect(
        mapped.transactions.map(({ amount, currency, value_date }) => ({
          amount,
          currency,
          value_date,
        }))
      ).toEqual(
        expected.transactions
          .filter(({ mark }) => mark !== 'EC' && mark !== 'ED')
          .map(({ amount, value_date }) => ({ amount, currency, value_date }))
      )
    })
  )
})

it('should parse everything that is in a statement, exactly once', () => {
  fc.assert(
    fc.property(statement, fc.constantFrom('\n', '\r\n'), ({ lines, expected }, newline) => {
      expect(parse(lines.join(newline))).toEqual([expected])
    })
  )
})

it('should parse multiple messages the same way as parsing each message separately', () => {
  fc.assert(
    fc.property(
      fc.array(fc.oneof(statement, report), { minLength: 1, maxLength: 4 }),
      fc.constantFrom('\n', '\r\n', '\n\n'),
      (statements, separator) => {
        let files = statements.map(({ lines }) => lines.join('\n'))

        expect(parse(files.join(separator))).toEqual(files.flatMap((file) => parse(file)))
        expect(parse(files.join(separator))).toHaveLength(statements.length)
      }
    )
  )
})

// Our own errors end with the position of what couldn't be read
function expectParsedOrPositionedError(contents: string) {
  try {
    parse(contents)
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    expect(error!.constructor).toBe(Error)
    expect((error as Error).message).toMatch(/(on line \d+|at the end of the file)$/)
  }
}

it('should parse or throw a positioned error when a character changes', () => {
  fc.assert(
    fc.property(
      fc.oneof(statement, report),
      fc.nat(),
      fc.constantFrom(...':-/,{}\n 09CDRMNSFE+'.split('')),
      ({ lines }, index, character) => {
        let contents = lines.join('\n')
        let position = index % contents.length
        expectParsedOrPositionedError(
          contents.slice(0, position) + character + contents.slice(position + 1)
        )
      }
    ),
    { numRuns: 1_000 }
  )
})

it('should parse or throw a positioned error on random input', () => {
  let line = fc.oneof(
    fc.string({ maxLength: 20 }),
    fc
      .tuple(
        fc.constantFrom(
          '20',
          '21',
          '25',
          '25P',
          '28C',
          '60F',
          '60M',
          '61',
          '86',
          '62F',
          '62M',
          '64',
          '65',
          '34F',
          '13D',
          '90D',
          '90C'
        ),
        fc.string({ maxLength: 30 })
      )
      .map(([tag, content]) => `:${tag}:${content}`),
    fc.constantFrom('-', '-}', '{4:', '{1:F01}{4:', '')
  )

  fc.assert(
    fc.property(fc.array(line, { maxLength: 20 }), (lines) => {
      expectParsedOrPositionedError(lines.join('\n'))
    }),
    { numRuns: 2_000 }
  )
})

it('should throw when a digit of an amount changes', () => {
  fc.assert(
    fc.property(
      statement.filter(({ amounts }) => amounts.length > 0),
      fc.nat(),
      fc.nat(),
      fc.nat({ max: 9 }),
      ({ lines, amounts }, which, position, digit) => {
        // A digit before the comma, because a zero after the 3rd decimal can't change
        let { line, column, zone } = amounts[which % amounts.length]
        let index = column + (position % zone.indexOf(','))
        fc.pre(lines[line][index] !== `${digit}`)

        let changed = lines[line].slice(0, index) + digit + lines[line].slice(index + 1)
        expect(() => parse(lines.with(line, changed).join('\n'))).toThrow(
          /^Expected the closing balance to be -?\d+, got -?\d+ on line \d+$/
        )
      }
    )
  )
})

it('should recognize every statement', () => {
  fc.assert(
    fc.property(statement, fc.constantFrom('\n', '\r\n'), ({ lines }, newline) => {
      expect(sniff(lines.join(newline))).toBe(true)
    })
  )
})

it('should map every statement to the shared shape', () => {
  fc.assert(
    fc.property(statement, ({ lines, expected }) => {
      let [mapped] = toStatements(parse(lines.join('\n')))
      let { currency } = expected.opening_balance

      expect(mapped.account.number).toBe(expected.account.identification)
      expect(mapped.account.currency).toBe(currency)
      expect(mapped.opening_balance).toEqual({
        amount: expected.opening_balance.amount,
        currency,
        date: expected.opening_balance.date,
      })
      expect(mapped.closing_balance).toEqual({
        amount: expected.closing_balance.amount,
        currency,
        date: expected.closing_balance.date,
      })
      expect(
        mapped.transactions.map((transaction) => ({
          amount: transaction.amount,
          currency: transaction.currency,
          booking_date: transaction.booking_date,
          value_date: transaction.value_date,
          code: transaction.code.proprietary?.code,
          reversal: transaction.return !== null,
          communication: transaction.communication,
        }))
      ).toEqual(
        expected.transactions.map((transaction) => ({
          amount: transaction.amount,
          currency,
          booking_date: transaction.entry_date,
          value_date: transaction.value_date,
          code: transaction.transaction_type + transaction.identification_code,
          reversal: transaction.mark.startsWith('R'),
          communication: transaction.information && {
            type: 'unstructured',
            value: transaction.information,
          },
        }))
      )

      // The amounts are whole numbers that add up to the closing balance
      let total = mapped.opening_balance!.amount
      for (let { amount } of mapped.transactions) {
        expect(Number.isSafeInteger(amount)).toBe(true)
        total += amount
      }
      expect(total).toBe(mapped.closing_balance!.amount)

      if (mapped.account.iban !== null) expect(isValidIban(mapped.account.iban)).toBe(true)
    })
  )
})

// ISO 13616: the check digits make the IBAN, with its first 4 characters moved to the end and every
// letter written as a number (A = 10, …, Z = 35), leave 1 when divided by 97
let iban = fc
  .tuple(fc.stringMatching(/^[A-Z]{2}$/), fc.stringMatching(/^[A-Z0-9]{10,30}$/))
  .map(([country, bban]) => {
    let digits = [...`${bban}${country}00`].map((char) => parseInt(char, 36)).join('')
    let check = `${98n - (BigInt(digits) % 97n)}`.padStart(2, '0')
    return `${country}${check}${bban}`
  })

it('should read the IBAN in the account identification, with or without the currency', () => {
  fc.assert(
    fc.property(
      statement,
      iban,
      fc.constantFrom('', ' ', '/'),
      fc.boolean(),
      ({ lines, expected }, iban, separator, withCurrency) => {
        let currency = expected.opening_balance.currency
        let account = withCurrency ? `${iban}${separator}${currency}` : iban
        let index = lines.findIndex((line) => line.startsWith(':25'))
        let tag = lines[index].slice(0, lines[index].indexOf(':', 1) + 1)

        let [mapped] = toStatements(parse(lines.with(index, `${tag}${account}`).join('\n')))
        expect(mapped.account).toMatchObject({ number: account, iban, currency })
      }
    )
  )
})

it('should read a file the same with a byte order mark in front of it', () => {
  fc.assert(
    fc.property(statement, ({ lines }) => {
      let file = lines.join('\n')

      expect(parse(`\ufeff${file}`)).toEqual(parse(file))
      expect(sniff(`\ufeff${file}`)).toBe(true)
    })
  )
})

// Field 25: option P has the identifier code on the next line, the field without an option has none
it('should throw on an identifier code in the field without option P, or none with option P', () => {
  fc.assert(
    fc.property(statement, ({ lines }) => {
      let at = lines.findIndex((line) => line.startsWith(':25'))
      let swapped = lines[at].startsWith(':25P:')
        ? lines.with(at, `:25:${lines[at].slice(5)}`)
        : lines.with(at, `:25P:${lines[at].slice(4)}`)

      expect(() => parse(swapped.join('\n'))).toThrow(`on line ${at + 1}`)
    })
  )
})

// Fields 20 and 21 must not start or end with a slash '/' and must not contain two consecutive
// slashes '//'
it('should throw on a reference with a slash at its start or end, or two in a row', () => {
  fc.assert(
    fc.property(
      statement,
      fc.constantFrom(':20:', ':21:'),
      fc.nat(),
      fc.constantFrom('start', 'end', 'inside'),
      ({ lines }, tag, position, where) => {
        let at = lines.findIndex((line) => line.startsWith(tag))
        fc.pre(at !== -1)

        let reference = lines[at].slice(4)
        let i = position % (reference.length + 1)
        let changed =
          where === 'start'
            ? `/${reference}`
            : where === 'end'
              ? `${reference}/`
              : `${reference.slice(0, i)}//${reference.slice(i)}`

        expect(() => parse(lines.with(at, `${tag}${changed}`).join('\n'))).toThrow(
          `Expected a reference without a slash at its start or end, or "//", got`
        )
      }
    )
  )
})

// Transaction type S: the identification code is the message type of a SWIFT message, 100 to 999
it('should only read an S transaction type with a message type of 100 to 999', () => {
  fc.assert(
    fc.property(date, fc.stringMatching(/^[A-Z0-9]{3}$/), (value, code) => {
      let read = () =>
        parse(
          [
            ':20:REF',
            ':25:1',
            ':28C:1',
            `:60F:C${value.zone}EUR0,`,
            `:61:${value.zone}C0,S${code}NONREF`,
            `:62F:C${value.zone}EUR0,`,
            '-',
          ].join('\n')
        )

      if (/^[1-9]\d\d$/.test(code)) {
        expect(read()[0].transactions[0].identification_code).toBe(code)
      } else {
        expect(read).toThrow(`Expected the message type of a SWIFT transfer, got "S${code}"`)
      }
    })
  )
})

// The entry date has no year, so it's the day in the year before, the same year or the year after
// that's closest to the value date. One that's as close in two years, or further than half a year,
// can't be told apart.
it('should read the entry date as the closest day with that month and day', () => {
  fc.assert(
    fc.property(
      date,
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: 1, max: 31 }),
      (value, month, day) => {
        let year = value.value.getUTCFullYear()
        let candidates = [year - 1, year, year + 1]
          .map((candidate) => new Date(Date.UTC(candidate, month - 1, day)))
          .filter((candidate) => candidate.getUTCDate() === day)
          .map((candidate) => ({
            iso: candidate.toISOString().slice(0, 10),
            days: Math.abs(candidate.getTime() - Date.parse(value.iso)) / 86_400_000,
          }))
          .sort((a, z) => a.days - z.days)
        let [closest, next] = candidates
        let expected =
          closest === undefined || closest.days > 183 || closest.days === next?.days
            ? null
            : closest.iso

        let entry = `${month}`.padStart(2, '0') + `${day}`.padStart(2, '0')
        let read = () =>
          parse(
            [
              ':20:REF',
              ':25:1',
              ':28C:1',
              `:60F:C${value.zone}EUR0,`,
              `:61:${value.zone}${entry}C0,NTRFNONREF`,
              `:62F:C${value.zone}EUR0,`,
              '-',
            ].join('\n')
          )[0].transactions[0].entry_date

        if (expected === null) {
          expect(read).toThrow(`Expected an entry date within half a year of ${value.iso}`)
        } else {
          expect(read()).toBe(expected)
        }
      }
    ),
    { numRuns: 1_000 }
  )
})

// An error quotes what it couldn't read, but only its start, because a field can hold someone's
// payments
it('should quote at most 40 characters of a field in an error', () => {
  fc.assert(
    fc.property(
      fc.oneof(statement, report),
      fc.nat(),
      fc.string({ minLength: 100, maxLength: 2_000 }),
      ({ lines }, which, garbage) => {
        let at = which % (lines.length - 1)
        let error: Error | null = null
        try {
          parse(lines.with(at, `${lines[at]}${garbage}`).join('\n'))
        } catch (caught) {
          error = caught as Error
        }
        fc.pre(error !== null)

        for (let [quoted] of error.message.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
          expect([...(JSON.parse(quoted) as string)].length).toBeLessThanOrEqual(41)
        }
        expect(error.message).not.toContain(garbage.slice(41))
      }
    )
  )
})
