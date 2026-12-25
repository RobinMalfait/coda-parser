import {
  isValidIban,
  normalizeIban,
  type Balance as SharedBalance,
  type Statement as SharedStatement,
  type Transaction as SharedTransaction,
} from '@robinmalfait/bank-statement-core'
import type { Balance, Message, Transaction } from './index.ts'

// Whether the text looks like MT940 or MT942: a line that starts with `:20:` and, after it, a line
// that starts with `:60F:` or `:60M:`, the opening balance of an MT 940, or `:34F:`, the floor limit
// of an MT 942. Both are mandatory and come before the statement lines (see the specification in the
// README), so the first few kilobytes are enough, also with an envelope or a bank's own header lines
// in front.
export function sniff(text: string) {
  // Tools that save the file as UTF-8 can put a byte order mark in front of it
  let start = text.charCodeAt(0) === BYTE_ORDER_MARK ? 1 : 0
  let head = text.slice(start, start + SNIFF_LENGTH)
  let reference = false
  for (let start = 0; start < head.length;) {
    let end = head.indexOf('\n', start)
    if (end === -1) end = head.length

    if (head.startsWith(':20:', start)) {
      reference = true
    } else if (
      reference &&
      (head.startsWith(':60F:', start) ||
        head.startsWith(':60M:', start) ||
        head.startsWith(':34F:', start))
    ) {
      return true
    }
    start = end + 1
  }
  return false
}

const SNIFF_LENGTH = 4096
const BYTE_ORDER_MARK = 0xfeff

// Maps parsed messages to the shape every parser in `@robinmalfait/bank-statement-core` shares. Each
// message is one statement, also when it's one page of a statement that continues in the next message
// (see field 28C): its balances are the intermediate balances of that page, which its statement lines
// add up to.
//
// An MT 942 interim transaction report has no balances, and its date and time of creation instead.
// Its expected entries (EC and ED) aren't booked, so they stay in `source`.
//
// Presets pass their own statements, which have more fields, and get them back in `source`.
export function toStatements<S extends Message>(
  statements: S[]
): SharedStatement<S, S['transactions'][number]>[] {
  return statements.map((statement) => {
    let message: Message = statement
    let { account, statement_number, sequence_number } = message
    let currency =
      message.type === 'statement'
        ? message.opening_balance.currency
        : message.floor_limits.currency
    let transactions: S['transactions'][number][] = statement.transactions
    return {
      account: {
        number: account.identification,
        iban: toIban(account.identification, currency),
        bic: account.identifier_code,
        currency,
      },
      sequence:
        sequence_number === null ? statement_number : `${statement_number}/${sequence_number}`,
      // `:13D:` has the time and offset as well, which stay in `source`
      created_at: message.type === 'report' ? message.created_at.slice(0, 10) : null,
      opening_balance: message.type === 'statement' ? toBalance(message.opening_balance) : null,
      closing_balance: message.type === 'statement' ? toBalance(message.closing_balance) : null,
      transactions: transactions
        .filter(({ mark }) => mark !== 'EC' && mark !== 'ED')
        .map((transaction) => toTransaction(transaction, currency)),
      source: statement,
    }
  })
}

function toTransaction<T extends Transaction>(
  transaction: T,
  currency: string
): SharedTransaction<T> {
  return {
    amount: transaction.amount,
    currency,
    status: 'booked',
    booking_date: transaction.entry_date,
    value_date: transaction.value_date,
    bank_reference: transaction.account_servicer_reference,
    end_to_end_id: null,
    mandate_id: null,
    creditor_id: null,
    code: {
      iso: null,
      // The transaction type and identification code, e.g. `NTRF`, or `S103` for an entry that comes
      // from a SWIFT MT 103. Swift defines the codes in the Message Reference Guide.
      proprietary: {
        issuer: 'SWIFT',
        code: transaction.transaction_type + transaction.identification_code,
      },
    },
    purpose: null,
    category_purpose: null,
    // RC = Reversal of Credit, RD = Reversal of Debit
    return:
      transaction.mark === 'RC' || transaction.mark === 'RD'
        ? { type: 'reversal', reason: null }
        : null,
    instructed_amount: null,
    counterparty: { name: null, account: null, address: null, ultimate: null },
    // Field 86 is free text, each bank structures it in its own way
    communication:
      transaction.information === null
        ? null
        : { type: 'unstructured', value: transaction.information },
    details: [],
    source: transaction,
  }
}

function toBalance({ amount, currency, date }: Balance): SharedBalance {
  return { amount, currency, date }
}

// Field 25 is 35x, which banks fill with the IBAN, often followed by the currency of the account, as
// in `NL41INGB0751121886EUR` or `NL86BUNQ2000000001 EUR`. The currency is tried first, because its
// letters could also pass as the end of an IBAN.
function toIban(identification: string, currency: string) {
  let value = normalizeIban(identification)
  if (value.endsWith(currency)) {
    let iban = value.slice(0, -currency.length)
    if (iban.endsWith('/')) iban = iban.slice(0, -1)
    if (isValidIban(iban)) return iban
  }
  return isValidIban(value) ? value : null
}
