// Maps a camt.053 or camt.052 message to the shared statements of `bank-statement-core`. Every
// statement or report keeps its own record in `source`, and every transaction its entry or, for the
// parts of a batch, its transaction details.

import {
  isValidCreditorReference,
  isValidIban,
  normalizeIban,
  type Account,
  type Address,
  type Balance,
  type Communication,
  type Party,
  type Statement,
  type Transaction,
} from '@robinmalfait/bank-statement-core'
import { parseStructuredCommunication } from '@robinmalfait/bank-statement-core/be'
import type {
  Amount,
  CreditDebit,
  Entry,
  Message,
  Party as CamtParty,
  Statement as CamtStatement,
  TransactionDetails,
} from './index.ts'

type CamtAccount = CamtStatement['account']
type CamtBalance = CamtStatement['balances'][number]
type CamtDate = NonNullable<Entry['booking_date']>
type BankTransactionCode = Entry['bank_transaction_code']
type Source = Entry | TransactionDetails

export function toStatements(message: Message): Statement<CamtStatement, Source>[] {
  let [records, path] =
    message.type === 'statement'
      ? [message.statements, 'Document/BkToCstmrStmt/Stmt']
      : [message.reports, 'Document/BkToCstmrAcctRpt/Rpt']

  return records.map((statement, i) => {
    let transactions: Transaction<Source>[] = []
    for (let entry of statement.entries) {
      // BOOK, PDNG or INFO. Only booked entries add up to the closing balance, so the others stay
      // in `source`.
      if (entry.status.type === 'code' && entry.status.value === 'BOOK') {
        transactions.push(toTransaction(entry))
      }
    }

    // The opening balance is OPBD, or the closing balance of the previous statement, PRCD. A
    // report's interim balances, ITBD and ITAV, aren't a closing balance: Swiss banks count pending
    // entries in them, and a report of the entries since the previous report has one at either end.
    // So a report with only interim balances has neither, and isn't checked.
    let opening = toBalance(
      findBalance(statement.balances, 'OPBD') ?? findBalance(statement.balances, 'PRCD')
    )
    let closing = toBalance(findBalance(statement.balances, 'CLBD'))
    if (isComplete(message, statement)) {
      checkBalances(opening, transactions, closing, `${path}[${i + 1}]`)
    }

    return {
      account: toAccount(statement.account, statement.account.servicer?.bic ?? null),
      sequence: statement.legal_sequence,
      // Required up to version 07, otherwise the message's. Only its date, as other formats have
      // it, without moving it to another time zone.
      created_at: (statement.created_at ?? message.group_header.created_at).slice(0, 10),
      opening_balance: opening,
      closing_balance: closing,
      transactions,
      source: statement,
    }
  })
}

// A page of a message or a statement has only some of its entries, and a proprietary status
// doesn't say whether its entry was booked
function isComplete(message: Message, statement: CamtStatement) {
  for (let pagination of [message.group_header.pagination, statement.pagination]) {
    if (pagination !== null && (Number(pagination.page) !== 1 || !pagination.last)) return false
  }
  return statement.entries.every((entry) => entry.status.type === 'code')
}

// The opening balance and the booked entries add up to the closing balance, as in every other
// format. Amounts in another currency can't be added up.
function checkBalances(
  opening: Balance | null,
  transactions: Transaction<Source>[],
  closing: Balance | null,
  path: string
) {
  if (opening === null || closing === null || opening.currency !== closing.currency) return
  if (transactions.some((transaction) => transaction.currency !== closing.currency)) return

  let total = opening.amount
  for (let transaction of transactions) {
    total += transaction.amount
    if (!Number.isSafeInteger(total)) {
      throw new Error(`Expected entries that add up to a smaller amount in ${path}`)
    }
  }
  if (total !== closing.amount) {
    throw new Error(
      `Expected a closing balance of ${formatAmount(total)}, got ${formatAmount(closing.amount)} in ${path}`
    )
  }
}

function formatAmount(thousandths: number) {
  let sign = thousandths < 0 ? '-' : ''
  let absolute = Math.abs(thousandths)
  return `${sign}${Math.trunc(absolute / 1000)}.${`${absolute % 1000}`.padStart(3, '0')}`
}

