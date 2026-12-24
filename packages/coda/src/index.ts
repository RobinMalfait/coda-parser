// Specification (2.7):
// - NL: https://febelfin.be/media/pages/publicaties/2023/febelfin-standaarden-voor-online-bankieren/80b1b846f1-1764229574/standard-coda-nl_-2025.pdf
// - EN: https://febelfin.be/media/pages/publicaties/2023/febelfin-standaarden-voor-online-bankieren/5d601609cd-1754302976/standard-coda-2.7-en.pdf

import { isoDate, quote } from '@robinmalfait/bank-statement-core'

type Line = { line: string; lineNumber: number }

export type Statement = ReturnType<typeof parseStatement>
export type Communication = Movement['communication'] | Information['communication']
export type Information = ReturnType<typeof parseInformation>
export interface Movement extends ReturnType<typeof parseMovement> {
  // Additional information about this movement
  information: Information[]

  // When the amount of this movement is a total, the movements it consists of. These amounts are
  // already included in the amount of this movement.
  details: Movement[]
}

export { toStatements } from './statements.ts'

// Whether the text looks like a CODA file, without parsing it. It starts with header record 0: `0`,
// 4 zeros, the creation date (DDMMYY), the bank identification number and application code `05`.
// Every record is 128 characters long, or shorter when a tool stripped its trailing whitespace.
export function sniff(text: string) {
  // A line that's longer than 128 characters isn't a record, so there's no need to read further
  let head = text.trimStart().slice(0, 130)
  let end = head.indexOf('\n')
  let line = (end === -1 ? head : head.slice(0, end)).trimEnd()
  return (
    line.length >= 16 &&
    line.length <= 128 &&
    line.startsWith('00000') &&
    isDigits(line.slice(5, 11)) &&
    line.slice(14, 16) === '05'
  )
}

// A single file can contain multiple statements, each one starts with its own header record
export function parse(coda: string) {
  let statements: Line[][] = []

  // Not `trim`, because that would also remove the blank lines before the first record, and with them
  // the line numbers in errors
  let text = coda.charCodeAt(0) === BYTE_ORDER_MARK ? coda.slice(1) : coda

  for (let [i, record] of text.split('\n').entries()) {
    let line = record.endsWith('\r') ? record.slice(0, -1) : record
    if (line.trim() === '') continue

    // What comes after position 128 isn't part of any zone, so it would be lost without an error
    if (line.length > 128 && line.slice(128).trim() !== '') {
      throw new Error(`Expected at most 128 characters, got ${line.length} on line ${i + 1}`)
    }

    if (line[0] === '0') {
      statements.push([])
    } else if (statements.length === 0) {
      throw new Error(`Expected a header record on line ${i + 1}`)
    }

    // Some tools strip trailing whitespace, but every record is 128 characters long
    statements[statements.length - 1].push({
      line: line.slice(0, 128).padEnd(128),
      lineNumber: i + 1,
    })
  }

  let result = statements.map((records) => parseStatement(records))

  // A trailer that says it's the last file can't be followed by another one. The other way around
  // can't be checked: most files with a single statement end with code 1 as well.
  for (let i = 0; i < result.length - 1; i++) {
    if (result[i].trailer.multiple_file_code === 2) {
      throw new Error(
        `Expected the end of the file after the last file, got a header record on line ${statements[i + 1][0].lineNumber}`
      )
    }
  }

  return result
}

function parseStatement(records: Line[]) {
  let header: ReturnType<typeof parseHeader> | null = null
  let oldBalance: ReturnType<typeof parseOldBalance> | null = null
  let newBalance: ReturnType<typeof parseNewBalance> | null = null
  let movements: Movement[] = []
  let freeCommunications: ReturnType<typeof parseFreeCommunication>[] = []
  let trailer: ReturnType<typeof parseTrailer> | null = null

  // The last movement, this can be a detail of another movement
  let current: Movement | null = null

  // The last movement or information record, these share their detail numbers
  let previous: { sequence: string; detail_sequence: string } | null = null

  let previousOrder = -1

  // The first line of a detail that isn't preceded by its total
  let detailWithoutTotal: number | null = null

  // Movements and information records are split in multiple parts. Part 1 is always present, parts 2
  // and 3 are optional but directly follow the previous part.
  let position = 0
  function takePart(type: string) {
    let line = records[position + 1]?.line
    if (!line?.startsWith(type)) return null

    position += 1

    // Both the sequence number and detail number must be the same
    if (line.slice(2, 10) !== records[position - 1].line.slice(2, 10)) {
      throw new Error(
        `Record ${type} on line ${records[position].lineNumber} does not belong to the previous record`
      )
    }

    return line
  }

  function takeParts(part2: string, part3: string) {
    let start = position
    let parts = [takePart(part2), takePart(part3)] as const

    // Next code (see 5.5): 1 when part 2 or 3 of the same record follows, 0 on the last part
    for (let i = start; i <= position; i++) {
      let { line, lineNumber } = records[i]
      let expected = i < position ? '1' : '0'
      if (line[125] !== expected) {
        throw new Error(
          `Expected the next code to be ${expected}, got ${quote(line[125])} on line ${lineNumber}`
        )
      }
    }

    return parts
  }

  // Adds the line number to errors about the contents of a record
  function read<T>(lineNumber: number, parseRecord: () => T) {
    try {
      return parseRecord()
    } catch (error) {
      throw new Error(`${(error as Error).message} on line ${lineNumber}`, { cause: error })
    }
  }

  for (; position < records.length; position++) {
    let { line, lineNumber } = records[position]

    if (trailer !== null) {
      throw new Error(`Unexpected record after the trailer record on line ${lineNumber}`)
    }

    // Only movements, information records and free communications can be repeated
    let order = RECORD_ORDER[line[0]]
    let isRepeatable = line[0] === '2' || line[0] === '3' || line[0] === '4'
    if (order < previousOrder || (order === previousOrder && !isRepeatable)) {
      throw new Error(`Duplicate or misplaced record on line ${lineNumber}`)
    }
    previousOrder = order

    // Movement and information records consist of multiple parts
    switch (line[0] === '2' || line[0] === '3' ? line.slice(0, 2) : line[0]) {
      // 0 = header record
      case '0': {
        header = read(lineNumber, () => parseHeader(line))
        break
      }

      // 1 = old balance
      case '1': {
        oldBalance = read(lineNumber, () => parseOldBalance(line))
        break
      }

      // 2 = movement
      case '21': {
        let [part2, part3] = takeParts('22', '23')
        current = {
          ...read(lineNumber, () => parseMovement(line, part2, part3)),
          information: [],
          details: [],
        }
        if (previous !== null && !isNext(previous, current)) {
          throw new Error(`Duplicate or misplaced movement on line ${lineNumber}`)
        }

        let parent = movements.at(-1)
        if (
          parent?.sequence === current.sequence &&
          parent.detail_sequence === '0000' &&
          // After detail 9999, the detail number starts at 0000 again
          (current.detail_sequence !== '0000' || previous?.detail_sequence === '9999')
        ) {
          // Type 9 is a detail of type 7, which can be a detail itself
          let last = parent.details.at(-1)
          if (current.transaction_code.type === '9' && last?.transaction_code.type === '7') {
            parent = last
          }

          parent.details.push(current)
        } else {
          // Only checked at the end, because whether a detail may come without its total depends on
          // the new balance
          if (current.detail_sequence !== '0000') detailWithoutTotal ??= lineNumber
          movements.push(current)
        }
        previous = current
        break
      }

      // 3 = additional information about the movement that precedes it
      case '31': {
        let [part2, part3] = takeParts('32', '33')
        let information = read(lineNumber, () => parseInformation(line, part2, part3))
        if (information.sequence !== current?.sequence) {
          throw new Error(
            `Information record on line ${lineNumber} does not belong to the previous movement`
          )
        }
        // The detail number goes up with every information record. Some banks give the first one the
        // detail number of its movement.
        let last = current.information.at(-1) ?? current
        if (
          !isNext(last, information) &&
          !(last === current && information.detail_sequence === current.detail_sequence)
        ) {
          throw new Error(`Duplicate or misplaced information record on line ${lineNumber}`)
        }
        current.information.push(information)
        previous = information
        break
      }

      // 8 = new balance
      case '8': {
        newBalance = read(lineNumber, () => parseNewBalance(line))

        if (oldBalance !== null) {
          let { type, number, currency } = oldBalance.account
          let account = parseAccount(type, line.slice(4, 41))
          if (account.number !== number || account.currency !== currency) {
            throw new Error(`Expected the same account as the old balance on line ${lineNumber}`)
          }
        }
        break
      }

      // 4 = free communication
      case '4': {
        let communication = read(lineNumber, () => parseFreeCommunication(line))
        let last = communication

        // The link code is also set when a different free communication is following, only the ones
        // with the same sequence number belong together.
        while (records[position + 1]?.line.startsWith(`4 ${communication.sequence}`)) {
          position += 1
          let { line, lineNumber } = records[position]
          let next = read(lineNumber, () => parseFreeCommunication(line))
          if (!isNext(last, next)) {
            throw new Error(`Duplicate or misplaced free communication on line ${lineNumber}`)
          }
          communication.text += next.text
          last = next
        }

        communication.text = collapseWhitespace(communication.text.trim())
        freeCommunications.push(communication)
        break
      }

      // 9 = trailer record
      case '9': {
        trailer = read(lineNumber, () => parseTrailer(line))
        break
      }

      default: {
        // Only the record identification, the line number already tells which record it is
        throw new Error(`Unexpected record "${line.slice(0, 2)}" on line ${lineNumber}`)
      }
    }
  }

  let firstLine = records[0].lineNumber
  if (header === null) throw new Error(`Missing header record in statement on line ${firstLine}`)
  if (oldBalance === null) throw new Error(`Missing old balance in statement on line ${firstLine}`)
  // Only an empty file doesn't have a new balance
  if (newBalance === null && (movements.length > 0 || freeCommunications.length > 0)) {
    throw new Error(`Missing new balance in statement on line ${firstLine}`)
  }
  if (trailer === null) throw new Error(`Missing trailer record in statement on line ${firstLine}`)

  // The trailer and new balance tell whether the file is complete
  let numberOfRecords = 0
  for (let { line } of records) {
    if (line[0] === '1' || line[0] === '2' || line[0] === '3' || line[0] === '8') numberOfRecords++
  }
  let { debit, credit } = calculateTotals(movements)
  let lastLine = records[records.length - 1].lineNumber
  for (let [name, actual, expected] of [
    ['number of records', numberOfRecords, trailer.number_of_records],
    ['total debit amount', debit, trailer.debit_amount],
    ['total credit amount', credit, trailer.credit_amount],
  ] as const) {
    if (actual !== expected) {
      throw new Error(`Expected the ${name} to be ${expected}, got ${actual} on line ${lastLine}`)
    }
  }

  let balance = {
    old: oldBalance.balance,

    // An empty file (without movements) doesn't have a new balance
    new: newBalance,
  }

  // Details aren't part of the totals or the balances, so without their total they would be movements
  // that aren't counted. Only a separate application has them, in a different file than the total.
  if (detailWithoutTotal !== null && !isSeparateApplication({ header, balance })) {
    throw new Error(`Expected the total of the detail on line ${detailWithoutTotal}`)
  }

  let newBalanceLine = records.find(({ line }) => line[0] === '8')?.lineNumber ?? firstLine
  read(newBalanceLine, () => checkBalance({ header, balance, movements }))

  return {
    header,
    account: oldBalance.account,
    balance,
    movements,
    free_communications: freeCommunications,
    trailer,
  }
}

// Details without their total (detail number other than 0000) are not part of the totals
function calculateTotals(movements: Movement[]) {
  let debit = 0
  let credit = 0
  for (let { amount, detail_sequence } of movements) {
    if (detail_sequence !== '0000') continue
    if (amount < 0) debit -= amount
    else credit += amount
  }
  return { debit, credit }
}

