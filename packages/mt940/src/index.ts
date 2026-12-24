// Specification, see the README for links:
// - Category 9 - Cash Management and Customer Status, Standards MT November 2024, Message Reference
//   Guide: MT 940 Customer Statement Message, pages 45 to 58. Each field below cites its section.
// - Standards MT November 2025, General Information: 6.2 Field Structure, page 42.
// - ING Format Description Structured MT940 & MT942 (Version 4), v6.0: Message Header and Footer,
//   page 12, for the blocks around the message, which the Message Reference Guide doesn't describe.

import { isoDate, quote } from '@robinmalfait/bank-statement-core'

export { sniff, toStatements } from './statements.ts'

export type Statement = ReturnType<typeof parseMessage>
export type Transaction = Statement['transactions'][number]
export type Balance = ReturnType<typeof parseBalance>

type Field = { tag: string; lines: string[]; lineNumber: number }
type Message = {
  envelope: {
    // Block 1, e.g. `F01KNABNL2HAXXX0000000000`
    basic_header: string | null
    // Block 2, e.g. `I940KNABNL2HXXXXN3020`
    application_header: string | null
    // Block 3, e.g. `{108:00000000002170}`
    user_header: string | null
    // Block 5, e.g. `{CHK:9D8A5B7E2C41}`
    trailer: string | null
  } | null
  fields: Field[]
  lineNumber: number
}

// A file contains one or more messages. Each message is one statement, or one page of a statement
// that is sent in multiple messages (see field 28C).
export function parse(mt940: string) {
  // Tools that save the file as UTF-8 can put a byte order mark in front of it
  let input = mt940.charCodeAt(0) === BYTE_ORDER_MARK ? mt940.slice(1) : mt940
  return splitMessages(input).map((message) => parseMessage(message))
}

