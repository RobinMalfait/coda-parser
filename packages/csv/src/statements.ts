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

    let statement = statements.get(number)
    if (statement === undefined) {
      statement = {
        account: toAccount(number, null, currency),
        sequence: null,
        created_at: null,
        opening_balance: null,
        closing_balance: null,
        transactions: [],
        source: table,
      }
      statements.set(number, statement)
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

function toAccount(number: string, bic: string | null, currency: string | null): Account {
  let iban = normalizeIban(number)
  return { number, iban: isValidIban(iban) ? iban : null, bic, currency }
}

function toCommunication(row: Transaction): Communication {
  if (row.structured_communication !== null) {
    let structured = readStructured(row.structured_communication)
    if (structured === null) {
      throw new Error(
        `Expected a structured communication, got "${row.structured_communication}" on line ${row.line}`
      )
    }
    return structured
  }

  // Several banks write the structured communication in the same column as a free one, as
  // Belfius's `Mededelingen` does
  if (row.communication !== null) {
    return readStructured(row.communication) ?? { type: 'unstructured', value: row.communication }
  }

  // As CODA has a communication zone that's empty
  return { type: 'unstructured', value: '' }
}

function readStructured(value: string): Communication | null {
  let belgian = parseStructuredCommunication(value)
  if (belgian !== null) return { type: 'structured', scheme: 'BE', reference: belgian }

  // Written in groups of 4 like an IBAN, `RF18 5390 0754 7034`
  let reference = normalizeIban(value)
  if (isValidCreditorReference(reference)) return { type: 'structured', scheme: 'RF', reference }

  return null
}