function checkBalance({
  header,
  balance,
  movements,
}: Pick<Statement, 'header' | 'balance' | 'movements'>) {
  // An empty file doesn't have a new balance
  if (balance.new === null && movements.length === 0) return
  if (isSeparateApplication({ header, balance })) return

  let { debit, credit } = calculateTotals(movements)
  let expected = balance.old.balance + credit - debit
  if (balance.new?.balance !== expected) {
    throw new Error(`Expected the new balance to be ${expected}, got ${balance.new?.balance}`)
  }
}

// Both balances are zero in a "separate application" (see 7.2.1), it only contains some movements
function isSeparateApplication({ header, balance }: Pick<Statement, 'header' | 'balance'>) {
  return (
    header.external_application_code !== '00000' &&
    balance.old.balance === 0 &&
    balance.new?.balance === 0
  )
}

// Sequence and detail numbers start again after 9999
function isNext(
  previous: { sequence: string; detail_sequence: string },
  next: { sequence: string; detail_sequence: string }
) {
  let key: keyof typeof next = previous.sequence === next.sequence ? 'detail_sequence' : 'sequence'
  return Number(next[key]) > Number(previous[key]) || previous[key] === '9999'
}

// Header record 0
function parseHeader(line: string) {
  // Another version or application has its zones in other positions, so reading it as this one would
  // return wrong values
  for (let [zone, actual, expected] of [
    ['zeros', line.slice(1, 5), '0000'],
    ['application code', line.slice(14, 16), '05'],
    ['version code', line[127], '2'],
  ]) {
    if (actual !== expected)
      throw new Error(`Expected the ${zone} to be ${expected}, got ${quote(actual)}`)
  }

  let stream = new StringStream(line)

  return {
    // Creation date (DDMMYY) - Repairing or duplicating does not alter the original creation date.
    date: parseDate(stream.skip(1 + 4).take(6)),

    // Bank identification number or zeros
    bank_identification_number: stream.take(3),

    // Application code = 05
    application_code: stream.take(2),

    // If duplicate "D", otherwise blank
    duplicate: stream.take(1) === 'D',

    // File reference as determined by the bank or blank
    file_reference: stream.skip(7).text(10),

    account: {
      // Name addressee
      name: stream.text(26),

      // BIC of the bank holding the account (8 characters followed by 3 blanks or 11 characters)
      bic: stream.text(11),

      // Identification number of the Belgium-based account holder: 0 + company number
      identification_number: stream.take(11),
    },

    // Code "separate application"
    external_application_code: stream.skip(1).take(5),

    // Blank or Transaction reference
    transaction_reference: stream.text(16),

    // Blank or Related reference
    related_reference: stream.text(16),

    // Version code = 2
    version: parseNumber(stream.skip(7).take(1)),
  }
}

// Data record - "old balance" 1
function parseOldBalance(line: string) {
  return {
    account: {
      // Name of the account holder
      name: line.slice(64, 90).trim(),

      // Account description
      description: line.slice(90, 125).trim(),

      ...parseAccount(
        // Account structure
        //
        // 0 = Belgian account number
        // 1 = foreign account number
        // 2 = IBAN of the Belgian account number
        // 3 = IBAN of the foreign account number
        parseNumber(line[1]),

        // Account number and currency code (see 7.5)
        line.slice(5, 42)
      ),
    },

    balance: {
      // Sequence number statement of account on paper or Julian date or zeros.
      //
      // This number may be different from the number specified in the ‘new balance’ record (contact
      // your bank for concrete specifications).
      //
      // In case of a non-Belgian account number: last 3 positions of the first part of the statement
      // of account number
      sequence_number: line.slice(2, 5),

      // Old balance sign:
      //
      // 0 = credit
      // 1 = debit

      // Old balance
      //
      // (12 pos. + 3 decimals)
      /** Whole number in thousandths, e.g.: `17752120` is 17752.120 */
      balance: parseSignedAmount(line.slice(43, 58), line[42]),

      // Old balance date (DDMMYY)
      //
      // In an empty file, this will be the ‘new balance’ date of the latest file including movement.
      // This date will be changed only after the next file including movement.
      //
      // As for separate applications, this field contains the creation date of the previous file.
      date: parseOptionalDate(line.slice(58, 64)),

      // Sequence number of the coded statement of account or zeros.
      //
      // Each year, this number starts at 001 and will be increased by 1 each time a file with or
      // without movement is created.
      //
      // As for a non-Belgian account number: last 3 positions of the first part of the statement of
      // account number
      coda_sequence_number: line.slice(125, 128),
    },
  }
}

function parseAccount(structure: number, line: string) {
  let stream = new StringStream(line)

  switch (structure) {
    // 0 = Belgian account number
    case 0:
      // 12 N Belgian account number
      // 1 AN blank
      // 3 AN ISO currency code or blank
      // 1 N qualification code or blank
      // 2 AN ISO country code or blank
      // 3 AN blank spaces
      // 15 AN extension zone or blank
      return {
        type: 0 as const,
        type_description: 'Belgian account number',
        number: stream.text(12),
        currency: stream.skip(1).text(3),
        qualification_code: stream.text(1),
        country: stream.text(2),
        extension_zone: stream.skip(3).text(15),
      }

    // 1 = Foreign account number
    case 1:
      // 34 AN foreign account number
      // 3 AN ISO currency code of the account (optional for counterparty)
      return {
        type: 1 as const,
        type_description: 'Foreign account number',
        number: stream.text(34),
        currency: stream.text(3),
      }

    // 2 = IBAN of the Belgian account number
    case 2:
      // 31 AN IBAN (Belgian number)
      // 3 AN extension zone or blank
      // 3 AN ISO currency code of the account (optional for counterparty)
      return {
        type: 2 as const,
        type_description: 'IBAN of the Belgian account number',
        number: stream.text(31),
        extension_zone: stream.text(3),
        currency: stream.text(3),
      }

    // 3 = IBAN of the foreign account number
    case 3:
      // 34 AN IBAN (foreign account number)
      // 3 AN ISO currency code of the account (optional for counterparty)
      return {
        type: 3 as const,
        type_description: 'IBAN of the foreign account number',
        number: stream.text(34),
        currency: stream.text(3),
      }

    default:
      throw new Error(`Unknown account structure: ${structure}`)
  }
}

// Data record 2.1, 2.2 and 2.3 - "movement record"
function parseMovement(line: string, optionalPart2: string | null, optionalPart3: string | null) {
  // Everything in an omitted part is blank
  let part2 = optionalPart2 ?? ' '.repeat(128)
  let part3 = optionalPart3 ?? ' '.repeat(128)

  return {
    // Continuous sequence number
    //
    // Starts at 0001 and is increased by 1 for each movement record referring to another movement
    // on the daily statement of account. If there are more than 9,999 transactions, the number goes
    // up to 0000 and then 0001.
    sequence: parseDigits(line.slice(2, 6)),

    // Detail number starts at 0000 and is increased by 1 for each movement record for the same
    // continuous sequence number. If there are more than 9,999 details relating to one single
    // transaction, the number goes up to 0000 and then 0001.
    detail_sequence: parseDigits(line.slice(6, 10)),

    // Reference number of the bank
    //
    // This information is purely informative.
    reference_number: line.slice(10, 31).trim(),

    // Movement sign:
    //
    // 0 = credit
    // 1 = debit

    /** Whole number in thousandths, e.g.: `-9680` is -9.680. Negative amounts are debits. */
    amount: parseSignedAmount(line.slice(32, 47), line[31]),

    // Value date or 000000 if not known (DDMMYY)
    value_date: parseOptionalDate(line.slice(47, 53)),

    // Transaction code (see enclosure II)
    transaction_code: parseTransactionCode(line.slice(53, 61)),

    // Communication zone:
    //
    // - if pos. 62 = 0 free communication in pos. 63 up to 115
    // - if pos. 62 = 1 type of structured communication in pos. 63 up to 65, and communication as
    //   of pos. 66 (see enclosure III)
    communication: parseCommunicationMovement(
      line.slice(62, 115) + part2.slice(10, 63) + part3.slice(82, 125),
      line[61]
    ),

    // Entry date DDMMYY
    entry_date: parseOptionalDate(line.slice(115, 121)),

    // Sequence number statement of account on paper or Julian date or zeros.
    //
    // As for a non-Belgian account number: last 3 positions of the first part of the statement of
    // account number.
    sequence_number: line.slice(121, 124),

    // Globalisation code
    //
    // Marks the beginning and end of a globalisation for each hierarchy level.
    globalisation_code: line[124],

    // Customer reference or blank: see 7.8
    customer_reference: part2.slice(63, 98).trim(),

    // BIC (8 or 11 characters) of the counterparty's bank or blank
    bic: part2.slice(98, 109).trim(),

    // Type of R-transaction or blank
    // 1 : Reject
    // 2 : Return
    // 3 : Refund
    // 4 : Reversal
    // 5 : Cancellation
    r_transaction_type: part2[112].trim(),

    // ISO Reason Return Code or blanks
    //
    // For a list of possible codes, see
    // http://www.iso20022.org/external_code_list.page
    //
    // EPC Guidance on reason codes for SDD R-transactions
    r_reason: part2.slice(113, 117).trim(),

    // "CategoryPurpose": see 7.6
    category_purpose: part2.slice(117, 121).trim(),

    // "Purpose": see 7.6
    purpose: part2.slice(121, 125).trim(),

    counterparty: {
      // Counterparty's account number and currency code or blank
      account: parseCounterpartyAccount(part3.slice(10, 47)),

      // Counterparty's name
      name: part3.slice(47, 82).trim(),
    },
  }
}

// The specification doesn't tell which account structure (see 7.5) is used for the counterparty, so it
// has to be derived from the contents
function parseCounterpartyAccount(input: string) {
  // Belgian account number, followed by the currency. E.g.: `001548226815 EUR0BE`
  if (isDigits(input.slice(0, 12)) && input[12] === ' ' && isCurrency(input.slice(13, 16))) {
    return { number: input.slice(0, 12), currency: input.slice(13, 16) }
  }

  // Foreign account number or IBAN (34 characters), followed by the currency
  let currency = input.slice(34).trim()
  if (currency !== '') return { number: input.slice(0, 34).trim(), currency }

  // Some banks put the currency right behind the account number, separated by whitespace. E.g.:
  // `BE34359648312345 EUR`
  let value = input.trimEnd()
  let trailing = value.slice(-3)
  let number = value.slice(0, -3).trimEnd()
  if (
    isCurrency(trailing) &&
    number !== '' &&
    number.length < value.length - 3 &&
    !hasWhitespace(number)
  ) {
    return { number, currency: trailing }
  }
  return { number: input.trim(), currency: '' }
}

// Data record 3.1, 3.2 and 3.3 - "information record"
function parseInformation(
  line: string,
  optionalPart2: string | null,
  optionalPart3: string | null
) {
  // Everything in an omitted part is blank
  let part2 = optionalPart2 ?? ' '.repeat(128)
  let part3 = optionalPart3 ?? ' '.repeat(128)

  return {
    // Continuous sequence number: must be identical to the continuous sequence number of the
    // movement record to which the information record refers.
    sequence: parseDigits(line.slice(2, 6)),

    // Detail number
    detail_sequence: parseDigits(line.slice(6, 10)),

    // Reference number added by the bank: must be identical to the reference number of the movement
    // record to which the information record refers.
    reference_number: line.slice(10, 31).trim(),

    // Transaction code
    transaction_code: parseTransactionCode(line.slice(31, 39)),

    // Communication:
    //
    // - if pos. 40 = 0 free communication in pos. 41 to 113
    // - if pos. 40 = 1 type of structured communication in pos. 41 to 43 and actual communication
    //   as of pos. 44 (see enclosure III)
    communication: parseCommunicationDetail(
      line.slice(40, 113) + part2.slice(10, 115) + part3.slice(10, 100),
      line[39]
    ),
  }
}

