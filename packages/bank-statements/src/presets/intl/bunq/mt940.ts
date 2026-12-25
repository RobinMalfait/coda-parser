import {
  isValidIban,
  normalizeIban,
  parseDecimalAmount,
  quote,
  type Account,
} from '@robinmalfait/bank-statement-core'
import { parse as parseMT940, toStatements as toMT940Statements } from '@robinmalfait/mt940-parser'
import {
  consistsOf,
  isAlphanumeric,
  isCurrency,
  splitDecimal,
  update,
  onlyStatements,
} from '../../read.ts'

export const bank = { name: 'bunq', bic: ['BUNQNL2A'] }

// bunq's export differs from the specification in two ways that the MT940 parser rejects:
//
// - It starts with 3 lines with the sender, the message type and the receiver:
//
//   BUNQNL2A
//   940
//   BUNQNL2A
//
// - It writes the statement number in field 28, which is the field of an MT 941, instead of 28C. Its
//   format 5n[/2n] fits in the 5n[/5n] of field 28C.
//
// Both are replaced line by line, so errors still point to the right line.
export function parse(contents: string) {
  // Tools that save the file as UTF-8 can put a byte order mark in front of it
  let lines = (contents.charCodeAt(0) === BYTE_ORDER_MARK ? contents.slice(1) : contents).split(
    '\n'
  )
  for (let [i, line] of lines.entries()) {
    if (
      line.trimEnd() === 'BUNQNL2A' &&
      lines[i + 1]?.trimEnd() === '940' &&
      lines[i + 2]?.trimEnd() === 'BUNQNL2A'
    ) {
      lines[i] = lines[i + 1] = lines[i + 2] = ''
    } else if (line.startsWith(':28:')) {
      lines[i] = `:28C:${line.slice(4)}`
    }
  }

  // The statements are new objects that `parseMT940` just created, so they can be updated in place
  return onlyStatements(parseMT940(lines.join('\n'))).map((statement, i) => {
    let where = `statement ${i + 1}`

    // The IBAN, followed by a space and the currency, e.g. `NL86BUNQ2000000001 EUR`
    let { identification } = statement.account
    let space = identification.indexOf(' ')
    let number = identification.slice(0, space)
    let currency = identification.slice(space + 1)
    if (space === -1 || !isValidIban(number) || !isCurrency(currency)) {
      throw new Error(`Expected an IBAN and a currency, got ${quote(identification)} in ${where}`)
    }

    return update(statement, {
      account: update(statement.account, { number, currency }),
      transactions: statement.transactions.map((transaction, j) =>
        update(
          transaction,
          parseInformation(transaction.information, `transaction ${j + 1} of ${where}`)
        )
      ),
    })
  })
}

// Fills in what bunq writes in `:86:`: the counterparty, the remittance information and the original
// amount of a payment in another currency
export function toStatements(statements: ReturnType<typeof parse>) {
  // The statements are new objects that `toMT940Statements` just created, so they can be updated in
  // place
  return toMT940Statements(statements).map((statement) => {
    let { number, currency } = statement.source.account
    statement.account = { number, iban: number, bic: bank.bic[0], currency }

    for (let transaction of statement.transactions) {
      let { counterparty, remittance_information, instructed_amount } = transaction.source
      transaction.counterparty.name = counterparty.name
      transaction.counterparty.account =
        counterparty.account === null ? null : toAccount(counterparty.account)
      transaction.communication =
        remittance_information === null
          ? null
          : { type: 'unstructured', value: remittance_information }
      // bunq writes the original amount without a sign, the shared one has the sign of the
      // transaction
      transaction.instructed_amount =
        instructed_amount === null || instructed_amount.currency === currency
          ? null
          : {
              amount:
                transaction.amount < 0 ? 0 - instructed_amount.amount : instructed_amount.amount,
              currency: instructed_amount.currency,
              rate: instructed_amount.rate,
            }
    }
    return statement
  })
}

// The account after /IBAN/ is only an IBAN when its check digits are right
function toAccount(number: string): Account {
  let iban = normalizeIban(number)
  return { number, iban: isValidIban(iban) ? iban : null, bic: null, currency: null }
}

// `:86:` has the code words /IBAN/ (only for transfers), /NAME/ and /REMI/, in that order. Names
// contain slashes as well, e.g. `/NAME/J. Peeters e/o A. Janssens/REMI/…`, so only these code words
// separate them.
//
// /IBAN/NL58ABNA0000000001/NAME/Jan Peeters/REMI/Invoice 2025-001
// /NAME/GOOGLE*ADS1234567890/REMI/GOOGLE*ADS1234567890 CC GOOGLE.COM, IE
//
// Card payments in another currency have the original amount and the rate on the next line:
//
// /NAME/Shopify* 123456789/REMI/Shopify* 123456789 Dublin, IE
// 17.98 USD, 1 USD = 0.98109 EUR
function parseInformation(information: string | null, where: string) {
  let fail = () => new Error(`Expected /NAME/…/REMI/…, got ${quote(information ?? '')} in ${where}`)

  let value = information ?? ''
  let account: string | null = null
  if (value.startsWith('/IBAN/')) {
    let end = value.indexOf('/', 6)
    account = value.slice(6, end)
    if (end === -1 || account === '' || !consistsOf(account, isAlphanumeric)) throw fail()
    value = value.slice(end)
  }

  let remi = value.indexOf('/REMI/')
  if (!value.startsWith('/NAME/') || remi === -1) throw fail()

  let name = value.slice(6, remi)
  let lines = value.slice(remi + 6).split('\n')
  let original = parseOriginalAmount(lines.at(-1)!, where)
  if (original !== null) lines.pop()

  return {
    counterparty: {
      name: name || null,

      // The account as bunq writes it, `toStatements` checks whether it's an IBAN
      account,
    },

    remittance_information: lines.join('\n') || null,

    instructed_amount: original,
  }
}

// `17.98 USD, 1 USD = 0.98109 EUR`, or `null` when the line is something else
function parseOriginalAmount(line: string, where: string) {
  let [amount, currency, one, again, equals, rate, target, ...rest] = line.split(' ')
  let digits = splitDecimal(amount, '.')
  let rateDigits = rate === undefined ? null : splitDecimal(rate, '.')
  if (
    digits === null ||
    digits[1].length > 3 ||
    rateDigits === null ||
    currency?.length !== 4 ||
    !currency.endsWith(',') ||
    !isCurrency(currency.slice(0, 3)) ||
    one !== '1' ||
    again !== currency.slice(0, 3) ||
    equals !== '=' ||
    !isCurrency(target ?? '') ||
    rest.length > 0
  ) {
    return null
  }

  let thousandths
  try {
    thousandths = parseDecimalAmount(amount, { decimal: '.' })
  } catch (error) {
    throw new Error(`${(error as Error).message} in ${where}`, { cause: error })
  }

  return {
    /** Whole number in thousandths, without a sign, e.g.: `17980` is 17.980 */
    amount: thousandths,
    currency: again,
    rate: Number(rate),
  }
}

const BYTE_ORDER_MARK = 0xfeff
