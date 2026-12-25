import { quote } from '@robinmalfait/bank-statement-core'
import { parse as parseMT940, toStatements as toMT940Statements } from '@robinmalfait/mt940-parser'
import {
  consistsOf,
  isDigit,
  isUppercase,
  splitDecimal,
  update,
  onlyStatements,
} from '../../read.ts'

// Wise Europe (Belgian IBANs) and Wise Payments (British IBANs)
export const bank = { name: 'Wise', bic: ['TRWIBEB1', 'TRWIGB2L'] }

// Wise follows the specification, so this only reads what Wise puts in the statement lines:
//
// :61:260517D51571,FMSCNONREF
// CARD-3802617048
// :61:260515C100000,FMSCNONREF
// TRANSFER-2134191896
// :86:/EXCH/43,5034/
export function parse(contents: string) {
  // The statements are new objects that `parseMT940` just created, so they can be updated in place
  let statements = onlyStatements(parseMT940(contents))
  return statements.map((statement, i) =>
    update(statement, {
      transactions: statement.transactions.map((transaction, j) => {
        let where = `transaction ${j + 1} of statement ${i + 1}`

        // The supplementary details are the id of the transaction in Wise, e.g. `CARD-3802617048`,
        // which its CSV export has as well
        let id = transaction.supplementary_details
        if (id !== null && !isWiseId(id)) {
          throw new Error(`Expected a Wise transaction id, got ${quote(id)} in ${where}`)
        }

        // `:86:` is only there for a conversion, with the exchange rate
        let rate = null
        let { information } = transaction
        if (information !== null) {
          let digits =
            information.startsWith('/EXCH/') && information.endsWith('/')
              ? splitDecimal(information.slice(6, -1), ',')
              : null
          if (digits === null) {
            throw new Error(`Expected /EXCH/…/, got ${quote(information)} in ${where}`)
          }
          rate = Number(`${digits[0]}.${digits[1]}`)
        }

        return update(transaction, { id, exchange_rate: rate })
      }),
    })
  )
}

// The id of each transaction in Wise is the bank's reference, because the statement lines only have
// `NONREF`
export function toStatements(statements: ReturnType<typeof parse>) {
  // The statements are new objects that `toMT940Statements` just created, so they can be updated in
  // place
  return toMT940Statements(statements).map((statement) => {
    for (let transaction of statement.transactions) {
      transaction.bank_reference ??= transaction.source.id
    }
    return statement
  })
}

// A kind and a number, e.g. `CARD-3802617048` or `BALANCE_CASHBACK-123`
function isWiseId(value: string) {
  let hyphen = value.indexOf('-')
  let kind = value.slice(0, hyphen)
  let number = value.slice(hyphen + 1)
  return (
    hyphen > 0 &&
    number !== '' &&
    consistsOf(kind, (code) => isUppercase(code) || code === UNDERSCORE) &&
    consistsOf(number, isDigit)
  )
}

const UNDERSCORE = 0x5f