// Data record 8 - "new balance"
function parseNewBalance(line: string) {
  return {
    // Sequence number statement of account on paper or Julian date or zeros: This number may be
    // different from the number specified in the ‘old balance’ record.
    //
    // 000 in case of a separate application.
    //
    // As for a non-Belgian account number: last 3 positions of the first part of the statement of
    // account number.
    sequence_number: line.slice(1, 4),

    // New balance sign:
    //
    // 0 = credit
    // 1 = debit

    // New balance
    //
    // (12 pos. + 3 decimals)
    /** Whole number in thousandths, e.g.: `17752120` is 17752.120 */
    balance: parseSignedAmount(line.slice(42, 57), line[41]),

    // New balance date (DDMMYY)
    date: parseOptionalDate(line.slice(57, 63)),
  }
}

// Data record 4 - "free communication"
function parseFreeCommunication(line: string) {
  return {
    // Continuous sequence number: starts at 0001 and is increased by 1 for each record referring to
    // another 'free communication'
    sequence: parseDigits(line.slice(2, 6)),

    // Detail number: starts at 0000 and is increased by 1 for each record of the same 'free
    // communication'
    detail_sequence: parseDigits(line.slice(6, 10)),

    // Text of the free communication
    text: line.slice(32, 112),
  }
}

// Trailer record 9
function parseTrailer(line: string) {
  return {
    // Number of records 1, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3 and 8
    number_of_records: parseNumber(line.slice(16, 22)),

    // Debit movement
    //
    // Sum of the amounts in type 2 records with detail number 0000
    // 12 pos. + 3 decimals
    /** Whole number in thousandths, e.g.: `17752120` is 17752.120 */
    debit_amount: parseNumber(line.slice(22, 37)),

    // Credit movement:
    //
    // Sum of the amounts in type 2 records with detail number 0000
    // 12 pos. + 3 decimals
    /** Whole number in thousandths, e.g.: `17752120` is 17752.120 */
    credit_amount: parseNumber(line.slice(37, 52)),

    // Multiple file code:
    //
    // 1 = another file is following
    // 2 = last file
    multiple_file_code: parseMultipleFileCode(line[127]),
  }
}

function parseMultipleFileCode(code: string) {
  switch (code) {
    case '1':
      return 1 as const
    case '2':
      return 2 as const
    default:
      throw new Error(`Unknown multiple file code: ${quote(code)}`)
  }
}

function parseTransactionCode(input: string) {
  parseDigits(input)
  let family = input.slice(1, 3)
  let transaction = input.slice(3, 5)
  let category = input.slice(5, 8)

  return {
    // Type
    type: input[0],

    // 01 to 39: Domestic or local SEPA transactions
    // 41 to 79: Foreign/non-SEPA transactions
    // 80 to 89: Other families
    family,
    family_description: FAMILIES[family] ?? UNKNOWN,

    // Transaction, the meaning depends on the family
    transaction,
    transaction_description: TRANSACTIONS[family]?.[transaction] ?? UNKNOWN,

    // Category
    category,
    category_description: CATEGORIES[category] ?? UNKNOWN,
  }
}