// General Information, 6.2 Field Structure
//
// Each field starts on a new line with its tag, e.g. `:61:`. The text block of a message ends with a
// line that starts with `-`. Messages that went through the SWIFT network are wrapped in blocks:
//
// {1:F01KNABNL2HAXXX0000000000}{2:I940KNABNL2HXXXXN3020}{4:
// :20:C3D04MSOG35PHJLM
// …
// -}{5:{CHK:9D8A5B7E2C41}}
function splitMessages(mt940: string) {
  let messages: Message[] = []
  let current: Message | null = null
  let header: Partial<NonNullable<Message['envelope']>> | null = null
  let emptyLine: number | null = null

  for (let [i, untrimmed] of mt940.split('\n').entries()) {
    let lineNumber = i + 1
    // Some tools pad lines with blanks. This removes the carriage return of CRLF line endings too.
    let line = untrimmed.trimEnd()

    if (line === '') {
      emptyLine ??= lineNumber
      continue
    }

    // Field content can't contain empty lines. An empty line before the next field or the end of the
    // message doesn't belong to a field, and bunq writes them after `:86:`.
    let first = line.charCodeAt(0)
    if (current !== null && emptyLine !== null && first !== COLON && first !== HYPHEN) {
      throw new Error(`Unexpected empty line on line ${emptyLine}`)
    }
    emptyLine = null

    // Outside of a message: the envelope, or the first field of the next message
    if (current === null) {
      if (line.charCodeAt(0) === OPEN_CURLY) {
        let blocks = parseBlocks(line, lineNumber)
        for (let [id, content] of blocks) {
          switch (id) {
            case '1':
            case '2':
            case '3': {
              let name = BLOCKS[id]
              header ??= {}
              if (header[name] !== undefined) {
                throw new Error(`Duplicate block {${id}: on line ${lineNumber}`)
              }
              header[name] = content
              break
            }

            case '4': {
              current = {
                envelope: {
                  basic_header: header?.basic_header ?? null,
                  application_header: header?.application_header ?? null,
                  user_header: header?.user_header ?? null,
                  trailer: null,
                },
                fields: [],
                lineNumber,
              }
              header = null
              break
            }

            case '5': {
              let previous = messages.at(-1)?.envelope
              if (!previous || previous.trailer !== null || header !== null) {
                throw new Error(`Unexpected trailer block on line ${lineNumber}`)
              }
              previous.trailer = content
              break
            }
          }
        }
        continue
      }

      if (header !== null) {
        throw new Error(`Expected the text block {4:, got ${quote(line)} on line ${lineNumber}`)
      }
      if (!line.startsWith(':20:')) {
        throw new Error(`Expected a transaction reference number (:20:) on line ${lineNumber}`)
      }
      current = { envelope: null, fields: [], lineNumber }
    }

    // End of the text block: `-`, or `-}` in an envelope, which can be followed by the trailer
    if (line.charCodeAt(0) === HYPHEN) {
      let closing = current.envelope === null ? '-' : '-}'
      if (current.envelope === null ? line !== '-' : !line.startsWith('-}')) {
        throw new Error(
          `Expected "${closing}" to end the message, got ${quote(line)} on line ${lineNumber}`
        )
      }
      if (current.fields.length === 0) {
        throw new Error(`Expected a transaction reference number (:20:) on line ${lineNumber}`)
      }
      messages.push(current)
      current = null

      // The trailer can follow on the same line
      let rest = line.slice(2)
      if (rest !== '') {
        for (let [id, content] of parseBlocks(rest, lineNumber)) {
          if (id !== '5' || messages.at(-1)!.envelope!.trailer !== null) {
            throw new Error(`Unexpected block {${id}: on line ${lineNumber}`)
          }
          messages.at(-1)!.envelope!.trailer = content
        }
      }
      continue
    }

    // General Information, 6.2 Field Structure
    //
    // Each field consists of a colon, a tag of two digits with an optional letter, another colon and
    // the field content. Within the field content, a colon must never be used as the first character
    // of a line.
    if (line.charCodeAt(0) === COLON) {
      let cursor = new Cursor(line, 1)
      let digits = cursor.take(2, 2, isDigit)
      let option = cursor.take(0, 1, isUppercase)
      if (digits === null || !cursor.skip(COLON)) {
        throw new Error(`Expected a field tag, got ${quote(line)} on line ${lineNumber}`)
      }

      let tag = digits + option
      let content = cursor.rest()
      if (tag === '20' && current.fields.length > 0) {
        throw new Error(`Expected "-" to end the message, got ":20:" on line ${lineNumber}`)
      }
      current.fields.push({ tag, lines: [content], lineNumber })
      continue
    }

    let field = current.fields.at(-1)
    if (field === undefined) {
      throw new Error(`Expected a transaction reference number (:20:) on line ${lineNumber}`)
    }
    field.lines.push(line)
  }

  if (current !== null) {
    let closing = current.envelope === null ? '-' : '-}'
    throw new Error(
      `Expected "${closing}" to end the message that starts on line ${current.lineNumber}`
    )
  }
  if (header !== null) throw new Error(`Expected the text block {4: at the end of the file`)

  return messages
}

const BLOCKS = { 1: 'basic_header', 2: 'application_header', 3: 'user_header' } as const

