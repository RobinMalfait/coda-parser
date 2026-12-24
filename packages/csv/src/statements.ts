import {
  isValidCreditorReference,
  isValidIban,
  normalizeIban,
  type Account,
  type Communication,
  type Statement,
  type Transaction as SharedTransaction,
} from '@robinmalfait/bank-statement-core'
import { parseStructuredCommunication } from '@robinmalfait/bank-statement-core/be'
import type { Table, Transaction } from './index.ts'
import { parseCurrency } from './read.ts'

export type StatementOptions = {
  // For exports without an account column, such as Keytrade's
  account?: string
  // For exports without a currency column, such as Triodos's
  currency?: string
}

// One statement per account, with its transactions in the order of the file. CSV exports have no
// opening or closing balance, so those are `null`: the balance some banks write on each row stays in
// each transaction's `source`, until it's known whether it's the balance before or after the row.
export function toStatements(
  table: Table,
  options: StatementOptions = {}
): Statement<Table, Transaction>[] {
  if (options.account !== undefined && options.account.trim() === '') {
    throw new Error('Expected an account number in the account option, got an empty one')
  }
  if (options.currency !== undefined) {
    try {
      parseCurrency(options.currency)
    } catch (error) {
      throw new Error(`${(error as Error).message} in the currency option`, { cause: error })
    }
  }

  // By IBAN when the number is one, because exports write it with and without spaces
  let statements = new Map<string, Statement<Table, Transaction>>()

  for (let row of table.transactions) {
    let number = row.account ?? options.account
    if (number === undefined) {
      throw new Error(
        `Expected an account number on line ${row.line}, in an account column or the account option`
      )
    }
    let currency = row.currency ?? options.currency
    if (currency === undefined) {
      throw new Error(
        `Expected a currency on line ${row.line}, in a currency column or the currency option`
      )
    }

    let account = toAccount(number, null, currency)
    let key = account.iban ?? number
    let statement = statements.get(key)
    if (statement === undefined) {
      statement = {
        account,
        sequence: null,
        created_at: null,
        opening_balance: null,
        closing_balance: null,
        transactions: [],
        source: table,
      }
      statements.set(key, statement)
    } else if (statement.account.currency !== currency) {
      // An account with rows in several currencies has no single currency
      statement.account.currency = null
    }

    statement.transactions.push(toTransaction(row, currency))
  }

  return Array.from(statements.values())
}

function toTransaction(row: Transaction, currency: string): SharedTransaction<Transaction> {
  let { counterparty } = row
  return {
    amount: row.amount,
    currency,
    status: 'booked',
    booking_date: row.booking_date,
    value_date: row.value_date,
    bank_reference: row.bank_reference,
    end_to_end_id: null,
    mandate_id: null,
    creditor_id: null,
    code: { iso: null, proprietary: null },
    purpose: null,
    category_purpose: null,
    return: null,
    instructed_amount: null,
    counterparty: {
      name: counterparty.name,
      account:
        counterparty.account === null
          ? null
          : toAccount(counterparty.account, counterparty.bic, null),
      address:
        counterparty.address === null ? null : { lines: counterparty.address, country: null },
      ultimate: null,
    },
    communication: toCommunication(row),
    details: [],
    source: row,
  }
}

const PLUS = 0x2b
const ASTERISK = 0x2a

function toAccount(number: string, bic: string | null, currency: string | null): Account {
  let iban = normalizeIban(number)
  return { number, iban: isValidIban(iban) ? iban : null, bic, currency }
}

function toCommunication(row: Transaction): Communication | null {
  // A value in the column of structured communications that no scheme reads is `unknown`, as CAMT
  // and CODA map one
  if (row.structured_communication !== null) {
    let value = row.structured_communication
    return readStructured(value, { free: false }) ?? { type: 'unknown', value }
  }

  // Several banks write the structured communication in the same column as a free one, as
  // Belfius's `Mededelingen` does
  if (row.communication !== null) {
    let value = row.communication
    return readStructured(value, { free: true }) ?? { type: 'unstructured', value }
  }

  return null
}

function readStructured(value: string, { free }: { free: boolean }): Communication | null {
  // In free text, 12 digits alone are as likely any number, of which 1 in 97 passes the check by
  // chance, so only `+++…+++` or `***…***` says it's a Belgian structured communication
  let first = value.trim().charCodeAt(0)
  let delimited = first === PLUS || first === ASTERISK
  let belgian = free && !delimited ? null : parseStructuredCommunication(value)
  if (belgian !== null) return { type: 'structured', scheme: 'BE', reference: belgian }

  // Written in groups of 4 like an IBAN, `RF18 5390 0754 7034`
  let reference = normalizeIban(value)
  if (isValidCreditorReference(reference)) return { type: 'structured', scheme: 'RF', reference }

  return null
}