// Communication:
//
// - if pos. 40 = 0 free communication in pos. 41 to 113
// - if pos. 40 = 1 type of structured communication in pos. 41 to 43 and actual communication
//   as of pos. 44 (see enclosure III)
function parseCommunicationDetail(line: string, type: string) {
  let stream = new StringStream(line)

  switch (type) {
    // None or unstructured
    case '0':
      return { type: 'unstructured' as const, value: collapseWhitespace(line.trim()) }

    // Structured
    case '1': {
      let code = stream.take(3)
      switch (code) {
        // Data concerning the counterparty
        case '001':
          return {
            type: 'structured' as const,
            code: 1 as const,
            code_description: 'Data concerning the counterparty',

            // Name
            name: stream.text(70),

            // Street, number, bus
            address: collapseWhitespace(stream.text(35)),

            // Locality
            locality: collapseWhitespace(stream.text(35)),

            // Identification code
            identification_code: stream.text(35),
          }

        // Communication from the bank
        case '002':
          return {
            type: 'structured' as const,
            code: 2 as const,
            code_description: 'Communication from the bank',
            value: stream.lines(4, 35),
          }

        // Counterparty's banker
        case '004':
          return {
            type: 'structured' as const,
            code: 4 as const,
            code_description: "Counterparty's banker",
            value: stream.lines(4, 35),
          }

        // Data concerning the correspondent
        case '005':
          return {
            type: 'structured' as const,
            code: 5 as const,
            code_description: 'Data concerning the correspondent',
            value: stream.lines(4, 35),
          }

        // Information concerning the detail amount
        case '006':
          return {
            type: 'structured' as const,
            code: 6 as const,
            code_description: 'Information concerning the detail amount',

            // Description of the detail
            description: stream.text(30),

            // Currency (ISO code)
            currency: stream.text(3),

            /**
             * Amount of the detail
             *
             * Whole number in thousandths, e.g.: `-9680` is -9.680. Negative amounts are debits.
             */
            amount: parseSignedAmount(
              stream.text(12 + 3) || '0',
              // Sign of the amount
              //
              // 0 = Credit
              // 1 = Debit
              // Blank when the zone is unused
              stream.text(1) || '0'
            ),

            // Category
            category: stream.number(3),
          }

        // Information concerning the detail cash
        case '007':
          return {
            type: 'structured' as const,
            code: 7 as const,
            code_description: 'Information concerning the detail cash',

            // Number of notes / coins
            number: stream.number(7),

            /**
             * Note / coin denomination
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            denomination: stream.amount(3),

            /**
             * Total amount
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            total: stream.amount(12),
          }

        // Identification of the ultimate beneficiary/creditor (SEPA SCT/SDD)
        case '008':
          return {
            type: 'structured' as const,
            code: 8 as const,
            code_description: 'Identification of the ultimate beneficiary/creditor',

            // Name
            name: stream.text(70),

            // Identification code
            identification_code: stream.text(35),
          }

        // Identification of the ultimate ordering customer/debtor (SEPA SCT/SDD)
        case '009':
          return {
            type: 'structured' as const,
            code: 9 as const,
            code_description: 'Identification of the ultimate ordering customer/debtor',

            // Name
            name: stream.text(70),

            // Identification code
            identification_code: stream.text(35),
          }

        // Information pertaining to sale or purchase of securities
        case '010':
          return {
            type: 'structured' as const,
            code: 10 as const,
            code_description: 'Information pertaining to sale or purchase of securities',

            // Order number (number given by the bank)
            order_number: stream.text(13),

            // Number or reference of the "securities" file (number given by the bank)
            bank_reference_number: stream.text(15),

            // Customer reference
            customer_reference_number: stream.text(13),

            // Type of "securities code"
            //
            // 01 = SVM
            // 02 = ISIN (ISO)
            // 04 = Telekurs (Switz.)
            // 05 = Cedol (London)
            // 06 = Cedel (Luxemburg)
            // 07 = Euroclear
            // 08 = Wertpapier (Germany)
            // 09 = EOE (European Options Exchange)
            // 99 = Internal code
            securities_code_type: stream.text(2),
            get securities_code_type_description() {
              return SECURITIES_CODE_TYPES[this.securities_code_type] ?? UNKNOWN
            },

            // Code of the security
            securities_code_value: stream.text(15),

            // Method of entry
            //
            // N = Nominal
            // U = Per unit
            method: stream.text(1),

            // Number (12 N (8+4))
            number: stream.number(8, 4),

            // Currency of issue (ISO currency code)
            currency: stream.text(3),

            // Number of security per transaction unit
            //
            // Normal case = 0001
            // Option = number of securities per option (e.g.: 0010, 0100, 0250, 1000, etc.)
            number_per_transaction_unit: stream.number(4),

            // Currency of quotation (ISO currency code)
            quotation_currency: stream.text(3),

            // Stock Exchange rate in the currency of quotation (method of quotation = method of entry)
            // 8 + 4 pos N
            stock_exchange_rate: stream.number(8, 4),

            // Exchange rate of the currency of quotation in relation to the reference currency
            // 4 + 8 pos N
            exchange_rate: stream.number(4, 8),

            // Name of the security
            // (3 = nature (alphabetical SVM code), 1 = blanks, 36 = name)
            name: stream.text(40),

            // Bordereau number
            bordereau_number: stream.text(13),

            // Number of the coupon attached
            coupon_number: stream.text(8),

            // Payment day of the coupon
            coupon_payment_date: stream.text(8),

            // Country, Stock Exchange and market
            country_stock_exchange_market: stream.text(30),

            // Date of purchase/sale (DDMMMYYYY)
            purchase_sale_date: stream.date(8),

            // Nature of the transaction (e.g.: capital redemption)
            nature: stream.text(24),

            /**
             * Nominal value
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            nominal_value: stream.amount(12),
          }

        // Information pertaining to coupons
        case '011':
          return {
            type: 'structured' as const,
            code: 11 as const,
            code_description: 'Information pertaining to coupons',

            // Order number (number given by the bank)
            order_number: stream.text(13),

            // Number or reference of the "securities" file of the client (number given by the bank)
            bank_reference_number: stream.text(15),

            // Customer reference
            customer_reference_number: stream.text(13),

            // Type of "securities code"
            // 01 = SVM
            // 02 = ISIN (ISO)
            // 04 = Telekurs (Switz.)
            // 05 = Cedol (London)
            // 06 = Cedel (Luxemburg)
            // 07 = Euroclear
            // 08 = Wertpapier (Germany)
            // 09 = EOE (European Options Exchange)
            // 99 = Internal code
            securities_code_type: stream.text(2),
            get securities_code_type_description() {
              return SECURITIES_CODE_TYPES[this.securities_code_type] ?? UNKNOWN
            },

            // Code of the security
            securities_code_value: stream.text(15),

            // Number
            number: stream.number(8, 4),

            // Name of the security
            // (3 = nature (alphabetical SVM code), 1 = blanks, 36 = name)
            name: stream.text(40),

            // Currency of issue (ISO currency code)
            currency: stream.text(3),

            /**
             * Amount of coupon
             *
             * Decimal number, not in thousandths like the other amounts, because it has 6 decimals
             */
            coupon_amount: stream.number(8, 6),

            // Type of amount
            //
            // 1 = dividend
            // 2 = interest
            amount_type: stream.number(1),
            get amount_type_description() {
              return COUPON_TYPES[this.amount_type] ?? UNKNOWN
            },

            /**
             * Foreign tax rate (in the currency of payment)
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            foreign_tax_rate: stream.amount(12),

            // Nature of the transaction (e.g.: half-yearly coupon, advance)
            nature: stream.text(24),

            // Number of the coupon paid
            coupon_number: stream.text(6),

            // Date (DDMMYY)
            date: stream.date(6),

            // Exchange rate
            exchange_rate: stream.number(4, 8),

            // Currency chosen for the payment (for payments with option)
            //
            // 3 pos AN (ISO currency code)
            currency_payment: stream.text(3),

            /**
             * Nominal value
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            nominal_value: stream.amount(12),
          }

        // Types that are not part of the specification (yet)
        default:
          return { type: 'unknown' as const, code, value: line.slice(3).trim() }
      }
    }

    default:
      throw new Error(`Unknown communication type`)
  }
}

function parseCommunicationMovement(line: string, type: string) {
  let stream = new StringStream(line)

  switch (type) {
    // None or unstructured
    case '0':
      return { type: 'unstructured' as const, value: collapseWhitespace(line.trim()) }

    // Structured
    case '1': {
      let code = stream.take(3)
      switch (code) {
        // Payment with a structured format communication applying the ISO standard 11649: Structured
        // creditor reference to remittance information
        case '100':
          return {
            type: 'structured' as const,
            code: 100 as const,
            code_description:
              'Payment with a structured format communication applying the ISO standard 11649: Structured creditor reference to remittance information',
            // RF + 2 check digits + max. 21 characters
            value: stream.text(2 + 2 + 21),
          }

        // Credit transfer or cash payment with structured format communication
        case '101':
          return {
            type: 'structured' as const,
            code: 101 as const,
            code_description:
              'Credit transfer or cash payment with structured format communication',
            value: stream.text(10 + 2),
          }

        // Credit transfer or cash payment with reconstituted structured format communication
        case '102':
          return {
            type: 'structured' as const,
            code: 102 as const,
            code_description:
              'Credit transfer or cash payment with reconstituted structured format communication',
            value: stream.text(10 + 2),
          }

        // Number (e.g. of the cheque, of the card, etc.)
        case '103':
          return {
            type: 'structured' as const,
            code: 103 as const,
            code_description: 'Number (e.g. of the cheque, of the card, etc.)',
            value: stream.text(12),
          }

        // Original amount of the transaction
        case '105':
          return {
            type: 'structured' as const,
            code: 105 as const,
            code_description: 'Original amount of the transaction',

            /**
             * Gross amount in the currency of the account
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            gross_amount_currency_account: stream.amount(12),

            /**
             * Gross amount in the original currency
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            gross_amount_original_currency: stream.amount(12),

            // Rate
            rate: stream.number(4, 8),

            // Currency (ISO currency code)
            currency: stream.text(3),

            // Structured format communication
            structured_format_communication: stream.text(12),

            // Country code of the principal (ISO country code)
            country_code_principal: stream.text(2),

            /**
             * Equivalent in EUR
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            equivalent_eur: stream.amount(12),
          }

        // Method of calculation (VAT, withholding tax on income, commission, etc.)
        case '106':
          return {
            type: 'structured' as const,
            code: 106 as const,
            code_description:
              'Method of calculation (VAT, withholding tax on income, commission, etc.)',

            /**
             * Equivalent in the currency of the account
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            equivalent_currency_account: stream.amount(12),

            /**
             * Amount on which % in calculated
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            amount: stream.amount(12),

            // Percent
            percent: stream.number(4, 8),

            // Minimum
            // 1 = Minimum applicable
            // 2 = Minimum not applicable
            minimum: stream.text(1) === '1',

            /**
             * Equivalent in EUR
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            equivalent_eur: stream.amount(12),
          }

        // Closing
        case '108':
          return {
            type: 'structured' as const,
            code: 108 as const,
            code_description: 'Closing',

            /**
             * Equivalent in the currency of the account
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            equivalent_currency_account: stream.amount(12),

            // Interest rates, calculation basis
            interest_rates_calculation_basis: stream.number(15),

            // Interest
            interest: stream.number(4, 8),

            // Period from ... to ... (DDMMYYDDMMYY)
            period: {
              from: stream.date(6),
              to: stream.date(6),
            },
          }

        // POS credit - Globalisation
        case '111':
          return {
            type: 'structured' as const,
            code: 111 as const,
            code_description: 'POS credit — Globalisation',

            // Card scheme:
            // 1 = Bancontact/Mister Cash
            // 2 = Maestro
            // 3 = Private
            // 4 = Debit Mastercard
            // 5 = TINA
            // 6 = Visa debit
            // 9 = Other
            card_scheme: stream.number(1),
            get card_scheme_description() {
              return CARD_SCHEMES[this.card_scheme] ?? UNKNOWN
            },

            // POS number
            pos_number: stream.text(6),

            // Period number
            period_number: stream.text(3),

            first_transaction: {
              // Sequence number of first transaction
              sequence_number: stream.text(6),

              // Date of first transaction (DDMMYY)
              date: stream.date(6),
            },

            last_transaction: {
              // Sequence number of last transaction
              sequence_number: stream.text(6),

              // Date of last transaction (DDMMYY)
              date: stream.date(6),
            },

            // Transaction type
            //
            // 0 = Cumulative
            // 1 = Withdrawal
            // 2 = Cumulative on network
            // 5 = POS others
            // 7 = Distribution sector
            // 8 = Teledata
            // 9 = Fuel
            transaction_type: stream.number(1),
            get transaction_type_description() {
              return POS_GLOBALISATION_TRANSACTION_TYPES[this.transaction_type] ?? UNKNOWN
            },

            // Identification of terminal
            //
            // 16 = Name
            // 10 = Locality
            identification_terminal: {
              name: collapseWhitespace(stream.text(16)),
              locality: collapseWhitespace(stream.text(10)),
            },
          }

        // ATM/POS debit
        case '113':
          return {
            type: 'structured' as const,
            code: 113 as const,
            code_description: 'ATM/POS debit',

            // Masked PAN or card number
            masked_pan: stream.text(16),

            // Card scheme
            //
            // 1 = Bancontact/Mister Cash
            // 2 = Maestro
            // 3 = Private
            // 4 = Debit Mastercard
            // 5 = TINA
            // 6 = Visa debit
            // 9 = Other
            card_scheme: stream.number(1),
            get card_scheme_description() {
              return CARD_SCHEMES[this.card_scheme] ?? UNKNOWN
            },

            // Terminal number
            terminal_number: stream.number(6),

            // Sequence number of transaction
            sequence_number: stream.number(6),

            date: stream.date(6 + 4),

            // Transaction type
            //
            // 1 = Withdrawal
            // 2 = Proton loading
            // 3 = Reimbursement Proton balance
            // 4 = Reversal of purchases
            // 5 = POS others
            // 7 = Distribution sector
            // 8 = Teledata
            // 9 = Fuel
            transaction_type: stream.number(1),
            get transaction_type_description() {
              return ATM_POS_DEBIT_TRANSACTION_TYPES[this.transaction_type] ?? UNKNOWN
            },

            // Identification of terminal
            //
            // 16 = Name
            // 10 = Town / city
            identification_terminal: {
              name: stream.text(16),
              city: stream.text(10),
            },

            /**
             * Original amount
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            original_amount: stream.amount(12),

            // Rate
            rate: stream.number(4, 8),

            // Currency
            currency: stream.text(3),

            // Volume
            volume: stream.number(3, 2),

            // Product code
            //
            // 01 = Premium with lead substitute
            // 02 = Europremium
            // 03 = Diesel
            // 04 = LPG
            // 06 = Premium plus 98 oct
            // 07 = Regular unleaded
            // 08 = Domestic fuel oil
            // 09 = Lubricants
            // 10 = Petrol
            // 11 = Premium 99+
            // 12 = Avgas
            // 16 = Other types
            product_code: stream.number(2),
            get product_code_description() {
              return PRODUCT_CODES[this.product_code] ?? UNKNOWN
            },

            /**
             * Unit price
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            unit_price: stream.amount(2),
          }

        // POS credit - individual transaction
        case '114':
          return {
            type: 'structured' as const,
            code: 114 as const,
            code_description: 'POS credit — individual transaction',

            // Card scheme
            //
            // 1 = Bancontact/Mister Cash
            // 2 = Maestro
            // 3 = Private
            // 4 = Debit Mastercard
            // 5 = TINA
            // 6 = Visa debit
            // 9 = Other
            card_scheme: stream.number(1),
            get card_scheme_description() {
              return CARD_SCHEMES[this.card_scheme] ?? UNKNOWN
            },

            // POS number
            pos_number: stream.text(6),

            // Period number
            period_number: stream.number(3),

            // Sequence number of transaction
            sequence_number: stream.number(6),

            date: stream.date(6 + 4),

            // Transaction type
            //
            // 1 = Withdrawal
            // 5 = POS others
            // 7 = Distribution sector
            // 8 = Teledata
            // 9 = Fuel
            transaction_type: stream.number(1),
            get transaction_type_description() {
              return POS_CREDIT_TRANSACTION_TYPES[this.transaction_type] ?? UNKNOWN
            },

            // Identification of terminal (16 = Name, 10 = Town / city)
            identification_terminal: {
              name: stream.text(16),
              city: stream.text(10),
            },

            // Reference of the transaction
            reference: stream.text(16),
          }

        // Terminal cash deposit
        case '115':
          return {
            type: 'structured' as const,
            code: 115 as const,
            code_description: 'Terminal cash deposit',

            // (Masked) PAN or card number
            masked_pan: stream.text(16),

            // Card scheme
            //
            // 3 = Private
            // 9 = Other
            card_scheme: stream.number(1),
            get card_scheme_description() {
              return CARD_SCHEMES[this.card_scheme] ?? UNKNOWN
            },

            // Terminal number
            terminal_number: stream.number(6),

            // Sequence number of transaction
            sequence_number: stream.number(6),

            payment_day: stream.date(6 + 4),

            // Validation date (DDMMYY)
            validation_date: stream.date(6),

            // Sequence number of validation
            sequence_number_validation: stream.number(6),

            /**
             * Original amount (given by the customer)
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            original_amount_customer: stream.amount(12),

            // Conformity code or blank
            conformity_code: stream.text(1),

            // Identification of terminal (16 = Name, 10 = Locality)
            identification_terminal: {
              name: collapseWhitespace(stream.text(16)),
              locality: collapseWhitespace(stream.text(10)),
            },

            // Message (structured or free)
            message: stream.text(12),
          }

        // Commercial bills
        case '121':
          return {
            type: 'structured' as const,
            code: 121 as const,
            code_description: 'Commercial bills',

            /**
             * Amount of the bill
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            amount: stream.amount(12),

            // Maturity date of the bill (DDMMYY)
            maturity_date: stream.date(6),

            // Conventional Maturity date (Conventional maturity for periodic discounts)
            conventional_maturity_date: stream.date(6),

            // Date of issue of the bill (DDMMYY)
            issue_date: stream.date(6),

            // Company number (0 + company number)
            company_number: stream.text(1 + 10),

            // Currency (ISO currency code)
            currency: stream.text(3),

            // Number of the bill
            number: stream.skip(3).text(13),

            // Exchange rate
            exchange_rate: stream.number(4, 8),
          }

        // Bills - calculation of interest
        case '122':
          return {
            type: 'structured' as const,
            code: 122 as const,
            code_description: 'Bills — calculation of interest',

            // Number of days
            number_of_days: stream.number(4),

            // Interest rate
            interest_rate: stream.number(4, 8),

            /**
             * Basic amount of the calculation
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            basic_amount: stream.amount(12),

            // Minimum rate
            //
            // 1 = Minimum applicable
            // 2 = Minimum not applicable
            minimum_rate: stream.text(1) === '1',

            // Number of the bill
            number: stream.text(13),

            // Maturity date of the bill (DDMMYY)
            maturity_date: stream.date(6),
          }

        // Fees and commissions
        case '123':
          return {
            type: 'structured' as const,
            code: 123 as const,
            code_description: 'Fees and commissions',

            // Starting date (DDMMYY)
            starting_date: stream.date(6),

            // Maturity date (DDMMYY) if guarantee without fixed term: 999999
            maturity_date: stream.date(6),

            /**
             * Basic amount
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            basic_amount: stream.amount(12),

            // Percentage
            percentage: stream.number(4, 8),

            // Term in days
            term_in_days: stream.number(4),

            // Minimum rate
            //
            // 1 = Minimum applicable
            // 2 = Minimum not applicable
            minimum_rate: stream.text(1) === '1',

            // Guarantee number (no. allocated by the bank)
            guarantee_number: stream.text(13),
          }

        // Number of the credit card
        case '124':
          return {
            type: 'structured' as const,
            code: 124 as const,
            code_description: 'Number of the credit card',

            // Masked PAN or card number
            masked_pan: stream.text(20),

            // Issuing institution
            //
            // 1 = Mastercard
            // 2 = Visa
            // 3 = American Express
            // 4 = Diners Club
            // 9 = Other
            issuing_institution: stream.number(1),
            get issuing_institution_description() {
              return ISSUING_INSTITUTIONS[this.issuing_institution] ?? UNKNOWN
            },

            // Invoice number (is used when the credit card issuer allocates a sequence number to
            // the invoices)
            invoice_number: stream.text(12),

            // Identification number (is used for credit card issuers who centralize the information
            // on the card(s) under the client identification number)
            identification_number: stream.text(15),

            // Date
            date: stream.date(6),
          }

        // Credit
        case '125':
          return {
            type: 'structured' as const,
            code: 125 as const,
            code_description: 'Credit',

            // Account number of the credit
            account_number: stream.text(12),

            // Extension zone of account number of the credit
            extension_zone_account_number: stream.text(15),

            /**
             * Old balance of the credit
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            old_balance: stream.amount(12),

            /**
             * New balance of the credit
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            new_balance: stream.amount(12),

            /**
             * Amount (equivalent in foreign currency)
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            amount: stream.amount(12),

            // Currency (ISO currency code)
            currency: stream.text(3),

            // Starting date (DDMMYY)
            start_date: stream.date(6),

            // End date (DDMMYY)
            end_date: stream.date(6),

            // Nominal interest rate or rate of charge
            nominal_interest_rate: stream.number(4, 8),

            // Reference of transaction on credit account
            reference: stream.text(13),
          }

        // Term investments
        case '126':
          return {
            type: 'structured' as const,
            code: 126 as const,
            code_description: 'Term investments',

            // Deposit number
            deposit_number: stream.text(15),

            /**
             * Deposit amount
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            deposit_amount: stream.amount(12),

            /**
             * Equivalent in the currency of the account
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            equivalent_currency_account: stream.amount(12),

            // Starting date (DDMMYY)
            start_date: stream.date(6),

            // End date (DDMMYY)
            end_date: stream.date(6),

            // Interest rate
            interest_rate: stream.number(4, 8),

            /**
             * Amount of interest
             *
             * Whole number in thousandths, e.g.: `17752120` is 17752.120
             */
            amount_of_interest: stream.amount(12),

            // Currency (ISO currency code)
            currency: stream.text(3),

            // Rate
            rate: stream.number(4, 8),
          }

        // European direct debit (SEPA)
        case '127':
          return {
            type: 'structured' as const,
            code: 127 as const,
            code_description: 'European direct debit (SEPA)',

            // Settlement date (DDMMYY)
            settlement_date: stream.date(6),

            // Type direct debit
            //
            // 0 = Unspecified
            // 1 = Recurrent
            // 2 = One-off
            // 3 = 1st (Recurrent)
            // 4 = Last (Recurrent)
            type_direct_debit: stream.number(1),
            get type_direct_debit_description() {
              return DIRECT_DEBIT_TYPES[this.type_direct_debit] ?? UNKNOWN
            },

            // Direct debit scheme
            //
            // 0 = Unspecified
            // 1 = SEPA core
            // 2 = SEPA B2B
            direct_debit_scheme: stream.number(1),
            get direct_debit_scheme_description() {
              return DIRECT_DEBIT_SCHEMES[this.direct_debit_scheme] ?? UNKNOWN
            },

            // Paid or reason for refused payment
            //
            // 0 = Paid
            // 1 = Technical problem
            // 2 = Reason not specified
            // 3 = Debtor disagrees
            // 4 = Debtor's account problem
            paid_or_reason_for_refused_payment: stream.number(1),
            get paid_or_reason_for_refused_payment_description() {
              return (
                DIRECT_DEBIT_PAYMENT_REASONS[this.paid_or_reason_for_refused_payment] ?? UNKNOWN
              )
            },

            // Creditor's identification code
            creditor_identification_code: stream.text(35),

            // Mandate reference
            mandate_reference: stream.text(35),

            // Communication
            communication: stream.text(62),

            // Type of R transaction
            //
            // 0 = Paid
            // 1 = Reject
            // 2 = Return
            // 3 = Refund
            // 4 = Reversal
            // 5 = Cancellation
            type_of_r_transaction: stream.number(1),
            get type_of_r_transaction_description() {
              return R_TRANSACTION_TYPES[this.type_of_r_transaction] ?? UNKNOWN
            },

            // Reason
            reason: stream.text(4),
          }

        // Types that are not part of the specification (yet)
        default:
          return { type: 'unknown' as const, code, value: line.slice(3).trim() }
      }
    }

    default:
      throw new Error('Unknown movement communication type')
  }
}