function toTransaction(entry: Entry): Transaction<Source> {
  let transactions = entry.details.flatMap((details) => details.transactions)

  // One transaction tells more about the entry. More are the parts of a batch, each with its own
  // counterparty and communication. The schema doesn't require a part to have an amount, and a
  // part without one can't be a transaction of its own, so then the batch stays one transaction
  // and its parts stay in `source`.
  let single = transactions.length === 1 ? transactions[0] : null
  let parts: Transaction<Source>[] = []
  if (transactions.length > 1) {
    for (let details of transactions) {
      let part = toPart(entry, details)
      if (part === null) {
        parts = []
        break
      }
      parts.push(part)
    }
  }

  return build({
    entry,
    details: single,
    amount: entry.amount,
    credit_debit: entry.credit_debit,
    bank_reference:
      entry.account_servicer_reference ?? single?.references?.account_servicer_reference ?? null,
    code: entry.bank_transaction_code,
    amount_details: single?.amount_details ?? entry.amount_details,
    parts,
    source: entry,
  })
}

// A part of a batch, already included in the entry's amount
function toPart(entry: Entry, details: TransactionDetails) {
  // The amount of a transaction is in version 03 and later. Before that it's only in its amount
  // details, in the account's currency as the transaction amount, as the counter value of an amount
  // in another currency, or as the instructed amount.
  let amount = details.amount
  if (amount === null) {
    let found = details.amount_details
    let currency = entry.amount.currency
    for (let candidate of [found?.transaction, found?.counter_value, found?.instructed]) {
      if (candidate?.amount.currency === currency) {
        amount = candidate.amount
        break
      }
    }
  }
  if (amount === null) return null

  return build({
    entry,
    details,
    amount,
    credit_debit: details.credit_debit ?? entry.credit_debit,
    bank_reference: details.references?.account_servicer_reference ?? null,
    code: details.bank_transaction_code ?? entry.bank_transaction_code,
    amount_details: details.amount_details,
    parts: [],
    source: details,
  })
}

function build(input: {
  entry: Entry
  details: TransactionDetails | null
  amount: Amount
  credit_debit: CreditDebit
  bank_reference: string | null
  code: BankTransactionCode
  amount_details: Entry['amount_details']
  parts: Transaction<Source>[]
  source: Source
}): Transaction<Source> {
  let { entry, details, credit_debit } = input
  let parties = details?.related_parties ?? null
  let agents = details?.related_agents ?? null
  let reversal = entry.reversal === true
  let returned = details?.return_information ?? null
  let end_to_end_id = details?.references?.end_to_end_id ?? null

  // When the credit debit indicator is CRDT and the reversal indicator is true, the original
  // operation was a debit. Money that goes out goes to the creditor, money that comes in comes
  // from the debtor.
  let outgoing = (credit_debit === 'DBIT') !== reversal

  return {
    amount: signed(input.amount.value, credit_debit),
    currency: input.amount.currency,
    status: 'booked',
    booking_date: toDate(entry.booking_date),
    value_date: toDate(entry.value_date),
    bank_reference: input.bank_reference,
    // SEPA writes NOTPROVIDED when the originator didn't give one
    end_to_end_id: end_to_end_id === 'NOTPROVIDED' ? null : end_to_end_id,
    mandate_id: details?.references?.mandate_id ?? null,
    creditor_id: toCreditorId(parties?.creditor ?? null),
    code: toCode(input.code),
    purpose: details?.purpose?.value ?? null,
    // Statements don't carry the category purpose
    category_purpose: null,
    return:
      reversal || returned
        ? {
            // The return information doesn't say whether the payment was rejected, returned or
            // refunded. Only the reversal indicator says it was reversed.
            type: reversal ? 'reversal' : 'return',
            reason: returned?.reason?.value ?? null,
          }
        : null,
    instructed_amount: toInstructedAmount(
      input.amount_details,
      input.amount.currency,
      credit_debit
    ),
    counterparty: outgoing
      ? toParty(
          parties?.creditor ?? null,
          parties?.creditor_account ?? null,
          agents?.creditor_agent?.bic ?? null,
          parties?.ultimate_creditor ?? null
        )
      : toParty(
          parties?.debtor ?? null,
          parties?.debtor_account ?? null,
          agents?.debtor_agent?.bic ?? null,
          parties?.ultimate_debtor ?? null
        ),
    communication: toCommunication(details),
    details: input.parts,
    source: input.source,
  }
}

// Not `-value`, which is `-0` for an amount of zero
function signed(value: number, creditDebit: CreditDebit) {
  return creditDebit === 'DBIT' ? 0 - value : value
}

function toDate(date: CamtDate | null) {
  if (date === null) return null
  return date.type === 'date' ? date.date : date.date_time.slice(0, 10)
}

function findBalance(balances: CamtBalance[], code: string) {
  return (
    balances.find(
      (balance) => balance.type.code.type === 'code' && balance.type.code.value === code
    ) ?? null
  )
}

function toBalance(balance: CamtBalance | null): Balance | null {
  if (balance === null) return null
  return {
    amount: signed(balance.amount.value, balance.credit_debit),
    currency: balance.amount.currency,
    date: toDate(balance.date)!,
  }
}