// ING Format Description, Message Header and Footer
//
// Blocks are `{<identifier>:<content>}`, where the content of blocks 3 and 5 consists of blocks
// itself. The text block `{4:` is last on its line, its content starts on the next line.
function parseBlocks(line: string, lineNumber: number) {
  let blocks: [id: '1' | '2' | '3' | '4' | '5', content: string][] = []
  let position = 0

  while (position < line.length) {
    let id = line[position + 1]
    let code = line.charCodeAt(position + 1)
    if (
      line.charCodeAt(position) !== OPEN_CURLY ||
      !(code >= ONE && code <= FIVE) ||
      line.charCodeAt(position + 2) !== COLON
    ) {
      throw new Error(`Expected a block, got ${quote(line.slice(position))} on line ${lineNumber}`)
    }

    if (id === '4') {
      if (position + 3 !== line.length) {
        throw new Error(
          `Expected the text block to start on the next line, got ${quote(line)} on line ${lineNumber}`
        )
      }
      blocks.push([id, ''])
      break
    }

    let depth = 0
    let end = position
    for (; end < line.length; end++) {
      let code = line.charCodeAt(end)
      if (code === OPEN_CURLY) depth++
      else if (code === CLOSE_CURLY && --depth === 0) break
    }
    if (depth !== 0) throw new Error(`Expected the end of block {${id}: on line ${lineNumber}`)

    blocks.push([id as '1' | '2' | '3' | '5', line.slice(position + 3, end)])
    position = end + 1
  }

  return blocks
}

function parseMessage({ fields, envelope, lineNumber }: Message) {
  let position = 0

  function take(...tags: string[]) {
    let field = fields[position]
    if (field === undefined || !tags.includes(field.tag)) return null
    position += 1
    return field
  }

  function expect(name: string, ...tags: string[]) {
    let field = take(...tags)
    if (field !== null) return field

    let expected = tags.map((tag) => `:${tag}:`).join(' or ')
    let actual = fields[position]
    throw new Error(
      actual === undefined
        ? `Expected ${name} (${expected}) in the message that starts on line ${lineNumber}`
        : `Expected ${name} (${expected}), got :${actual.tag}: on line ${actual.lineNumber}`
    )
  }

  // MT 940 - 1. Field 20: Transaction Reference Number (16x), page 46
  //
  // This field specifies the reference assigned by the Sender to unambiguously identify the message.
  let transactionReference = read(expect('a transaction reference number', '20'), reference)

  // MT 940 - 2. Field 21: Related Reference (16x), optional, page 47
  //
  // If the MT 940 is sent in response to an MT 920 Request Message, this field must contain the field
  // 20 Transaction Reference Number of the request message.
  let related = take('21')
  let relatedReference = related && read(related, reference)

  // MT 940 - 3. Field 25a: Account Identification, page 47
  //
  // No letter option: 35x (Account)
  // Option P: 35x (Account) followed by 4!a2!a2!c[3!c] (Identifier Code) on the next line
  let accountField = expect('an account identification', '25', '25P')
  let account = read(accountField, (lines) => parseAccount(lines, accountField.tag))

  // MT 940 - 4. Field 28C: Statement Number/Sequence Number (5n[/5n]), page 48
  let { statement_number, sequence_number } = read(
    expect('a statement number', '28C'),
    parseStatementNumber
  )

  // MT 940 - 5. Field 60a: Opening Balance, page 48
  //
  // F = first opening balance
  // M = intermediate opening balance, for each following message of the same statement
  let opening = expect('an opening balance', '60F', '60M')
  let openingBalance = Object.assign(read(opening, parseBalance), {
    intermediate: opening.tag === '60M',
  })
  let { currency } = openingBalance

  // The first two characters of the three character currency code in fields 60a, 62a, 64 and 65
  // must be the same for all occurrences. The balances can only be compared in the same currency.
  function balance(field: Field) {
    let balance = read(field, parseBalance)
    if (balance.currency !== currency) {
      throw new Error(
        `Expected the currency ${currency}, got ${balance.currency} on line ${field.lineNumber}`
      )
    }
    return balance
  }

  // MT 940 - 6. Field 61: Statement Line, page 49, each one optionally followed by
  // MT 940 - 7. Field 86: Information to Account Owner (6*65x), page 54
  let transactions = []
  for (let field = take('61'); field !== null; field = take('61')) {
    let line = read(field, parseStatementLine)

    // The funds code is the 3rd character of the currency code
    if (line.funds_code !== null && line.funds_code !== currency[2]) {
      throw new Error(
        `Expected the funds code ${currency[2]} of ${currency}, got ${line.funds_code} on line ${field.lineNumber}`
      )
    }

    let information = take('86')
    transactions.push(
      Object.assign(line, {
        information: information && read(information, (lines) => text(lines, 6)),
      })
    )
  }

  // MT 940 - 8. Field 62a: Closing Balance (Booked Funds), page 55
  //
  // F = final closing balance
  // M = intermediate closing balance, when the statement continues in the next message
  let closing = expect('a closing balance', '62F', '62M')
  let closingBalance = Object.assign(balance(closing), { intermediate: closing.tag === '62M' })

  // MT 940 - 9. Field 64: Closing Available Balance (Available Funds), optional, page 56
  let available = take('64')
  let closingAvailableBalance = available && balance(available)

  // MT 940 - 10. Field 65: Forward Available Balance, optional and repetitive, page 56
  let forwardAvailableBalances = []
  for (let field = take('65'); field !== null; field = take('65')) {
    forwardAvailableBalances.push(balance(field))
  }

  // MT 940 - 11. Field 86: Information to Account Owner (6*65x), about the statement as a whole,
  // page 57
  let statementInformation = take('86')
  let information = statementInformation && read(statementInformation, (lines) => text(lines, 6))

  let unexpected = fields[position]
  if (unexpected !== undefined) {
    throw new Error(`Unexpected field :${unexpected.tag}: on line ${unexpected.lineNumber}`)
  }

  // The opening balance and the statement lines have to add up to the closing balance. A total past
  // the safe integers would be rounded, and could then match a closing balance that's wrong.
  let expected = openingBalance.amount
  for (let { amount } of transactions) {
    expected += amount
    if (!Number.isSafeInteger(expected)) {
      throw new Error(
        `Expected the statement lines to add up to a smaller amount in the message that starts on line ${lineNumber}`
      )
    }
  }
  if (closingBalance.amount !== expected) {
    throw new Error(
      `Expected the closing balance to be ${expected}, got ${closingBalance.amount} on line ${closing.lineNumber}`
    )
  }

  return {
    envelope,
    transaction_reference: transactionReference,
    related_reference: relatedReference,
    account,
    statement_number,
    sequence_number,
    opening_balance: openingBalance,
    transactions,
    closing_balance: closingBalance,
    closing_available_balance: closingAvailableBalance,
    forward_available_balances: forwardAvailableBalances,
    information,
  }
}