function parseDigits(input: string) {
  if (!isDigits(input)) throw new Error(`Expected a number, got ${quote(input)}`)
  return input
}

function parseNumber(input: string) {
  // `Number` is too forgiving on its own. E.g.: `Number('')` is `0` and `Number('X')` is `NaN`
  return Number(parseDigits(input))
}

// Amounts are whole numbers in thousandths, because adding decimal numbers results in rounding errors.
// E.g.: `0.1 + 0.2` is `0.30000000000000004`
//
// 0 = credit
// 1 = debit
function parseSignedAmount(digits: string, sign: string) {
  switch (sign) {
    case '0': {
      return parseNumber(digits)
    }
    case '1': {
      // Not `-parseNumber(digits)`, because that results in `-0` when there is no amount
      return 0 - parseNumber(digits)
    }
    default: {
      throw new Error(`Unknown sign: ${quote(sign)}`)
    }
  }
}

// Date zones can be unused or unknown, in which case they are blank or contain zeros. A guarantee without fixed term uses `999999` as its maturity date.
function parseOptionalDate(input: string) {
  return isRepeated(input, ZERO) || isRepeated(input, NINE) ? null : parseDate(input)
}

// Dates don't have a timezone in the specification, therefore they are strings instead of `Date`s, which
// could end up on a different day depending on the timezone.
//
// - DDMMYY:     `2025-12-24`
// - DDMMYYYY:   `2025-12-24`
// - DDMMYYHHMM: `2025-12-24T10:30`
function parseDate(input: string) {
  let stream = new StringStream(input)
  let day = stream.take(2)
  let month = stream.take(2)
  let year = input.length === 8 ? stream.take(4) : `${CENTURY}${stream.take(2)}`
  let time = input.length === 10 ? `T${stream.take(2)}:${stream.take(2)}` : ''
  if (
    !(input.length === 6 || input.length === 8 || input.length === 10) ||
    !isDigits(input) ||
    time > 'T23:59' ||
    time.slice(4) > '59'
  ) {
    throw new Error(`Expected a date, got ${quote(input)}`)
  }

  try {
    return isoDate(Number(year), Number(month), Number(day)) + time
  } catch (error) {
    throw new Error(`Expected a date, got ${quote(input)}`, { cause: error })
  }
}

// Reads consecutive zones of a fixed length
class StringStream {
  private position = 0
  private input: string

  constructor(input: string) {
    this.input = input
  }

  skip(length: number) {
    this.position += length
    return this
  }

  take(length: number) {
    return this.input.slice(this.position, (this.position += length))
  }

  // Alphanumeric zone, padded with blanks
  text(length: number) {
    return this.take(length).trim()
  }

  // Multiple lines of a fixed length, unused lines are ignored
  lines(count: number, length: number) {
    return Array.from({ length: count }, () => this.text(length))
      .filter((line) => line !== '')
      .join('\n')
  }

  // Numeric zone, optionally with decimals. An unused zone is `0`: it should contain zeros, but blanks
  // are accepted as well.
  //
  // E.g.: `12 pos N (4 + 8)` in the specification is `number(4, 8)`
  number(integers: number, decimals = 0) {
    return parseNumber(this.text(integers + decimals) || '0') / 10 ** decimals
  }

  // Amount with 3 decimals, as a whole number in thousandths
  //
  // E.g.: `15 pos N (12 + 3)` in the specification is `amount(12)`
  amount(integers: number) {
    return this.number(integers + 3)
  }

  // Date zone, optionally with a time. An unused zone is `null`.
  date(length: number) {
    let zone = this.take(length)
    if (zone.trim() === '') return null

    // The time can be unused as well
    if (length === 10 && zone.endsWith('    ')) zone = zone.slice(0, 6)

    // Not trimmed, because `parseDate` relies on the length. E.g.: `01012 ` is not a date in the year 202
    return parseOptionalDate(zone)
  }
}

// The inverse of `parse`. The trailer is always calculated, such that it can't get out of sync with the
// movements.
export function stringify(statements: Omit<Statement, 'trailer'>[]) {
  return statements
    .map((statement, i) => stringifyStatement(statement, i === statements.length - 1))
    .join('')
}

function stringifyStatement(statement: Omit<Statement, 'trailer'>, isLast: boolean) {
  let { header, account, balance, movements, free_communications: freeCommunications } = statement
  let accountZone = writeAccount(account)

  // Records 1, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3 and 8, these are counted in the trailer record
  let records = [
    '1' +
      writeNumber(account.type, 1) +
      writeText(balance.old.sequence_number, 3) +
      accountZone +
      writeSign(balance.old.balance) +
      writeNumber(Math.abs(balance.old.balance), 15) +
      writeDate(balance.old.date, 6) +
      writeText(account.name, 26) +
      writeText(account.description, 35) +
      writeText(balance.old.coda_sequence_number, 3),
    ...movements.flatMap(stringifyMovement),
  ]

  if (balance.new !== null) {
    records.push(
      '8' +
        writeText(balance.new.sequence_number, 3) +
        accountZone +
        writeSign(balance.new.balance) +
        writeNumber(Math.abs(balance.new.balance), 15) +
        writeDate(balance.new.date, 6) +
        ' '.repeat(64) +
        (freeCommunications.length > 0 ? '1' : '0')
    )
  }

  // `parse` only accepts a file without a new balance when it's empty
  if (balance.new === null && freeCommunications.length > 0) {
    throw new Error('Expected a new balance before the free communications')
  }

  checkBalance(statement)
  let { debit, credit } = calculateTotals(movements)

  return [
    '00000' +
      writeDate(header.date, 6) +
      writeText(header.bank_identification_number, 3) +
      writeText(header.application_code, 2) +
      (header.duplicate ? 'D' : ' ') +
      ' '.repeat(7) +
      writeText(header.file_reference, 10) +
      writeText(header.account.name, 26) +
      writeText(header.account.bic, 11) +
      writeText(header.account.identification_number, 11) +
      ' ' +
      writeText(header.external_application_code, 5) +
      writeText(header.transaction_reference, 16) +
      writeText(header.related_reference, 16) +
      ' '.repeat(7) +
      writeNumber(header.version, 1),
    ...records,
    ...freeCommunications.flatMap(({ sequence, detail_sequence, text }, i) => {
      let zones = [text.slice(0, 80)]
      for (let start = 80; start < text.length; start += 80)
        zones.push(text.slice(start, start + 80))
      return zones.map((zone, j) => {
        let isLastRecord = i === freeCommunications.length - 1 && j === zones.length - 1
        return (
          '4 ' +
          writeText(sequence, 4) +
          // After detail 9999, the detail number starts at 0000 again
          writeNumber((Number(detail_sequence) + j) % 10_000, 4) +
          ' '.repeat(22) +
          writeText(zone, 80) +
          ' '.repeat(15) +
          (isLastRecord ? '0' : '1')
        )
      })
    }),
    '9' +
      ' '.repeat(15) +
      writeNumber(records.length, 6) +
      writeNumber(debit, 15) +
      writeNumber(credit, 15) +
      ' '.repeat(75) +
      (isLast ? '2' : '1'),
  ]
    .map((record) => `${record}\n`)
    .join('')
}

function stringifyMovement(movement: Movement): string[] {
  let { transaction_code: code, counterparty, information } = movement
  let id = writeText(movement.sequence, 4) + writeText(movement.detail_sequence, 4)

  let communication = writeText(stringifyCommunication(movement.communication), 53 + 53 + 43)
  let communicationLength = communication.trimEnd().length

  let part2 =
    writeText(movement.customer_reference, 35) +
    writeText(movement.bic, 11) +
    ' '.repeat(3) +
    writeText(movement.r_transaction_type, 1) +
    writeText(movement.r_reason, 4) +
    writeText(movement.category_purpose, 4) +
    writeText(movement.purpose, 4)
  let part3 =
    writeText(counterparty.account.number, 34) +
    writeText(counterparty.account.currency, 3) +
    writeText(counterparty.name, 35)

  let parts = [
    '21' +
      id +
      writeText(movement.reference_number, 21) +
      writeSign(movement.amount) +
      writeNumber(Math.abs(movement.amount), 15) +
      writeDate(movement.value_date, 6) +
      writeTransactionCode(code) +
      (movement.communication.type === 'unstructured' ? '0' : '1') +
      communication.slice(0, 53) +
      writeDate(movement.entry_date, 6) +
      writeText(movement.sequence_number, 3) +
      writeText(movement.globalisation_code, 1),
  ]
  if (communicationLength > 53 || part2.trim() !== '') {
    parts.push('22' + id + communication.slice(53, 106) + part2)
  }
  if (communicationLength > 106 || part3.trim() !== '') {
    parts.push('23' + id + part3 + communication.slice(106))
  }

  return [
    ...linkParts(parts, information.length > 0),
    ...information.flatMap((item, i) => stringifyInformation(item, i < information.length - 1)),
    ...movement.details.flatMap(stringifyMovement),
  ]
}

