import { isValidIban, normalizeIban } from '@robinmalfait/bank-statement-core'
import { parse as parseMT940, toStatements as toMT940Statements } from '@robinmalfait/mt940-parser'
import { consistsOf, isDigit, update } from '../../read.ts'

export const bank = { name: 'Revolut', bic: ['REVOLT21'] }

// Revolut Business writes one message for each currency of the account, all with the same IBAN.
// `:86:` consists of subfields that start with `^` and a number of 2 digits, possibly over several
// lines:
//
// :61:261029D12,50NMSCFORUM GDANSK
// :86:^20FORUM GDANSK
// ^22/OCMT/PLN 55.00/RATE/4.40
// ^23MASTERCARD 516760XXXXXX8298
//
// What each subfield means isn't known well enough yet, so they are kept by their number.
export function parse(contents: string) {
  // The statements are new objects that `parseMT940` just created, so they can be updated in place
  let statements = parseMT940(contents)
  return statements.map((statement, i) =>
    update(statement, {
      transactions: statement.transactions.map((transaction, j) =>
        update(transaction, {
          subfields: parseSubfields(
            transaction.information,
            `transaction ${j + 1} of statement ${i + 1}`
          ),
        })
      ),
    })
  )
}

// Fills in the counterparty from subfields 32 (name) and 38 (IBAN). Only the sources in the README say
// that's what they hold, so the IBAN is only used when its check digits are right.
export function toStatements(statements: ReturnType<typeof parse>) {
  // The statements are new objects that `toMT940Statements` just created, so they can be updated in
  // place
  return toMT940Statements(statements).map((statement) => {
    for (let transaction of statement.transactions) {
      let { subfields } = transaction.source
      let name = subfields.find(({ code }) => code === '32')?.value
      let account = subfields.find(({ code }) => code === '38')?.value

      transaction.counterparty.name = name || null
      if (account !== undefined) {
        let iban = normalizeIban(account)
        if (isValidIban(iban)) {
          transaction.counterparty.account = { number: account, iban, bic: null, currency: null }
        }
      }
    }
    return statement
  })
}

function parseSubfields(information: string | null, where: string) {
  if (information === null) return []

  // Each subfield starts on a new line. Whether a value that continues on the next line needs its
  // line break isn't known yet, so it keeps it.
  let [before, ...parts] = information.replaceAll('\n^', '^').split('^')
  let subfields = parts.map((part) => ({ code: part.slice(0, 2), value: part.slice(2) }))
  if (
    before !== '' ||
    subfields.length === 0 ||
    subfields.some(({ code }) => code.length !== 2 || !consistsOf(code, isDigit))
  ) {
    throw new Error(
      `Expected subfields such as ^20…, got ${JSON.stringify(information)} in ${where}`
    )
  }

  return subfields
}