// Adds the line number to errors about the content of a field
function read<T>(field: Field, parseField: (lines: string[]) => T) {
  try {
    return parseField(field.lines)
  } catch (error) {
    throw new Error(`${(error as Error).message} on line ${field.lineNumber}`, { cause: error })
  }
}

// General Information, 6.2 Field Structure
//
// The field content must not be composed entirely of blank characters
//
// The lengths of `x` fields aren't checked, because banks write longer lines than the specification
// allows (bunq writes `:86:` lines of more than 65 characters), and a longer text doesn't change how
// the rest of the message reads.
function text(lines: string[], maxLines = 1) {
  if (lines.length > maxLines) {
    throw new Error(`Expected at most ${maxLines} line(s), got ${lines.length}`)
  }
  let value = lines.join('\n')
  if (value.trim() === '') throw new Error(`Expected a value, got ${quote(value)}`)
  return value
}

// Fields 20 and 21: This field must not start or end with a slash '/' and must not contain two
// consecutive slashes '//'.
function reference(lines: string[]) {
  let value = text(lines)
  if (value.startsWith('/') || value.endsWith('/') || value.includes('//')) {
    throw new Error(
      `Expected a reference without a slash at its start or end, or "//", got ${quote(value)}`
    )
  }
  return value
}

function parseAccount(lines: string[], tag: string) {
  if (tag === '25') {
    return { identification: text(lines), identifier_code: null }
  }

  // Identifier Code: 4!a2!a2!c[3!c], a BIC
  let [identification, identifierCode = ''] = lines
  let cursor = new Cursor(identifierCode)
  let isBic =
    cursor.take(4, 4, isUppercase) !== null &&
    cursor.take(2, 2, isUppercase) !== null &&
    cursor.take(2, 2, isAlphanumeric) !== null &&
    (cursor.done || cursor.take(3, 3, isAlphanumeric) !== null) &&
    cursor.done
  if (lines.length !== 2 || !isBic) {
    throw new Error(`Expected an account and identifier code, got ${quote(lines.join('\n'))}`)
  }
  return { identification: text([identification]), identifier_code: identifierCode }
}