function stringifyInformation(information: Information, hasNext: boolean) {
  let id = writeText(information.sequence, 4) + writeText(information.detail_sequence, 4)
  let communication = writeText(stringifyCommunication(information.communication), 73 + 105 + 90)
  let communicationLength = communication.trimEnd().length

  let parts = [
    '31' +
      id +
      writeText(information.reference_number, 21) +
      writeTransactionCode(information.transaction_code) +
      (information.communication.type === 'unstructured' ? '0' : '1') +
      communication.slice(0, 73),
  ]
  if (communicationLength > 73) parts.push('32' + id + communication.slice(73, 178))
  if (communicationLength > 178) parts.push('33' + id + communication.slice(178))

  return linkParts(parts, hasNext)
}

// Completes the parts of a movement or information record with:
//
// - Next code: whether another part of the same record is following
// - Link code: whether an information record is following, only set on the last part
function linkParts(parts: string[], hasInformation: boolean) {
  return parts.map((part, i) => {
    let isLast = i === parts.length - 1
    return part.padEnd(125) + (isLast ? '0 ' : '1 ') + (isLast && hasInformation ? '1' : '0')
  })
}

function stringifyCommunication(communication: Communication): string {
  if (communication.type === 'unstructured') return communication.value
  if (communication.type === 'unknown') return communication.code + communication.value

  let code = writeNumber(communication.code, 3)
  switch (communication.code) {
    case 1: {
      return (
        code +
        writeText(communication.name, 70) +
        writeText(communication.address, 35) +
        writeText(communication.locality, 35) +
        writeText(communication.identification_code, 35)
      )
    }

    case 2:
    case 4:
    case 5: {
      // `parse` reads 4 lines, so a 5th would be lost
      let lines = communication.value.split('\n')
      if (lines.length > 4) throw new Error(`Expected at most 4 lines, got ${lines.length}`)
      return code + lines.map((line) => writeText(line, 35)).join('')
    }

    case 6: {
      return (
        code +
        writeText(communication.description, 30) +
        writeText(communication.currency, 3) +
        writeNumber(Math.abs(communication.amount), 15) +
        writeSign(communication.amount) +
        writeNumber(communication.category, 3)
      )
    }

    case 7: {
      return (
        code +
        writeNumber(communication.number, 7) +
        writeNumber(communication.denomination, 6) +
        writeNumber(communication.total, 15)
      )
    }

    case 8:
    case 9: {
      return (
        code + writeText(communication.name, 70) + writeText(communication.identification_code, 35)
      )
    }

    case 10: {
      return (
        code +
        writeText(communication.order_number, 13) +
        writeText(communication.bank_reference_number, 15) +
        writeText(communication.customer_reference_number, 13) +
        writeText(communication.securities_code_type, 2) +
        writeText(communication.securities_code_value, 15) +
        writeText(communication.method, 1) +
        writeNumber(communication.number, 8, 4) +
        writeText(communication.currency, 3) +
        writeNumber(communication.number_per_transaction_unit, 4) +
        writeText(communication.quotation_currency, 3) +
        writeNumber(communication.stock_exchange_rate, 8, 4) +
        writeNumber(communication.exchange_rate, 4, 8) +
        writeText(communication.name, 40) +
        writeText(communication.bordereau_number, 13) +
        writeText(communication.coupon_number, 8) +
        writeText(communication.coupon_payment_date, 8) +
        writeText(communication.country_stock_exchange_market, 30) +
        writeDate(communication.purchase_sale_date, 8) +
        writeText(communication.nature, 24) +
        writeNumber(communication.nominal_value, 15)
      )
    }

    case 11: {
      return (
        code +
        writeText(communication.order_number, 13) +
        writeText(communication.bank_reference_number, 15) +
        writeText(communication.customer_reference_number, 13) +
        writeText(communication.securities_code_type, 2) +
        writeText(communication.securities_code_value, 15) +
        writeNumber(communication.number, 8, 4) +
        writeText(communication.name, 40) +
        writeText(communication.currency, 3) +
        writeNumber(communication.coupon_amount, 8, 6) +
        writeNumber(communication.amount_type, 1) +
        writeNumber(communication.foreign_tax_rate, 15) +
        writeText(communication.nature, 24) +
        writeText(communication.coupon_number, 6) +
        writeDate(communication.date, 6) +
        writeNumber(communication.exchange_rate, 4, 8) +
        writeText(communication.currency_payment, 3) +
        writeNumber(communication.nominal_value, 15)
      )
    }

    case 100: {
      return code + writeText(communication.value, 25)
    }

    case 101:
    case 102:
    case 103: {
      return code + writeText(communication.value, 12)
    }

    case 105: {
      return (
        code +
        writeNumber(communication.gross_amount_currency_account, 15) +
        writeNumber(communication.gross_amount_original_currency, 15) +
        writeNumber(communication.rate, 4, 8) +
        writeText(communication.currency, 3) +
        writeText(communication.structured_format_communication, 12) +
        writeText(communication.country_code_principal, 2) +
        writeNumber(communication.equivalent_eur, 15)
      )
    }

    case 106: {
      return (
        code +
        writeNumber(communication.equivalent_currency_account, 15) +
        writeNumber(communication.amount, 15) +
        writeNumber(communication.percent, 4, 8) +
        (communication.minimum ? '1' : '2') +
        writeNumber(communication.equivalent_eur, 15)
      )
    }

    case 108: {
      return (
        code +
        writeNumber(communication.equivalent_currency_account, 15) +
        writeNumber(communication.interest_rates_calculation_basis, 15) +
        writeNumber(communication.interest, 4, 8) +
        writeDate(communication.period.from, 6) +
        writeDate(communication.period.to, 6)
      )
    }

    case 111: {
      return (
        code +
        writeNumber(communication.card_scheme, 1) +
        writeText(communication.pos_number, 6) +
        writeText(communication.period_number, 3) +
        writeText(communication.first_transaction.sequence_number, 6) +
        writeDate(communication.first_transaction.date, 6) +
        writeText(communication.last_transaction.sequence_number, 6) +
        writeDate(communication.last_transaction.date, 6) +
        writeNumber(communication.transaction_type, 1) +
        writeText(communication.identification_terminal.name, 16) +
        writeText(communication.identification_terminal.locality, 10)
      )
    }

    case 113: {
      return (
        code +
        writeText(communication.masked_pan, 16) +
        writeNumber(communication.card_scheme, 1) +
        writeNumber(communication.terminal_number, 6) +
        writeNumber(communication.sequence_number, 6) +
        writeDate(communication.date, 10) +
        writeNumber(communication.transaction_type, 1) +
        writeText(communication.identification_terminal.name, 16) +
        writeText(communication.identification_terminal.city, 10) +
        writeNumber(communication.original_amount, 15) +
        writeNumber(communication.rate, 4, 8) +
        writeText(communication.currency, 3) +
        writeNumber(communication.volume, 3, 2) +
        writeNumber(communication.product_code, 2) +
        writeNumber(communication.unit_price, 5)
      )
    }

    case 114: {
      return (
        code +
        writeNumber(communication.card_scheme, 1) +
        writeText(communication.pos_number, 6) +
        writeNumber(communication.period_number, 3) +
        writeNumber(communication.sequence_number, 6) +
        writeDate(communication.date, 10) +
        writeNumber(communication.transaction_type, 1) +
        writeText(communication.identification_terminal.name, 16) +
        writeText(communication.identification_terminal.city, 10) +
        writeText(communication.reference, 16)
      )
    }

    case 115: {
      return (
        code +
        writeText(communication.masked_pan, 16) +
        writeNumber(communication.card_scheme, 1) +
        writeNumber(communication.terminal_number, 6) +
        writeNumber(communication.sequence_number, 6) +
        writeDate(communication.payment_day, 10) +
        writeDate(communication.validation_date, 6) +
        writeNumber(communication.sequence_number_validation, 6) +
        writeNumber(communication.original_amount_customer, 15) +
        writeText(communication.conformity_code, 1) +
        writeText(communication.identification_terminal.name, 16) +
        writeText(communication.identification_terminal.locality, 10) +
        writeText(communication.message, 12)
      )
    }

    case 121: {
      return (
        code +
        writeNumber(communication.amount, 15) +
        writeDate(communication.maturity_date, 6) +
        writeDate(communication.conventional_maturity_date, 6) +
        writeDate(communication.issue_date, 6) +
        writeText(communication.company_number, 11) +
        writeText(communication.currency, 3) +
        ' '.repeat(3) +
        writeText(communication.number, 13) +
        writeNumber(communication.exchange_rate, 4, 8)
      )
    }

    case 122: {
      return (
        code +
        writeNumber(communication.number_of_days, 4) +
        writeNumber(communication.interest_rate, 4, 8) +
        writeNumber(communication.basic_amount, 15) +
        (communication.minimum_rate ? '1' : '2') +
        writeText(communication.number, 13) +
        writeDate(communication.maturity_date, 6)
      )
    }

    case 123: {
      return (
        code +
        writeDate(communication.starting_date, 6) +
        writeDate(communication.maturity_date, 6) +
        writeNumber(communication.basic_amount, 15) +
        writeNumber(communication.percentage, 4, 8) +
        writeNumber(communication.term_in_days, 4) +
        (communication.minimum_rate ? '1' : '2') +
        writeText(communication.guarantee_number, 13)
      )
    }

    case 124: {
      return (
        code +
        writeText(communication.masked_pan, 20) +
        writeNumber(communication.issuing_institution, 1) +
        writeText(communication.invoice_number, 12) +
        writeText(communication.identification_number, 15) +
        writeDate(communication.date, 6)
      )
    }

    case 125: {
      return (
        code +
        writeText(communication.account_number, 12) +
        writeText(communication.extension_zone_account_number, 15) +
        writeNumber(communication.old_balance, 15) +
        writeNumber(communication.new_balance, 15) +
        writeNumber(communication.amount, 15) +
        writeText(communication.currency, 3) +
        writeDate(communication.start_date, 6) +
        writeDate(communication.end_date, 6) +
        writeNumber(communication.nominal_interest_rate, 4, 8) +
        writeText(communication.reference, 13)
      )
    }

    case 126: {
      return (
        code +
        writeText(communication.deposit_number, 15) +
        writeNumber(communication.deposit_amount, 15) +
        writeNumber(communication.equivalent_currency_account, 15) +
        writeDate(communication.start_date, 6) +
        writeDate(communication.end_date, 6) +
        writeNumber(communication.interest_rate, 4, 8) +
        writeNumber(communication.amount_of_interest, 15) +
        writeText(communication.currency, 3) +
        writeNumber(communication.rate, 4, 8)
      )
    }

    case 127: {
      return (
        code +
        writeDate(communication.settlement_date, 6) +
        writeNumber(communication.type_direct_debit, 1) +
        writeNumber(communication.direct_debit_scheme, 1) +
        writeNumber(communication.paid_or_reason_for_refused_payment, 1) +
        writeText(communication.creditor_identification_code, 35) +
        writeText(communication.mandate_reference, 35) +
        writeText(communication.communication, 62) +
        writeNumber(communication.type_of_r_transaction, 1) +
        writeText(communication.reason, 4)
      )
    }

    default: {
      communication satisfies never
      throw new Error(`Unknown communication: ${JSON.stringify(communication)}`)
    }
  }
}

function writeAccount(account: Statement['account']) {
  switch (account.type) {
    case 0:
      return (
        writeText(account.number, 12) +
        ' ' +
        writeText(account.currency, 3) +
        writeText(account.qualification_code, 1) +
        writeText(account.country, 2) +
        ' '.repeat(3) +
        writeText(account.extension_zone, 15)
      )

    case 2:
      return (
        writeText(account.number, 31) +
        writeText(account.extension_zone, 3) +
        writeText(account.currency, 3)
      )

    case 1:
    case 3:
      return writeText(account.number, 34) + writeText(account.currency, 3)

    default: {
      account satisfies never
      throw new Error(`Unknown account structure: ${JSON.stringify(account)}`)
    }
  }
}