// The schema only checks the form of an IBAN, so its check digits can still be wrong. Such an
// account keeps its number as written, without an IBAN.
function toAccount(account: CamtAccount, bic: string | null): Account {
  let id = account.id
  if (id.type === 'other') return { number: id.id, iban: null, bic, currency: account.currency }

  let iban = normalizeIban(id.iban)
  if (!isValidIban(iban)) return { number: id.iban, iban: null, bic, currency: account.currency }
  return { number: iban, iban, bic, currency: account.currency }
}

function toParty(
  party: CamtParty | null,
  account: CamtAccount | null,
  bic: string | null,
  ultimate: CamtParty | null
): Party {
  return {
    name: party?.name ?? null,
    account: account && toAccount(account, bic),
    address: toAddress(party?.postal_address ?? null),
    ultimate: ultimate?.name ?? null,
  }
}

type PostalAddress = NonNullable<CamtParty['postal_address']>

function toAddress(address: PostalAddress | null): Address | null {
  if (address === null) return null

  // Address lines, or the structured address written as lines, as an envelope has them
  let lines = address.address_lines
  if (lines.length === 0) {
    lines = [
      join(address.street_name, address.building_number),
      join(address.post_code, address.town_name),
    ].filter((line) => line !== null)
  }

  if (lines.length === 0 && address.country === null) return null
  return { lines, country: address.country }
}

function join(...parts: (string | null)[]) {
  let found = parts.filter((part) => part !== null)
  return found.length === 0 ? null : found.join(' ')
}

function toCode(code: BankTransactionCode): Transaction['code'] {
  return {
    iso: code.domain && {
      domain: code.domain.code,
      family: code.domain.family.code,
      subfamily: code.domain.family.sub_family,
    },
    proprietary: code.proprietary && {
      issuer: code.proprietary.issuer,
      code: code.proprietary.code,
    },
  }
}

// A SEPA direct debit's creditor identifier is the creditor's other identification with the
// proprietary scheme `SEPA`
function toCreditorId(creditor: CamtParty | null) {
  if (creditor?.type !== 'party' || creditor.id === null) return null
  for (let other of creditor.id.other) {
    if (other.scheme?.type === 'proprietary' && other.scheme.value === 'SEPA') return other.id
  }
  return null
}

function toInstructedAmount(
  details: Entry['amount_details'],
  currency: string,
  creditDebit: CreditDebit
): Transaction['instructed_amount'] {
  let instructed = details?.instructed ?? null
  if (instructed === null || instructed.amount.currency === currency) return null

  // The exchange from the instructed currency can be with any of the amounts, e.g. Febelfin has it
  // with the counter value
  let rate: number | null = null
  for (let amount of [instructed, details?.transaction, details?.counter_value]) {
    if (amount?.currency_exchange?.source_currency === instructed.amount.currency) {
      rate = amount.currency_exchange.exchange_rate
      break
    }
  }

  return {
    amount: signed(instructed.amount.value, creditDebit),
    currency: instructed.amount.currency,
    rate,
  }
}

// Febelfin: the Belgian structured communication is the creditor reference with the issuer `BBA`,
// and an ISO 11649 creditor reference (`RF…`) has the issuer `ISO`. Other issuers name their own
// scheme.
function toCommunication(details: TransactionDetails | null): Communication | null {
  let remittance = details?.remittance_information ?? null
  if (remittance === null) return null

  for (let structured of remittance.structured) {
    let reference = structured.creditor_reference?.reference?.trim() ?? null
    if (!reference) continue

    let issuer = structured.creditor_reference?.type?.issuer?.trim() ?? null
    if (issuer === 'BBA') {
      let digits = parseStructuredCommunication(reference)
      return digits === null
        ? { type: 'unknown', value: reference }
        : { type: 'structured', scheme: 'BE', reference: digits }
    }
    // ISO 11649 prints a reference in groups of 4, such as `RF18 5390 0754 7034`, and its
    // electronic form has no spaces
    let electronic = normalizeIban(reference)
    if (issuer === 'ISO' || (issuer === null && electronic.startsWith('RF'))) {
      return isValidCreditorReference(electronic)
        ? { type: 'structured', scheme: 'RF', reference: electronic }
        : { type: 'unknown', value: reference }
    }
    if (issuer !== null) return { type: 'structured', scheme: issuer, reference }
    return { type: 'unknown', value: reference }
  }

  // Each Ustrd is a part of at most 140 characters
  if (remittance.unstructured.length > 0) {
    return { type: 'unstructured', value: remittance.unstructured.join('\n') }
  }
  return null
}