function parseStatementNumber(lines: string[]) {
  let cursor = new Cursor(text(lines))
  let statement = cursor.take(1, 5, isDigit)
  let sequence = cursor.skip(SLASH) ? cursor.take(1, 5, isDigit) : undefined
  if (statement === null || sequence === null || !cursor.done) {
    throw new Error(`Expected a statement number, got ${quote(lines[0])}`)
  }

  return {
    // The sequential number of the statement. It should be reset to 1 on 1 January of each year.
    statement_number: statement,

    // The sequence number of the message within that statement, when more than one message is sent
    // for one statement. It starts at 1.
    sequence_number: sequence ?? null,
  }
}

// 1!a6!n3!a15d (D/C Mark)(Date)(Currency)(Amount)
function parseBalance(lines: string[]) {
  let value = text(lines)
  let cursor = new Cursor(value)
  let mark = cursor.take(1, 1, isDebitOrCredit)
  let date = cursor.take(6, 6, isDigit)
  let currency = cursor.take(3, 3, isUppercase)
  if (mark === null || date === null || currency === null) {
    throw new Error(`Expected a balance, got ${quote(value)}`)
  }
  let amount = cursor.rest()
  return {
    // C = the balance is a credit balance
    // D = the balance is a debit balance
    /** Whole number in thousandths, negative for a debit balance, e.g.: `-1250000` is -1250.000 */
    amount: mark === 'D' ? 0 - parseAmount(amount) : parseAmount(amount),

    // YYMMDD
    date: parseDate(date),

    // ISO 4217 currency code
    currency,
  }
}