function writeTransactionCode(code: Movement['transaction_code']) {
  return (
    writeText(code.type, 1) +
    writeText(code.family, 2) +
    writeText(code.transaction, 2) +
    writeText(code.category, 3)
  )
}

// Every zone has a fixed length. A value that doesn't fit would move or cut off all other zones in the
// record, therefore the functions below throw instead.

function writeText(value: string, length: number) {
  if (value.length > length) {
    throw new Error(`Expected at most ${length} characters, got ${value.length}: ${quote(value)}`)
  }
  if (value.includes('\r') || value.includes('\n')) {
    throw new Error(`Expected a single line, got: ${quote(value)}`)
  }
  return value.padEnd(length)
}

function writeNumber(value: number, integers: number, decimals = 0) {
  let length = integers + decimals

  // Without decimals the value must already be a whole number, e.g. an amount of `9.68` instead of
  // `9680` is a mistake.
  let digits = decimals === 0 ? value : Math.round(value * 10 ** decimals)
  if (!Number.isInteger(digits) || digits < 0 || digits >= 10 ** length) {
    throw new Error(
      `Expected a positive ${decimals === 0 ? 'whole ' : ''}number with at most ${integers} digits, got: ${value}`
    )
  }
  return `${digits}`.padStart(length, '0')
}

function writeSign(amount: number) {
  return amount < 0 ? '1' : '0'
}

// The inverse of `parseDate`
function writeDate(date: string | null, length: 6 | 8 | 10) {
  if (date === null) return '0'.repeat(length)

  // A date without a time is allowed when the length is 10, the time is blank in that case
  let [calendarDate, time = ''] = date.split('T')
  let [year = '', month, day] = calendarDate.split('-')
  let [hour = '', minute = ''] = time.split(':')
  let zone = `${day}${month}${length === 8 ? year : year.slice(-2)}${hour}${minute}`
  if (zone.length > length || parseDate(zone) !== date) {
    throw new Error(`Expected a date, got ${quote(date)}`)
  }
  return zone.padEnd(length)
}

const BYTE_ORDER_MARK = 0xfeff
const TAB = 0x09
const CARRIAGE_RETURN = 0x0d
const SPACE = 0x20
const ZERO = 0x30
const NINE = 0x39
const UPPER_A = 0x41
const UPPER_Z = 0x5a

function isDigits(input: string) {
  if (input === '') return false
  for (let i = 0; i < input.length; i++) {
    let char = input.charCodeAt(i)
    if (char < ZERO || char > NINE) return false
  }
  return true
}

// Also true for an empty input, e.g. `isRepeated('000000', ZERO)`
function isRepeated(input: string, char: number) {
  for (let i = 0; i < input.length; i++) {
    if (input.charCodeAt(i) !== char) return false
  }
  return true
}

// ISO 4217 currency code, e.g. `EUR`
function isCurrency(input: string) {
  if (input.length !== 3) return false
  for (let i = 0; i < input.length; i++) {
    let char = input.charCodeAt(i)
    if (char < UPPER_A || char > UPPER_Z) return false
  }
  return true
}

// The same characters as `trim` removes. Almost every character in a file is ASCII, so only the
// others are compared with `trim`, which knows every Unicode space.
function isWhitespace(input: string, i: number) {
  let char = input.charCodeAt(i)
  if (char < 0x80) return char === SPACE || (char >= TAB && char <= CARRIAGE_RETURN)
  return input[i].trim() === ''
}

function hasWhitespace(input: string) {
  for (let i = 0; i < input.length; i++) {
    if (isWhitespace(input, i)) return true
  }
  return false
}

// Text zones are padded with blanks, and text that continues in the next record or zone leaves a
// gap. E.g.: `'GROTE MARKT       1'` is `'GROTE MARKT 1'`
function collapseWhitespace(input: string) {
  let result = ''
  let start = 0
  for (let i = 0; i < input.length - 1; i++) {
    if (!isWhitespace(input, i) || !isWhitespace(input, i + 1)) continue

    let end = i + 2
    while (end < input.length && isWhitespace(input, end)) end++
    result += input.slice(start, i) + ' '
    start = end
    i = end - 1
  }
  return start === 0 ? input : result + input.slice(start)
}

// The specification has no century for two-digit years. The clock can't decide it either, or the
// same file would read differently in another century. MT940 reads them as 20YY as well.
const CENTURY = 20

const UNKNOWN = '<Unknown>'

const RECORD_ORDER: Record<string, number> = { 0: 0, 1: 1, 2: 2, 3: 2, 8: 3, 4: 4, 9: 5 }

const FAMILIES: Record<string, string> = {
  '01': 'Domestic or local SEPA credit transfers',
  '41': 'International credit transfers - non-SEPA credit transfers',
  '02': 'Instant SEPA credit transfer',
  '03': 'Cheques',
  '43': 'Foreign cheques',
  '04': 'Cards',
  '05': 'Direct debit',
  '07': 'Domestic commercial paper',
  '47': 'Foreign commercial paper',
  '09': 'Counter transactions',
  '11': 'Securities',
  '13': 'Credit',
  '30': 'Various transactions',
  '35': 'Closing (periodical settlements for interest, costs, ...)',
  '80': 'Separately charged costs and provisions',
}

