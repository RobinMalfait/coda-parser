import { isValidIban, normalizeIban, quote } from '@robinmalfait/bank-statement-core'
import { parse as parseMT940, toStatements as toMT940Statements } from '@robinmalfait/mt940-parser'
import { isDigit, update, onlyStatements } from '../../read.ts'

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
  let statements = onlyStatements(parseMT940(contents))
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

  let fail = () =>
    new Error(`Expected subfields such as ^20…, got ${quote(information)} in ${where}`)

  // Each subfield starts on a new line. Whether a value that continues on the next line needs its
  // line break isn't known yet, so it keeps it.
  let subfields: { code: string; value: string }[] = []
  for (let line of information.split('\n')) {
    let value = line
    if (startsSubfield(line, 0)) {
      subfields.push({ code: line.slice(1, 3), value: line.slice(3) })
      value = line.slice(3)
    } else if (subfields.length > 0) {
      subfields.at(-1)!.value += `\n${line}`
    } else {
      throw fail()
    }

    // A merchant can put `^` and 2 digits in its name, which would read as a subfield of its own,
    // such as a counterparty in ^32. A subfield inside a line could be either, so it isn't guessed.
    for (let i = value.indexOf('^'); i !== -1; i = value.indexOf('^', i + 1)) {
      if (startsSubfield(value, i)) throw fail()
    }
  }

  return subfields
}

// `^` and a number of 2 digits
function startsSubfield(line: string, start: number) {
  return (
    line.charCodeAt(start) === CARET &&
    isDigit(line.charCodeAt(start + 1)) &&
    isDigit(line.charCodeAt(start + 2))
  )
}

const CARET = 0x5e