// 6!n[4!n]2a[1!a]15d1!a3!c16x[//16x]
// [34x]
//
// (Value Date)(Entry Date)(Debit/Credit Mark)(Funds Code)(Amount)(Transaction Type)(Identification
// Code)(Reference for the Account Owner)(Reference of the Account Servicing Institution)
// (Supplementary Details)
function parseStatementLine(lines: string[]) {
  if (lines.length > 2) {
    throw new Error(`Expected at most 2 lines, got ${lines.length}`)
  }

  let [line, supplementaryDetails = null] = lines
  let cursor = new Cursor(line)
  let valueDate = cursor.take(6, 6, isDigit)
  let entryDate = isDigit(cursor.peek()) ? cursor.take(4, 4, isDigit) : undefined
  let reversal = cursor.skip(UPPERCASE_R)
  let debitOrCredit = cursor.take(1, 1, isDebitOrCredit)
  let fundsCode = cursor.take(0, 1, isUppercase)
  let amount = cursor.take(1, Infinity, isAmount)
  let type = cursor.take(1, 1, isTransactionType)
  let code = cursor.take(3, 3, isAlphanumeric)
  if (
    valueDate === null ||
    entryDate === null ||
    debitOrCredit === null ||
    amount === null ||
    type === null ||
    code === null
  ) {
    throw new Error(`Expected a statement line, got ${quote(line)}`)
  }

  // Transaction Type S: the remaining characters must be in the range 100-999
  if (type === 'S' && !(consistsOf(code, isDigit) && code >= '100')) {
    throw new Error(`Expected the message type of a SWIFT transfer, got ${quote(type + code)}`)
  }

  let mark = (reversal ? 'R' : '') + debitOrCredit
  let references = cursor.rest()
  let separator = references.indexOf('//')
  let ownerReference = separator === -1 ? references : references.slice(0, separator)
  let servicerReference = separator === -1 ? null : references.slice(separator + 2)

  let value_date = parseDate(valueDate)

  return {
    // The date on which the debit/credit is effective (YYMMDD)
    value_date,

    // The date on which the transaction is booked to the account (MMDD)
    entry_date: entryDate === undefined ? null : parseEntryDate(entryDate, value_date),

    // C  = Credit
    // D  = Debit
    // RC = Reversal of Credit (debit entry)
    // RD = Reversal of Debit (credit entry)
    mark: mark as 'C' | 'D' | 'RC' | 'RD',

    // The 3rd character of the currency code, if needed
    funds_code: fundsCode || null,

    /** Whole number in thousandths, negative for a debit entry, e.g.: `-9680` is -9.680 */
    amount: mark === 'D' || mark === 'RC' ? 0 - parseAmount(amount) : parseAmount(amount),

    // S = SWIFT transfer: the Identification Code is the message type of the SWIFT message that
    //     resulted in this entry
    // N = Non-SWIFT transfer: the Identification Code indicates the type of the entry
    // F = First advice: the Identification Code indicates the type of the entry
    transaction_type: type as 'S' | 'N' | 'F',
    identification_code: code,

    // The reference of the message (SWIFT or any other) or document that resulted in this entry.
    // `NONREF` when no reference is available.
    account_owner_reference: text([ownerReference]),

    // The reference of the advice or instruction sent by the account servicing institution
    account_servicer_reference: servicerReference === null ? null : text([servicerReference]),

    // Additional information on the entry, on the next line
    supplementary_details: supplementaryDetails && text([supplementaryDetails]),
  }
}

// 15d: The integer part of Amount must contain at least one digit. The decimal comma ',' is mandatory
// and is included in the maximum length.
//
// Amounts are whole numbers in thousandths, because adding decimal numbers results in rounding errors.
// E.g.: `0.1 + 0.2` is `0.30000000000000004`
function parseAmount(input: string) {
  let comma = input.indexOf(',')
  let integers = input.slice(0, comma)
  let decimals = input.slice(comma + 1)
  if (
    comma === -1 ||
    input.length > 15 ||
    integers === '' ||
    !consistsOf(integers, isDigit) ||
    !consistsOf(decimals, isDigit)
  ) {
    throw new Error(`Expected an amount, got ${quote(input)}`)
  }

  // No currency has more than 3 decimals in ISO 4217. Zeros after them don't change the amount.
  let end = decimals.length
  while (end > 3 && decimals.charCodeAt(end - 1) === ZERO) end--
  if (end > 3) throw new Error(`Expected at most 3 decimals, got ${quote(input)}`)

  let amount = Number(integers + decimals.slice(0, end).padEnd(3, '0'))
  if (!Number.isSafeInteger(amount))
    throw new Error(`Expected a smaller amount, got ${quote(input)}`)
  return amount
}

// Dates are strings instead of `Date`s, because MT940 doesn't specify a timezone and a `Date` could
// end up on a different day depending on the timezone.
//
// YYMMDD: `251224` is `2025-12-24`. MT940 files from before 2000 are not imported anymore.
function parseDate(input: string) {
  try {
    return isoDate(
      2000 + Number(input.slice(0, 2)),
      Number(input.slice(2, 4)),
      Number(input.slice(4))
    )
  } catch {
    throw new Error(`Expected a date, got ${quote(input)}`)
  }
}