const TRANSACTIONS: Record<string, Record<string, string>> = {
  // Domestic or local SEPA credit transfers
  '01': {
    // Debit transactions
    '01': 'Individual transfer order',
    '02': 'Individual transfer order initiated by the bank',
    '03': 'Standing order',
    '05': 'Payment of wages, etc.',
    '07': 'Collective transfer',
    '13': 'Transfer from your account',
    '17': 'Financial centralisation',
    '37': 'Costs',
    '39': 'Your issue circular cheque',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Transfer in your favour',
    '51': 'Transfer in your favour – initiated by the bank',
    '52': 'Payment in your favour',
    '54': 'Unexecutable transfer order',
    '60': 'Non-presented circular cheque',
    '62': 'Unpaid postal order',
    '64': 'Transfer to your account',
    '66': 'Financial centralization',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Instant SEPA credit transfer
  '02': {
    // Debit transactions
    '01': 'Individual transfer order',
    '02': 'Individual transfer order initiated by the bank',
    '03': 'Standing order',
    '05': 'Payment of wages, etc.',
    '07': 'Collective transfer',
    '13': 'Transfer from your account',
    '17': 'Financial centralisation',
    '37': 'Costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Transfer in your favour',
    '51': 'Transfer in your favour – initiated by the bank',
    '52': 'Payment in your favour',
    '54': 'Unexecutable transfer order',
    '64': 'Transfer to your account',
    '66': 'Financial centralization',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Cheques
  '03': {
    // Debit transactions
    '01': 'Payment of your cheque',
    '05': 'Payment of voucher',
    '09': 'Unpaid voucher',
    '11': 'Department store cheque',
    '15': 'Your purchase bank cheque',
    '17': 'Your certified cheque',
    '37': 'Cheque-related costs',
    '38': 'Provisionally unpaid',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '52': 'First credit of cheques, vouchers, luncheon vouchers, postal orders, credit under usual reserve',
    '58': 'Remittance of cheques, vouchers, etc. credit after collection',
    '60': 'Reversal of voucher',
    '62': 'Reversal of cheque',
    '63': 'Second credit of unpaid cheque',
    '66': 'Remittance of cheque by your branch - credit under usual reserve',
    '87': 'Reimbursement of cheque-related costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Cards
  '04': {
    // Debit transactions
    '01': 'Loading a GSM card',
    '02': 'Payment by means of a payment card within the Eurozone',
    '03': 'Settlement credit cards',
    '04': 'Cash withdrawal from an ATM',
    '05': 'Loading Proton',
    '06': 'Payment with tank card',
    '07': 'Payment by GSM',
    '08': 'Payment by means of a payment card outside the Eurozone',
    '09': 'Upload of prepaid card',
    '10': 'Correction for prepaid card',
    '37': 'Costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Credit after a payment at a terminal',
    '51': 'Unloading Proton',
    '52': 'Loading GSM cards',
    '53': 'Cash deposit at an ATM',
    '54': 'Download of prepaid card',
    '55': 'Income from payments by GSM',
    '56': 'Correction for prepaid card',
    '68': 'Credit after Proton payments',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Direct debit
  '05': {
    // Debit transactions
    '01': 'Payment',
    '03': 'Unpaid debt',
    '05': 'Reimbursement',
    '37': 'Costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Credit after collection',
    '52': 'Credit under usual reserve',
    '54': 'Reimbursement',
    '56': 'Unexecutable reimbursement',
    '58': 'Reversal',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Domestic commercial paper
  '07': {
    // Debit transactions
    '01': 'Payment commercial paper',
    '05': 'Commercial paper claimed back',
    '06': 'Extension of maturity date',
    '07': 'Unpaid commercial paper',
    '08': 'Payment in advance',
    '09': "Agio on supplier's bill",
    '37': 'Costs related to commercial paper',
    '39': 'Return of an irregular bill of exchange',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Remittance of commercial paper - credit after collection',
    '52': 'Remittance of commercial paper - credit under usual reserve',
    '54': 'Remittance of commercial paper - for discount',
    '56': "Remittance of supplier's bill with guarantee",
    '58': "Remittance of supplier's bill without guarantee",
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Counter transactions
  '09': {
    // Debit transactions
    '01': 'Cash withdrawal',
    '05': 'Purchase of foreign bank notes',
    '07': 'Purchase of gold/pieces',
    '09': 'Purchase of petrol coupons',
    '13': 'Cash withdrawal by your branch or agents',
    '17': 'Purchase of fiscal stamps',
    '19': 'Difference in payment',
    '25': "Purchase of traveller's cheque",
    '37': 'Costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Cash payment',
    '52': 'Payment night safe',
    '58': 'Payment by your branch/agents',
    '60': 'Sale of foreign bank notes',
    '62': 'Sale of gold/pieces under usual reserve',
    '68': 'Difference in payment',
    '70': "Sale of traveller's cheque",
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Securities
  '11': {
    // Debit transactions
    '01': 'Purchase of securities',
    '02': 'Tenders',
    '03': 'Subscription to securities',
    '04': 'Issues',
    '05': 'Partial payment subscription',
    '06': 'Share option plan – exercising an option',
    '09': 'Settlement of securities',
    '11': 'Payable coupons/repayable securities',
    '13': 'Your repurchase of issue',
    '15': 'Interim interest on subscription',
    '17': 'Management fee',
    '19': 'Regularisation costs',
    '37': 'Costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Sale of securities',
    '51': 'Tender',
    '52': 'Payment of coupons from a deposit or settlement of coupons delivered over the counter - credit under usual reserve',
    '58': 'Repayable securities from a deposit or delivered at the counter - credit under usual reserve',
    '62': 'Interim interest on subscription',
    '64': 'Your issue',
    '66': 'Retrocession of issue commission',
    '68': 'Compensation for missing coupon',
    '70': 'Settlement of securities',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Credits
  '13': {
    // Debit transactions
    '01': 'Short-term loan',
    '02': 'Long-term loan',
    '05': 'Settlement of fixed advance',
    '07': 'Your repayment instalment',
    '11': 'Your repayment mortgage loan',
    '13': 'Settlement of bank acceptances',
    '15': 'Your repayment hire-purchase and similar claims',
    '19': 'Documentary import credits',
    '21': 'Other credit applications',
    '37': 'Credit-related costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions

    '50': 'Settlement of instalment credit',
    '54': 'Fixed advance – capital and interest',
    '55': 'Fixed advance – interest only',
    '56': 'Subsidy',
    '60': 'Settlement of mortgage loan',
    '62': 'Term loan',
    '68': 'Documentary export credits',
    '70': 'Settlement of discount bank acceptance',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Miscellaneous transactions
  '30': {
    // Debit transactions
    '01': 'Spot purchase of foreign exchange',
    '03': 'Forward purchase of foreign exchange',
    '05': 'Capital and/or interest term investment',
    '33': 'Value (date) correction',
    '37': 'Costs',
    '39': 'Undefined transaction',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Spot sale of foreign exchange',
    '52': 'Forward sale of foreign exchange',
    '54': 'Capital and/or interest term investment',
    '55': 'Interest term investment',
    '83': 'Value (date) correction',
    '87': 'Reimbursement of costs',
    '89': 'Undefined transaction',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Closing (e.g.: periodical settlements for interest, costs, ...)
  '35': {
    // Debit transactions
    '01': 'Closing',
    '37': 'Costs',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Closing',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Foreign/non-SEPA credit transfers
  '41': {
    // Debit transactions
    '01': 'Transfer',
    '03': 'Standing order',
    '05': 'Collective payments of wages',
    '07': 'Collective transfers',
    '13': 'Transfer from your account',
    '17': 'Financial centralisation (debit)',
    '37': 'Costs relating to outgoing foreign transfers and non-SEPA transfers',
    '38': 'Costs relating to incoming foreign and non-SEPA transfers',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Transfer',
    '64': 'Transfer to your account',
    '66': 'Financial centralisation (credit)',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Foreign cheques
  '43': {
    // Debit transactions
    '01': 'Payment of a foreign cheque',
    '07': 'Unpaid foreign cheque',
    '15': 'Purchase of an international bank cheque',
    '37': 'Costs relating to payment of foreign cheques',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '52': 'Remittance of foreign cheque credit under usual reserve',
    '58': 'Remittance of foreign cheque credit after collection',
    '62': 'Reversal of cheques',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Foreign commercial paper
  '47': {
    // Debit transactions
    '01': 'Payment of foreign bill',
    '05': 'Bill claimed back',
    '06': 'Extension',
    '07': 'Unpaid foreign bill',
    '11': 'Payment documents abroad',
    '13': "Discount foreign supplier's bills",
    '14': 'Warrant fallen due',
    '37': 'Costs relating to the payment of a foreign bill',
    // 40 to 48: Codes proper to each bank
    '49': 'Cancellation or correction',

    // Credit transactions
    '50': 'Remittance of foreign bill credit after collection',
    '52': 'Remittance of foreign bill credit under usual reserve',
    '54': 'Discount abroad',
    '56': "Remittance of guaranteed foreign supplier's bill",
    '58': "Remittance of foreign supplier's bill without guarantee",
    '60': 'Remittance of documents abroad - credit under usual reserve',
    '62': 'Remittance of documents abroad - credit after collection',
    '64': 'Warrant',
    '87': 'Reimbursement of costs',
    // 90 to 98: Codes proper to each bank
    '99': 'Cancellation or correction',
  },

  // Fees and commissions charged separately
  '80': {
    // Debit transactions
    '02': 'Costs relating to electronic output',
    '04': 'Costs for holding a documentary cash credit',
    '06': 'Damage relating to bills and cheques',
    '07': 'Insurance costs',
    '08': 'Registering compensation for savings accounts',
    '09': 'Postage',
    '10': 'Purchase of Smartcard',
    '11': 'Costs for the safe custody of correspondence',
    '12': 'Costs for opening a bank guarantee',
    '13': 'Renting of safes',
    '14': 'Handling costs instalment credit',
    '15': 'Night safe',
    '16': 'Bank confirmation to revisor or accountant',
    '17': 'Charge for safe custody',
    '18': 'Trade information',
    '19': 'Special charge for safe custody',
    '20': 'Drawing up a certificate',
    '21': 'Pay-packet charges',
    '22': 'Management/custody',
    '23': 'Research costs',
    '24': 'Participation in and management of interest refund system',
    '25': 'Renting of direct debit box',
    '26': 'Travel insurance premium',
    '27': 'Subscription fee',
    '29': 'Information charges',
    '31': 'Writ service fee',
    '33': 'Miscellaneous fees and commissions',
    '35': 'Costs',
    '37': 'Access right to database',
    '39': 'Surety fee',
    '41': 'Research costs',
    '43': 'Printing of forms',
    '45': 'Documentary credit charges',
    '47': 'Charging fees for transactions',
    '49': 'Cancellation or correction',

    // Credit transactions
    '99': 'Cancellation or correction',
  },
}

const CATEGORIES: Record<string, string> = {
  '000': 'Net amount',
  '001': 'Interest received',
  '002': 'Interest paid',
  '003': 'Credit commission',
  '004': 'Postage',
  '005': 'Renting of letterbox',
  '006': 'Various fees/commissions',
  '007': 'Access right to database',
  '008': 'Information charges',
  '009': 'Travelling expenses',
  '010': 'Writ service fee',
  '011': 'VAT',
  '012': 'Exchange commission',
  '013': 'Payment commission',
  '014': 'Collection commission',
  '015': 'Correspondent charges',
  '016': 'Negative interest',
  '017': 'Research costs',
  '018': 'Tental guarantee charges',
  '019': 'Tax on physical delivery',
  '020': 'Costs of physical delivery',
  '021': 'Costs for drawing up a bank cheque',
  '022': 'Priority costs',
  '023': 'Exercising fee',
  '024': 'Growth premium',
  '025': 'Individual entry for exchange charges',
  '026': 'Handling commission',
  '027': 'Charges for unpaid bills',
  '028': 'Fidelity premium',
  '029': 'Protest charges',
  '030': 'Account insurance',
  '031': 'Charges foreign cheque',
  '032': 'Drawing up a circular cheque',
  '033': 'Charges for a foreign bill',
  '034': 'Reinvestment fee',
  '035': 'Charges foreign documentary bill',
  '036': 'Costs relating to a refused cheque',
  '037': 'Commission for handling charges',
  '039': 'Telecommunications',
  '041': 'Credit card costs',
  '042': 'Payment card costs',
  '043': 'Insurance costs',
  '045': 'Handling costs',
  '047': 'Charges extension bill',
  '049': 'Fiscal stamps/stamp duty',
  '050': 'Capital term investment',
  '051': 'Withholding tax',
  '052': '',
  '053': 'Printing of forms',
  '055': 'Repayment loan or credit capital',
  '057': 'Interest subsidy',
  '058': 'Capital premium',
  '059': 'Default interest',
  '061': 'Charging fees for transactions',
  '063': 'Rounding differences',
  '065': 'Interest payment advice',
  '066': 'Fixed loan advance – reimbursement',
  '067': 'Fixed loan advance - extension',
  '068': 'Countervalue of an entry',
  '069': 'Forward arbitrage contracts: sum to be supplied by customer',
  '070': 'Forward arbitrage contracts: sum to be supplied by bank',
  '071': 'Fixed loan advance - availability',
  '072': 'Countervalue of commission to third party',
  '073': 'Costs of ATM abroad',
  '074': 'Mailing costs',
  '100': 'Gross amount',
  '200': 'Overall documentary credit charges',
  '201': 'Advice notice commission',
  '202': ['Advising commission', 'Additional advising commission'].join('\n'),
  '203': [
    'Confirmation fee',
    'Additional confirmation fee',
    'Commitment fee',
    'Flat fee',
    'Confirmation reservation commission',
    'Additional reservation commission',
  ].join('\n'),
  '204': 'Amendment fee',
  '205': [
    'Documentary payment commission',
    'Document commission',
    'Drawdown fee',
    'Negotiation fee',
  ].join('\n'),
  '206': 'Surety fee/payment under reserve',
  '207': 'Non-conformity fee',
  '208': 'Commitment fee deferred payment',
  '209': 'Transfer commission',
  '210': 'Commitment fee',
  '211': ['Credit arrangement fee', 'Additional credit arrangement fee'].join('\n'),
  '212': 'Warehousing fee',
  '213': 'Financing fee',
  '214': 'Issue commission (delivery order)',
  '400': 'Acceptance fee',
  '401': 'Visa charges',
  '402': 'Certification costs',
  '403': 'Minimum discount rate',
  '404': 'Discount commission',
  '405': 'Bill guarantee commission',
  '406': 'Collection charges',
  '407': 'Costs Article 45',
  '408': 'Cover commission',
  '409': 'Safe deposit charges',
  '410': 'Reclamation charges',
  '411': 'Fixed collection charge',
  '412': 'Advice of expiry charges',
  '413': 'Acceptance charges',
  '414': 'Regularisation charges',
  '415': 'Surety fee',
  '416': 'Charges for the deposit of security',
  '418': 'Endorsement commission',
  '419': 'Bank service fee',
  '420': 'Retention charges',
  '425': "Foreign broker's commission",
  '426': "Belgian broker's commission",
  '427': 'Belgian Stock Exchange tax',
  '428': 'Interest accrued',
  '429': 'Foreign Stock Exchange tax',
  '430': 'Recovery of foreign tax',
  '431': 'Delivery of a copy',
  '435': 'Tax on physical securities',
  '436': 'Supplementary tax',
  '437': 'Speculation tax',
  '438': 'Securities account tax',

  // Categories 700 to 999 proper to each bank
}

const SECURITIES_CODE_TYPES: Record<string, string> = {
  '01': 'SVM',
  '02': 'ISIN (ISO)',
  '04': 'Telekurs (Switz.)',
  '05': 'Cedol (London)',
  '06': 'Cedel (Luxemburg)',
  '07': 'Euroclear',
  '08': 'Wertpapier (Germany)',
  '09': 'EOE (European Options Exchange)',
  '99': 'Internal code',
}

const CARD_SCHEMES: Record<string, string> = {
  1: 'Bancontact/Mister Cash',
  2: 'Maestro',
  3: 'Private',
  4: 'Debit Mastercard',
  5: 'TINA',
  6: 'Visa debit',
  9: 'Other',
}

const POS_GLOBALISATION_TRANSACTION_TYPES: Record<string, string> = {
  0: 'Cumulative',
  1: 'Withdrawal',
  2: 'Cumulative on network',
  5: 'POS others',
  7: 'Distribution sector',
  8: 'Teledata',
  9: 'Fuel',
}

const ATM_POS_DEBIT_TRANSACTION_TYPES: Record<string, string> = {
  1: 'Withdrawal',
  2: 'Proton loading',
  3: 'Reimbursement Proton balance',
  4: 'Reversal of purchases',
  5: 'POS others',
  7: 'Distribution sector',
  8: 'Teledata',
  9: 'Fuel',
}

const PRODUCT_CODES: Record<string, string> = {
  1: 'Premium with lead substitute',
  2: 'Europremium',
  3: 'Diesel',
  4: 'LPG',
  6: 'Premium plus 98 oct',
  7: 'Regular unleaded',
  8: 'Domestic fuel oil',
  9: 'Lubricants',
  10: 'Petrol',
  11: 'Premium 99+',
  12: 'Avgas',
  16: 'Other types',
}

const POS_CREDIT_TRANSACTION_TYPES: Record<string, string> = {
  1: 'Withdrawal',
  5: 'POS others',
  7: 'Distribution sector',
  8: 'Teledata',
  9: 'Fuel',
}

const ISSUING_INSTITUTIONS: Record<string, string> = {
  1: 'Mastercard',
  2: 'Visa',
  3: 'American Express',
  4: 'Diners Club',
  9: 'Other',
}

const DIRECT_DEBIT_TYPES: Record<string, string> = {
  0: 'Unspecified',
  1: 'Recurrent',
  2: 'One-off',
  3: '1st (Recurrent)',
  4: 'Last (Recurrent)',
}

const DIRECT_DEBIT_SCHEMES: Record<string, string> = {
  0: 'Unspecified',
  1: 'SEPA core',
  2: 'SEPA B2B',
}

const DIRECT_DEBIT_PAYMENT_REASONS: Record<string, string> = {
  0: 'Paid',
  1: 'Technical problem',
  2: 'Reason not specified',
  3: 'Debtor disagrees',
  4: "Debtor's account problem",
}

const R_TRANSACTION_TYPES: Record<string, string> = {
  0: 'Paid',
  1: 'Reject',
  2: 'Return',
  3: 'Refund',
  4: 'Reversal',
  5: 'Cancellation',
}

const COUPON_TYPES: Record<string, string> = {
  '1': 'dividend',
  '2': 'interest',
}