// The entry date has no year. It's the one closest to the value date, which can be in the previous or
// next year around New Year. Every day of the year is less than half a year away from the value date,
// except February 29, and a day exactly half a leap year away, which is as close in the year before as
// in the year after.
function parseEntryDate(input: string, valueDate: string) {
  let year = Number(valueDate.slice(0, 4))
  let month = Number(input.slice(0, 2))
  let day = Number(input.slice(2))
  let value = Date.UTC(year, Number(valueDate.slice(5, 7)) - 1, Number(valueDate.slice(8)))

  let closest: string | null = null
  let distance = Infinity
  let tie = false
  for (let candidate of [year - 1, year, year + 1]) {
    // `Date.UTC` rolls February 29 over to March 1 in a year that doesn't have it
    let date = Date.UTC(candidate, month - 1, day)
    if (new Date(date).getUTCDate() !== day || month < 1 || month > 12) continue

    let days = Math.abs(date - value) / DAY
    if (days === distance) tie = true
    if (days < distance) {
      closest = isoDate(candidate, month, day)
      distance = days
      tie = false
    }
  }
  if (closest === null || distance > HALF_A_YEAR || tie) {
    throw new Error(
      `Expected an entry date within half a year of ${valueDate}, got ${quote(input)}`
    )
  }
  return closest
}

const DAY = 24 * 60 * 60 * 1000
const HALF_A_YEAR = 183

// Reads a field from left to right. Its methods follow the notation of the specification, e.g. `6!n`
// (exactly 6 digits) is `take(6, 6, isDigit)` and `5n` (up to 5 digits) is `take(1, 5, isDigit)`.
class Cursor {
  private input: string
  private position: number

  constructor(input: string, position = 0) {
    this.input = input
    this.position = position
  }

  // At most `max` characters that `accepts` allows, or `null` when there are fewer than `min`
  take(min: number, max: number, accepts: (code: number) => boolean) {
    let start = this.position
    while (
      this.position - start < max &&
      this.position < this.input.length &&
      accepts(this.input.charCodeAt(this.position))
    ) {
      this.position++
    }
    if (this.position - start < min) {
      this.position = start
      return null
    }
    return this.input.slice(start, this.position)
  }

  // Whether the next character is `code`, which is then skipped
  skip(code: number) {
    if (this.peek() !== code) return false
    this.position++
    return true
  }

  peek() {
    return this.input.charCodeAt(this.position)
  }

  rest() {
    let rest = this.input.slice(this.position)
    this.position = this.input.length
    return rest
  }

  get done() {
    return this.position === this.input.length
  }
}

function consistsOf(value: string, accepts: (code: number) => boolean) {
  for (let i = 0; i < value.length; i++) {
    if (!accepts(value.charCodeAt(i))) return false
  }
  return true
}

// n = digits
function isDigit(code: number) {
  return code >= ZERO && code <= NINE
}

// a = uppercase letters
function isUppercase(code: number) {
  return code >= UPPERCASE_A && code <= UPPERCASE_Z
}

// c = uppercase letters and digits
function isAlphanumeric(code: number) {
  return isDigit(code) || isUppercase(code)
}

// d = digits and the decimal comma
function isAmount(code: number) {
  return isDigit(code) || code === COMMA
}

function isDebitOrCredit(code: number) {
  return code === UPPERCASE_C || code === UPPERCASE_D
}

function isTransactionType(code: number) {
  return code === UPPERCASE_S || code === UPPERCASE_N || code === UPPERCASE_F
}

const BYTE_ORDER_MARK = 0xfeff
const HYPHEN = 0x2d
const COMMA = 0x2c
const SLASH = 0x2f
const COLON = 0x3a
const OPEN_CURLY = 0x7b
const CLOSE_CURLY = 0x7d
const ZERO = 0x30
const ONE = 0x31
const FIVE = 0x35
const NINE = 0x39
const UPPERCASE_A = 0x41
const UPPERCASE_C = 0x43
const UPPERCASE_D = 0x44
const UPPERCASE_F = 0x46
const UPPERCASE_N = 0x4e
const UPPERCASE_R = 0x52
const UPPERCASE_S = 0x53
const UPPERCASE_Z = 0x5a
