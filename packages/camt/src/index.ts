// ISO 20022 Bank-to-Customer Statement (camt.053) and Bank-to-Customer Account Report (camt.052),
// from version 02 to version 08 and later. A report has the elements of a statement, with `Rpt`
// for `Stmt` and `Report` for `Statement` in their names, and its balances are optional.
//
// Specifications:
// - Message definitions and schemas: https://www.iso20022.org/iso-20022-message-definitions
// - Febelfin, the Belgian subset of camt.053.001.02 (version 2.1):
//   https://febelfin.be/en/publications/2023/febelfin-banking-standards-for-online-banking
//
// Elements are read by their name, whatever their namespace, because the versions differ in their
// namespace and some banks leave it out. Where a later version changed an element, both forms are
// read. Element names in comments are those of the schemas, such as `Ntry/BkTxCd/Prtry`.

import { isoDate, quote } from '@robinmalfait/bank-statement-core'
import { parse as parseXml, type Element } from './xml.ts'

export type Message = ReturnType<typeof parse>
export type GroupHeader = Message['group_header']
export type Statement = ReturnType<typeof readStatement>
/** A camt.052 report, with the same fields as a statement */
export type Report = Statement
export type Balance = Statement['balances'][number]
export type Entry = Statement['entries'][number]
export type TransactionDetails = Entry['details'][number]['transactions'][number]

export type Amount = {
  /** Whole number in thousandths, e.g.: `8850` is 8.85 */
  value: number
  /** ISO 4217 currency code */
  currency: string
}

/** A code from an ISO 20022 external code list, or a proprietary one */
export type Code = { type: 'code'; value: string } | { type: 'proprietary'; value: string }

export type CreditDebit = 'CRDT' | 'DBIT'

export type Party =
  ReturnType<typeof readPartyIdentification> | ReturnType<typeof readFinancialInstitution>

const MESSAGE_PREFIX = 'urn:iso:std:iso:20022:tech:xsd:'

/** An element no reader looked at, kept whole, with the path to it */
export type Unread = { path: string; element: Element }
export type { Element } from './xml.ts'

// The element and the path to it, for errors such as `Expected an amount, got "12,50" in
// Document/BkToCstmrStmt/Stmt[1]/Ntry[14]/Amt`
type Node = { element: Element; path: string }

// Whether a text looks like a camt.053 or camt.052 message: its first two elements are `Document`
// and `BkToCstmrStmt` or `BkToCstmrAcctRpt`, with or without a prefix or a namespace, within the
// first 4 KB. Before them it allows only white space, the XML declaration, processing instructions
// and comments, so a document type declaration, which `parse` refuses, doesn't look like one either.
export function sniff(text: string) {
  let head = text.slice(0, SNIFF_LENGTH)
  let names: string[] = []
  let i = head.charCodeAt(0) === BYTE_ORDER_MARK ? 1 : 0

  while (names.length < 2) {
    while (isWhiteSpace(head.charCodeAt(i))) i += 1
    if (head.charCodeAt(i) !== LESS_THAN) return false

    // [15] Comment and [16] PI, which includes the XML declaration
    let close = head.startsWith('<!--', i)
      ? '-->'
      : head.charCodeAt(i + 1) === QUESTION_MARK
        ? '?>'
        : null
    if (close !== null) {
      // After the `<!--` or `<?`, so `<!-->` doesn't close itself
      let end = head.indexOf(close, i + (close === '-->' ? 4 : 2))
      if (end === -1) return false
      i = end + close.length
      continue
    }

    // [40] STag, up to the end of its name
    let start = i + 1
    let end = start
    while (end < head.length && !isNameEnd(head.charCodeAt(end))) end += 1
    if (end === head.length || end === start) return false

    let name = head.slice(start, end)
    names.push(name.slice(name.indexOf(':') + 1))

    // An attribute value may contain a `>`
    i = end
    while (i < head.length && head.charCodeAt(i) !== GREATER_THAN) {
      let quote = head.charCodeAt(i)
      if (quote === DOUBLE_QUOTE || quote === SINGLE_QUOTE) {
        i = head.indexOf(String.fromCharCode(quote), i + 1)
        if (i === -1) return false
      }
      i += 1
    }
    if (i === head.length) return false

    // [44] EmptyElemTag: an empty Document, BkToCstmrStmt or BkToCstmrAcctRpt has no statements
    if (head.charCodeAt(i - 1) === SLASH) return false
    i += 1
  }

  return (
    names[0] === 'Document' && (names[1] === 'BkToCstmrStmt' || names[1] === 'BkToCstmrAcctRpt')
  )
}

const SNIFF_LENGTH = 4096

function isWhiteSpace(code: number) {
  return code === SPACE || code === TAB || code === LINE_BREAK || code === CARRIAGE_RETURN
}

function isNameEnd(code: number) {
  return isWhiteSpace(code) || code === GREATER_THAN || code === SLASH
}

export function parse(xml: string) {
  try {
    return readMessage(parseXml(xml))
  } finally {
    // So the elements of this file can be garbage collected
    visited.clear()
    kept.clear()
  }
}

function readMessage(root: Element) {
  let document: Node = { element: root, path: root.name }
  if (root.name !== 'Document') throw new Error(`Expected a Document, got ${root.name}`)

  let statement = optional(document, 'BkToCstmrStmt', (node) => node)
  let report = optional(document, 'BkToCstmrAcctRpt', (node) => node)
  if ((statement === null) === (report === null)) {
    throw new Error(`Expected either a BkToCstmrStmt or a BkToCstmrAcctRpt in ${document.path}`)
  }
  let type = statement ? ('statement' as const) : ('report' as const)
  let message = (statement ?? report)!
  let expected = statement ? 'camt.053' : 'camt.052'

  // The namespace says which message and version this is, e.g.
  // `urn:iso:std:iso:20022:tech:xsd:camt.053.001.02`
  let version = root.namespace?.startsWith(MESSAGE_PREFIX)
    ? root.namespace.slice(MESSAGE_PREFIX.length)
    : null
  if (version !== null && !version.startsWith(`${expected}.`)) {
    throw new Error(`Expected a ${expected} message, got ${version}`)
  }

  let name = statement ? 'Stmt' : 'Rpt'
  let records = all(message, name, (node) => readStatement(node, type))
  if (records.length === 0) throw new Error(`Expected a ${name} in ${message.path}`)

  let group_header = required(message, 'GrpHdr', readGroupHeader)
  // Version 08 and later
  let supplementary_data = all(message, 'SplmtryData', readSupplementaryData)
  return type === 'statement'
    ? {
        type,
        version,
        group_header,
        statements: records,
        supplementary_data,
        unread: unread(document),
      }
    : {
        type,
        version,
        group_header,
        reports: records,
        supplementary_data,
        unread: unread(document),
      }
}

function readGroupHeader(node: Node) {
  return {
    message_id: required(node, 'MsgId', text),
    created_at: required(node, 'CreDtTm', dateTime),
    recipient: optional(node, 'MsgRcpt', readPartyIdentification),
    pagination: optional(node, 'MsgPgntn', readPagination),
    additional_information: optional(node, 'AddtlInf', text),
  }
}

function readPagination(node: Node) {
  return {
    page: required(node, 'PgNb', digits),
    last: required(node, 'LastPgInd', boolean),
  }
}

function readStatement(node: Node, type: 'statement' | 'report') {
  let report = type === 'report'
  let statement = {
    id: required(node, 'Id', text),
    // Version 03 and later
    pagination: optional(node, report ? 'RptPgntn' : 'StmtPgntn', readPagination),
    electronic_sequence: optional(node, 'ElctrncSeqNb', digits),
    legal_sequence: optional(node, 'LglSeqNb', digits),
    // Required up to version 07
    created_at: optional(node, 'CreDtTm', dateTime),
    period: optional(node, 'FrToDt', readPeriod),
    copy_duplicate: optional(node, 'CpyDplctInd', (node) =>
      oneOf(node, ['CODU', 'COPY', 'DUPL'] as const)
    ),
    reporting_source: optional(node, 'RptgSrc', code),
    account: required(node, 'Acct', readAccount),
    related_account: optional(node, 'RltdAcct', readAccount),
    balances: all(node, 'Bal', readBalance),
    summary: optional(node, 'TxsSummry', readSummary),
    entries: all(node, 'Ntry', readEntry),
    additional_information: optional(node, report ? 'AddtlRptInf' : 'AddtlStmtInf', text),
    unread: unread(node),
  }

  // A report may leave its balances out, a statement always has one
  if (!report && statement.balances.length === 0) {
    throw new Error(`Expected a Bal in ${node.path}`)
  }
  if (statement.summary)
    checkSummary(statement.summary, statement.entries, `${node.path}/TxsSummry`)

  return statement
}

function readPeriod(node: Node) {
  return {
    from: required(node, 'FrDtTm', dateTime),
    to: required(node, 'ToDtTm', dateTime),
  }
}

// CashAccount20 and later
function readAccount(node: Node) {
  return {
    id: required(node, 'Id', readAccountIdentification),
    type: optional(node, 'Tp', code),
    currency: optional(node, 'Ccy', currency),
    name: optional(node, 'Nm', text),
    owner: optional(node, 'Ownr', readPartyIdentification),
    servicer: optional(node, 'Svcr', readFinancialInstitution),
  }
}

// AccountIdentification4Choice
function readAccountIdentification(node: Node) {
  let iban = optional(node, 'IBAN', text)
  let other = optional(node, 'Othr', (node) => ({
    type: 'other' as const,
    id: required(node, 'Id', text),
    scheme: optional(node, 'SchmeNm', code),
    issuer: optional(node, 'Issr', text),
  }))

  if (iban !== null && other === null) return { type: 'iban' as const, iban }
  if (other !== null && iban === null) return other
  throw new Error(`Expected either an IBAN or an Othr in ${node.path}`)
}

// PartyIdentification32 and later
function readPartyIdentification(node: Node) {
  return {
    type: 'party' as const,
    name: optional(node, 'Nm', text),
    postal_address: optional(node, 'PstlAdr', readPostalAddress),
    id: optional(node, 'Id', (node) => {
      let organisation = optional(node, 'OrgId', (node) => ({
        type: 'organisation' as const,
        // Up to version 04 the BIC or BEI, from version 05 on any BIC
        bic: optional(node, 'BICOrBEI', text) ?? optional(node, 'AnyBIC', text),
        lei: optional(node, 'LEI', text),
        other: all(node, 'Othr', readGenericIdentification),
      }))
      let person = optional(node, 'PrvtId', (node) => ({
        type: 'person' as const,
        birth: optional(node, 'DtAndPlcOfBirth', (node) => ({
          date: required(node, 'BirthDt', date),
          province: optional(node, 'PrvcOfBirth', text),
          city: required(node, 'CityOfBirth', text),
          country: required(node, 'CtryOfBirth', country),
        })),
        other: all(node, 'Othr', readGenericIdentification),
      }))

      if (organisation && !person) return organisation
      if (person && !organisation) return person
      throw new Error(`Expected either an OrgId or a PrvtId in ${node.path}`)
    }),
    country_of_residence: optional(node, 'CtryOfRes', country),
  }
}

function readGenericIdentification(node: Node) {
  return {
    id: required(node, 'Id', text),
    scheme: optional(node, 'SchmeNm', code),
    issuer: optional(node, 'Issr', text),
  }
}

// PostalAddress6 and later
function readPostalAddress(node: Node) {
  return {
    type: optional(node, 'AdrTp', (node) =>
      // A code up to version 07, a choice of a code or a proprietary one from version 08 on
      node.element.nodes.some((child) => child.kind === 'element')
        ? code(node)
        : { type: 'code' as const, value: text(node) }
    ),
    department: optional(node, 'Dept', text),
    sub_department: optional(node, 'SubDept', text),
    street_name: optional(node, 'StrtNm', text),
    building_number: optional(node, 'BldgNb', text),
    building_name: optional(node, 'BldgNm', text),
    floor: optional(node, 'Flr', text),
    post_box: optional(node, 'PstBx', text),
    room: optional(node, 'Room', text),
    post_code: optional(node, 'PstCd', text),
    town_name: optional(node, 'TwnNm', text),
    town_location_name: optional(node, 'TwnLctnNm', text),
    district_name: optional(node, 'DstrctNm', text),
    country_sub_division: optional(node, 'CtrySubDvsn', text),
    country: optional(node, 'Ctry', country),
    address_lines: all(node, 'AdrLine', text),
  }
}

// BranchAndFinancialInstitutionIdentification4 and later
function readFinancialInstitution(node: Node) {
  let institution = required(node, 'FinInstnId', (node) => node)
  return {
    type: 'agent' as const,
    // BIC up to version 04, BICFI from version 05 on
    bic: optional(institution, 'BIC', text) ?? optional(institution, 'BICFI', text),
    clearing_system_member: optional(institution, 'ClrSysMmbId', (node) => ({
      clearing_system: optional(node, 'ClrSysId', code),
      member_id: required(node, 'MmbId', text),
    })),
    lei: optional(institution, 'LEI', text),
    name: optional(institution, 'Nm', text),
    postal_address: optional(institution, 'PstlAdr', readPostalAddress),
    other: optional(institution, 'Othr', readGenericIdentification),
    branch: optional(node, 'BrnchId', (node) => ({
      id: optional(node, 'Id', text),
      name: optional(node, 'Nm', text),
      postal_address: optional(node, 'PstlAdr', readPostalAddress),
    })),
  }
}

// Party40Choice from version 08 on, before that always a party
function readParty(node: Node): Party {
  let party = optional(node, 'Pty', readPartyIdentification)
  let agent = optional(node, 'Agt', readFinancialInstitution)
  if (party && agent) throw new Error(`Expected either a Pty or an Agt in ${node.path}`)
  return agent ?? party ?? readPartyIdentification(node)
}

// CashBalance3 and later
function readBalance(node: Node) {
  return {
    type: required(node, 'Tp', (node) => ({
      // OPBD, CLBD, … in BalanceType12Code
      code: required(node, 'CdOrPrtry', code),
      sub_type: optional(node, 'SubTp', code),
    })),
    // Once up to version 07, any number of times from version 08 on
    credit_lines: all(node, 'CdtLine', (node) => ({
      included: required(node, 'Incl', boolean),
      type: optional(node, 'Tp', code),
      amount: optional(node, 'Amt', amount),
    })),
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
    date: required(node, 'Dt', dateOrDateTime),
    availability: all(node, 'Avlbty', readAvailability),
  }
}

// TotalTransactions2 and later
function readSummary(node: Node) {
  let count = (node: Node) => optional(node, 'NbOfNtries', (node) => Number(digits(node)))
  let sum = (node: Node) => optional(node, 'Sum', decimalAmount)
  let totals = (node: Node) => ({ count: count(node), sum: sum(node) })

  // TtlNetNtryAmt and CdtDbtInd up to version 03, TtlNetNtry from version 04 on. TtlNetNtryAmt is a
  // DecimalNumber, which can be negative, and its CdtDbtInd is optional: a negative amount with
  // one would say it twice, or contradict it.
  let net = (node: Node) =>
    optional(node, 'TtlNetNtry', (node) => ({
      amount: required(node, 'Amt', decimalAmount),
      credit_debit: required(node, 'CdtDbtInd', creditDebit),
    })) ??
    optional(node, 'TtlNetNtryAmt', (amount) => {
      let credit_debit = optional(node, 'CdtDbtInd', creditDebit)
      return {
        amount: credit_debit === null ? signedDecimalAmount(amount) : decimalAmount(amount),
        credit_debit,
      }
    })

  return {
    total: optional(node, 'TtlNtries', (node) => ({
      count: count(node),
      sum: sum(node),
      net: net(node),
    })),
    credits: optional(node, 'TtlCdtNtries', totals),
    debits: optional(node, 'TtlDbtNtries', totals),
    per_bank_transaction_code: all(node, 'TtlNtriesPerBkTxCd', (node) => ({
      count: count(node),
      sum: sum(node),
      net: net(node),
      // Version 04 and later
      credits: optional(node, 'CdtNtries', totals),
      debits: optional(node, 'DbtNtries', totals),
      forecast: optional(node, 'FcstInd', boolean),
      bank_transaction_code: required(node, 'BkTxCd', readBankTransactionCode),
      date: optional(node, 'Dt', dateOrDateTime),
    })),
  }
}

type ReadEntry = ReturnType<typeof readEntry>
type Totals = {
  count: number | null
  sum: number | null
  net?: { amount: number; credit_debit: CreditDebit | null } | null
}

// The summary counts the entries of this statement, without regard to their currency
function checkSummary(summary: ReturnType<typeof readSummary>, entries: ReadEntry[], path: string) {
  checkTotals(summary.total, entries, `${path}/TtlNtries`)
  checkTotals(summary.credits, credits(entries), `${path}/TtlCdtNtries`)
  checkTotals(summary.debits, debits(entries), `${path}/TtlDbtNtries`)

  // A forecast counts entries that aren't in the statement yet, and the date of a group doesn't say
  // whether it's the booking date or the value date of its entries, so those groups stay unchecked
  summary.per_bank_transaction_code.forEach((group, i) => {
    if (group.forecast === true || group.date !== null) return
    let found = entries.filter((entry) =>
      isSameCode(group.bank_transaction_code, entry.bank_transaction_code)
    )
    let groupPath = `${path}/TtlNtriesPerBkTxCd[${i + 1}]`
    checkTotals(group, found, groupPath)
    checkTotals(group.credits, credits(found), `${groupPath}/CdtNtries`)
    checkTotals(group.debits, debits(found), `${groupPath}/DbtNtries`)
  })
}

function checkTotals(totals: Totals | null, entries: ReadEntry[], path: string) {
  if (totals === null) return

  if (totals.count !== null && totals.count !== entries.length) {
    throw new Error(`Expected ${entries.length} entries, got ${totals.count} in ${path}/NbOfNtries`)
  }
  if (totals.sum !== null) {
    let expected = sum(entries, path)
    if (totals.sum !== expected) {
      throw new Error(
        `Expected a sum of ${formatAmount(expected)}, got ${formatAmount(totals.sum)} in ${path}/Sum`
      )
    }
  }
  if (totals.net) {
    let { amount, credit_debit } = totals.net
    let expected = sum(credits(entries), path) - sum(debits(entries), path)
    let found = credit_debit === 'DBIT' ? 0 - amount : amount
    if (found !== expected) {
      throw new Error(
        `Expected a net amount of ${formatAmount(expected)}, got ${formatAmount(found)} in ${path}`
      )
    }
  }
}

function credits(entries: ReadEntry[]) {
  return entries.filter((entry) => entry.credit_debit === 'CRDT')
}

function debits(entries: ReadEntry[]) {
  return entries.filter((entry) => entry.credit_debit === 'DBIT')
}

// Past the safe integers, a total would be rounded and could match a wrong one
function sum(entries: ReadEntry[], path: string) {
  let total = 0
  for (let entry of entries) {
    total += entry.amount.value
    if (!Number.isSafeInteger(total)) {
      throw new Error(`Expected entries that add up to a smaller amount in ${path}`)
    }
  }
  return total
}

// An entry is in a group when it has the codes of the group, the domain, the proprietary code, or
// both
function isSameCode(
  group: ReadEntry['bank_transaction_code'],
  entry: ReadEntry['bank_transaction_code']
) {
  let { domain, proprietary } = group
  return (
    (domain === null ||
      (entry.domain !== null &&
        entry.domain.code === domain.code &&
        entry.domain.family.code === domain.family.code &&
        entry.domain.family.sub_family === domain.family.sub_family)) &&
    (proprietary === null ||
      (entry.proprietary !== null &&
        entry.proprietary.code === proprietary.code &&
        entry.proprietary.issuer === proprietary.issuer))
  )
}

// ReportEntry2 and later
function readEntry(node: Node) {
  return {
    reference: optional(node, 'NtryRef', text),
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
    reversal: optional(node, 'RvslInd', boolean),
    // EntryStatus2Code up to version 07: BOOK, PDNG or INFO. From version 08 on a choice of an
    // external code or a proprietary one.
    status: required(node, 'Sts', (node) =>
      node.element.nodes.some((child) => child.kind === 'element')
        ? code(node)
        : { type: 'code' as const, value: oneOf(node, ['BOOK', 'PDNG', 'INFO'] as const) }
    ),
    booking_date: optional(node, 'BookgDt', dateOrDateTime),
    value_date: optional(node, 'ValDt', dateOrDateTime),
    account_servicer_reference: optional(node, 'AcctSvcrRef', text),
    availability: all(node, 'Avlbty', readAvailability),
    bank_transaction_code: required(node, 'BkTxCd', readBankTransactionCode),
    commission_waiver: optional(node, 'ComssnWvrInd', boolean),
    additional_information_indicator: optional(node, 'AddtlInfInd', (node) => ({
      message_name: optional(node, 'MsgNmId', text),
      message_id: optional(node, 'MsgId', text),
    })),
    amount_details: optional(node, 'AmtDtls', readAmountDetails),
    charges: readCharges(node),
    technical_input_channel: optional(node, 'TechInptChanl', code),
    interest: readInterest(node),
    // Version 03 and later
    card_transaction: optional(node, 'CardTx', readCardEntry),
    details: all(node, 'NtryDtls', (node) => ({
      batch: optional(node, 'Btch', readBatch),
      transactions: all(node, 'TxDtls', readTransactionDetails),
    })),
    additional_information: optional(node, 'AddtlNtryInf', text),
    unread: unread(node),
  }
}

// BankTransactionCodeStructure4
//
// Febelfin: the Belgian code, as in CODA, is the proprietary code with the issuer `BBA`. Its
// family is in positions 1 and 2, its transaction in 3 and 4, and its category in 5 to 7.
function readBankTransactionCode(node: Node) {
  let code = {
    domain: optional(node, 'Domn', (node) => ({
      code: required(node, 'Cd', text),
      family: required(node, 'Fmly', (node) => ({
        code: required(node, 'Cd', text),
        sub_family: required(node, 'SubFmlyCd', text),
      })),
    })),
    proprietary: optional(node, 'Prtry', (node) => ({
      code: required(node, 'Cd', text),
      issuer: optional(node, 'Issr', text),
    })),
  }

  // Either one of them is present, or both
  if (!code.domain && !code.proprietary)
    throw new Error(`Expected a Domn or a Prtry in ${node.path}`)
  return code
}

function readBatch(node: Node) {
  return {
    message_id: optional(node, 'MsgId', text),
    payment_information_id: optional(node, 'PmtInfId', text),
    number_of_transactions: optional(node, 'NbOfTxs', (node) => Number(digits(node))),
    total_amount: optional(node, 'TtlAmt', amount),
    credit_debit: optional(node, 'CdtDbtInd', creditDebit),
  }
}

// EntryTransaction2 and later
function readTransactionDetails(node: Node) {
  return {
    references: optional(node, 'Refs', (node) => ({
      message_id: optional(node, 'MsgId', text),
      account_servicer_reference: optional(node, 'AcctSvcrRef', text),
      payment_information_id: optional(node, 'PmtInfId', text),
      instruction_id: optional(node, 'InstrId', text),
      end_to_end_id: optional(node, 'EndToEndId', text),
      // Version 07 and later
      uetr: optional(node, 'UETR', text),
      transaction_id: optional(node, 'TxId', text),
      mandate_id: optional(node, 'MndtId', text),
      cheque_number: optional(node, 'ChqNb', text),
      clearing_system_reference: optional(node, 'ClrSysRef', text),
      account_owner_transaction_id: optional(node, 'AcctOwnrTxId', text),
      account_servicer_transaction_id: optional(node, 'AcctSvcrTxId', text),
      market_infrastructure_transaction_id: optional(node, 'MktInfrstrctrTxId', text),
      processing_id: optional(node, 'PrcgId', text),
      // Once up to version 07, any number of times from version 08 on
      proprietary: all(node, 'Prtry', (node) => ({
        type: required(node, 'Tp', text),
        reference: required(node, 'Ref', text),
      })),
    })),
    // Version 03 and later
    amount: optional(node, 'Amt', amount),
    credit_debit: optional(node, 'CdtDbtInd', creditDebit),
    amount_details: optional(node, 'AmtDtls', readAmountDetails),
    bank_transaction_code: optional(node, 'BkTxCd', readBankTransactionCode),
    charges: readCharges(node),
    interest: readInterest(node),
    related_parties: optional(node, 'RltdPties', (node) => ({
      initiating_party: optional(node, 'InitgPty', readParty),
      debtor: optional(node, 'Dbtr', readParty),
      debtor_account: optional(node, 'DbtrAcct', readAccount),
      ultimate_debtor: optional(node, 'UltmtDbtr', readParty),
      creditor: optional(node, 'Cdtr', readParty),
      creditor_account: optional(node, 'CdtrAcct', readAccount),
      ultimate_creditor: optional(node, 'UltmtCdtr', readParty),
      trading_party: optional(node, 'TradgPty', readParty),
    })),
    related_agents: optional(node, 'RltdAgts', (node) => ({
      instructing_agent: optional(node, 'InstgAgt', readFinancialInstitution),
      instructed_agent: optional(node, 'InstdAgt', readFinancialInstitution),
      debtor_agent: optional(node, 'DbtrAgt', readFinancialInstitution),
      creditor_agent: optional(node, 'CdtrAgt', readFinancialInstitution),
      intermediary_agent_1: optional(node, 'IntrmyAgt1', readFinancialInstitution),
      intermediary_agent_2: optional(node, 'IntrmyAgt2', readFinancialInstitution),
      intermediary_agent_3: optional(node, 'IntrmyAgt3', readFinancialInstitution),
      receiving_agent: optional(node, 'RcvgAgt', readFinancialInstitution),
      delivering_agent: optional(node, 'DlvrgAgt', readFinancialInstitution),
      issuing_agent: optional(node, 'IssgAgt', readFinancialInstitution),
      settlement_place: optional(node, 'SttlmPlc', readFinancialInstitution),
    })),
    local_instrument: optional(node, 'LclInstrm', code),
    purpose: optional(node, 'Purp', code),
    remittance_information: optional(node, 'RmtInf', (node) => ({
      unstructured: all(node, 'Ustrd', text),
      structured: all(node, 'Strd', readStructuredRemittance),
    })),
    related_remittance_information: all(node, 'RltdRmtInf', readRemittanceLocation),
    related_dates: optional(node, 'RltdDts', (node) => ({
      acceptance: optional(node, 'AccptncDtTm', dateTime),
      trade_activity_contractual_settlement: optional(node, 'TradActvtyCtrctlSttlmDt', date),
      trade: optional(node, 'TradDt', date),
      interbank_settlement: optional(node, 'IntrBkSttlmDt', date),
      start: optional(node, 'StartDt', date),
      end: optional(node, 'EndDt', date),
      transaction: optional(node, 'TxDtTm', dateTime),
    })),
    tax: optional(node, 'Tax', readTax),
    return_information: optional(node, 'RtrInf', (node) => ({
      original_bank_transaction_code: optional(node, 'OrgnlBkTxCd', readBankTransactionCode),
      originator: optional(node, 'Orgtr', readPartyIdentification),
      reason: optional(node, 'Rsn', code),
      additional_information: all(node, 'AddtlInf', text),
    })),
    // Version 08 and later
    cash_deposits: all(node, 'CshDpst', (node) => ({
      note_denomination: required(node, 'NoteDnmtn', amount),
      number_of_notes: required(node, 'NbOfNotes', digits),
      amount: required(node, 'Amt', amount),
    })),
    // Version 03 and later
    card_transaction: optional(node, 'CardTx', readCardTransaction),
    additional_information: optional(node, 'AddtlTxInf', text),
    // Version 08 and later
    supplementary_data: all(node, 'SplmtryData', readSupplementaryData),
    unread: unread(node),
  }
}

// StructuredRemittanceInformation7 and later
//
// Febelfin: the Belgian structured communication is the creditor reference with the issuer `BBA`,
// and an ISO 11649 creditor reference (`RF…`) has the issuer `ISO`.
function readStructuredRemittance(node: Node) {
  return {
    referred_documents: all(node, 'RfrdDocInf', (node) => ({
      type: optional(node, 'Tp', (node) => ({
        code: required(node, 'CdOrPrtry', code),
        issuer: optional(node, 'Issr', text),
      })),
      number: optional(node, 'Nb', text),
      related_date: optional(node, 'RltdDt', date),
    })),
    creditor_reference: optional(node, 'CdtrRefInf', (node) => ({
      type: optional(node, 'Tp', (node) => ({
        // SCOR, … in DocumentType3Code
        code: required(node, 'CdOrPrtry', code),
        issuer: optional(node, 'Issr', text),
      })),
      reference: optional(node, 'Ref', text),
    })),
    invoicer: optional(node, 'Invcr', readPartyIdentification),
    invoicee: optional(node, 'Invcee', readPartyIdentification),
    additional_information: all(node, 'AddtlRmtInf', text),
  }
}

// AmountAndCurrencyExchange3
function readAmountDetails(node: Node) {
  let exchange = (node: Node) => ({
    source_currency: required(node, 'SrcCcy', currency),
    target_currency: optional(node, 'TrgtCcy', currency),
    unit_currency: optional(node, 'UnitCcy', currency),
    exchange_rate: required(node, 'XchgRate', rate),
    contract_id: optional(node, 'CtrctId', text),
    quotation_date: optional(node, 'QtnDt', dateTime),
  })
  let details = (node: Node) => ({
    amount: required(node, 'Amt', amount),
    currency_exchange: optional(node, 'CcyXchg', exchange),
  })

  return {
    instructed: optional(node, 'InstdAmt', details),
    transaction: optional(node, 'TxAmt', details),
    counter_value: optional(node, 'CntrValAmt', details),
    announced_posting: optional(node, 'AnncdPstngAmt', details),
    proprietary: all(node, 'PrtryAmt', (node) => ({
      type: required(node, 'Tp', text),
      amount: required(node, 'Amt', amount),
      currency_exchange: optional(node, 'CcyXchg', exchange),
    })),
  }
}

// Up to version 07 every Chrgs is a charge, from version 08 on a Chrgs has a total and a record
// for each charge.
function readCharges(node: Node) {
  // Only a charge up to version 07 has its own total
  let record = (node: Node) => ({
    total: optional(node, 'TtlChrgsAndTaxAmt', amount),
    amount: required(node, 'Amt', amount),
    credit_debit: optional(node, 'CdtDbtInd', creditDebit),
    included: optional(node, 'ChrgInclInd', boolean),
    // ChargeType2Choice and later
    type: optional(node, 'Tp', (node) => {
      let value = optional(node, 'Cd', text)
      let proprietary = optional(node, 'Prtry', (node) => ({
        type: 'proprietary' as const,
        id: required(node, 'Id', text),
        issuer: optional(node, 'Issr', text),
      }))
      if (value !== null && proprietary === null) return { type: 'code' as const, value }
      if (proprietary !== null && value === null) return proprietary
      throw new Error(`Expected either a Cd or a Prtry in ${node.path}`)
    }),
    rate: optional(node, 'Rate', rate),
    bearer: optional(node, 'Br', (node) => oneOf(node, ['DEBT', 'CRED', 'SHAR', 'SLEV'] as const)),
    agent:
      optional(node, 'Agt', readFinancialInstitution) ??
      optional(node, 'Pty', readFinancialInstitution),
    tax: optional(node, 'Tax', (node) => ({
      id: optional(node, 'Id', text),
      rate: optional(node, 'Rate', rate),
      amount: optional(node, 'Amt', amount),
    })),
  })

  let charges = all(node, 'Chrgs', (node) => node)
  if (charges.length === 0) return null

  if (charges.some((charges) => child(charges, 'Amt') === null)) {
    if (charges.length > 1) throw new Error(`Expected one Chrgs in ${node.path}`)
    return {
      total: optional(charges[0], 'TtlChrgsAndTaxAmt', amount),
      records: all(charges[0], 'Rcrd', record),
    }
  }

  return { total: null, records: charges.map(record) }
}

// Up to version 07 every Intrst is an interest, from version 08 on an Intrst has a total and a
// record for each interest.
function readInterest(node: Node) {
  let record = (node: Node) => ({
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
    type: optional(node, 'Tp', code),
    // RateType4Choice
    rates: all(node, 'Rate', (node) =>
      required(node, 'Tp', (node) => {
        let percentage = optional(node, 'Pctg', rate)
        let other = optional(node, 'Othr', text)
        if (percentage !== null && other === null) {
          return { type: 'percentage' as const, value: percentage }
        }
        if (other !== null && percentage === null) return { type: 'other' as const, value: other }
        throw new Error(`Expected either a Pctg or an Othr in ${node.path}`)
      })
    ),
    period: optional(node, 'FrToDt', readPeriod),
    reason: optional(node, 'Rsn', text),
  })

  let interest = all(node, 'Intrst', (node) => node)
  if (interest.length === 0) return null

  if (interest.some((interest) => child(interest, 'Amt') === null)) {
    if (interest.length > 1) throw new Error(`Expected one Intrst in ${node.path}`)
    return {
      total: optional(interest[0], 'TtlIntrstAndTaxAmt', amount),
      records: all(interest[0], 'Rcrd', record),
    }
  }

  return { total: null, records: interest.map(record) }
}

// TaxInformation3 and later
function readTax(node: Node) {
  return {
    // AdmstnZn up to version 07, AdmstnZone from version 08 on
    administration_zone: optional(node, 'AdmstnZn', text) ?? optional(node, 'AdmstnZone', text),
    reference_number: optional(node, 'RefNb', text),
    method: optional(node, 'Mtd', text),
    total_taxable_base: optional(node, 'TtlTaxblBaseAmt', amount),
    total: optional(node, 'TtlTaxAmt', amount),
    date: optional(node, 'Dt', date),
    sequence_number: optional(node, 'SeqNb', digits),
    records: all(node, 'Rcrd', (node) => ({
      type: optional(node, 'Tp', text),
      category: optional(node, 'Ctgy', text),
      category_details: optional(node, 'CtgyDtls', text),
      debtor_status: optional(node, 'DbtrSts', text),
      certificate_id: optional(node, 'CertId', text),
      forms_code: optional(node, 'FrmsCd', text),
      amount: optional(node, 'TaxAmt', (node) => ({
        rate: optional(node, 'Rate', rate),
        taxable_base: optional(node, 'TaxblBaseAmt', amount),
        total: optional(node, 'TtlAmt', amount),
      })),
      additional_information: optional(node, 'AddtlInf', text),
    })),
  }
}

// CashBalanceAvailability2 up to version 07, CashAvailability1 from version 08 on
function readAvailability(node: Node) {
  return {
    date: required(node, 'Dt', (node) => {
      let days = optional(node, 'NbOfDays', signedDigits)
      let actual = optional(node, 'ActlDt', date)
      if (days !== null && actual === null) return { type: 'days' as const, days }
      if (actual !== null && days === null) return { type: 'date' as const, date: actual }
      throw new Error(`Expected either a NbOfDays or an ActlDt in ${node.path}`)
    }),
    amount: required(node, 'Amt', amount),
    credit_debit: required(node, 'CdtDbtInd', creditDebit),
  }
}

// RemittanceLocation2 up to version 07, with one location in its own elements, and
// RemittanceLocation7 from version 08 on, with any number of RmtLctnDtls
function readRemittanceLocation(node: Node) {
  let method = (node: Node) =>
    oneOf(node, ['FAXI', 'EDIC', 'URID', 'EMAL', 'POST', 'SMSM'] as const)
  let postal = (node: Node) => ({
    name: required(node, 'Nm', text),
    address: required(node, 'Adr', readPostalAddress),
  })

  let locations: {
    method: ReturnType<typeof method> | null
    electronic_address: string | null
    postal_address: ReturnType<typeof postal> | null
  }[] = all(node, 'RmtLctnDtls', (node) => ({
    method: required(node, 'Mtd', method),
    electronic_address: optional(node, 'ElctrncAdr', text),
    postal_address: optional(node, 'PstlAdr', postal),
  }))

  let location = {
    method: optional(node, 'RmtLctnMtd', method),
    electronic_address: optional(node, 'RmtLctnElctrncAdr', text),
    postal_address: optional(node, 'RmtLctnPstlAdr', postal),
  }
  if (location.method || location.electronic_address || location.postal_address) {
    locations.push(location)
  }

  return { id: optional(node, 'RmtId', text), locations }
}

// SupplementaryData1: its envelope may hold anything, so it stays an element
function readSupplementaryData(node: Node) {
  let envelope = required(node, 'Envlp', (node) => node.element)
  kept.add(envelope)
  return { place_and_name: optional(node, 'PlcAndNm', text), envelope }
}

// CardEntry1 and later, in an entry
function readCardEntry(node: Node) {
  return {
    card: optional(node, 'Card', readPaymentCard),
    point_of_interaction: optional(node, 'POI', readPointOfInteraction),
    aggregated_entry: optional(node, 'AggtdNtry', readCardAggregated),
    // Version 04 and later
    prepaid_account: optional(node, 'PrePdAcct', readAccount),
  }
}

// CardTransaction1 and later, in the transaction details
function readCardTransaction(node: Node) {
  return {
    card: optional(node, 'Card', readPaymentCard),
    point_of_interaction: optional(node, 'POI', readPointOfInteraction),
    transaction: optional(node, 'Tx', (node) => {
      let aggregated = optional(node, 'Aggtd', readCardAggregated)
      let individual = optional(node, 'Indv', (node) => ({
        type: 'individual' as const,
        additional_service: optional(node, 'AddtlSvc', text),
        transaction_category: optional(node, 'TxCtgy', text),
        sale_reconciliation_id: optional(node, 'SaleRcncltnId', text),
        sale_reference_number: optional(node, 'SaleRefNb', text),
        re_presentment_reason: optional(node, 'RePresntmntRsn', text),
        sequence_number: optional(node, 'SeqNb', text),
        transaction_id: optional(node, 'TxId', (node) => ({
          date_time: required(node, 'TxDtTm', dateTime),
          reference: required(node, 'TxRef', text),
        })),
        validation_date: optional(node, 'VldtnDt', date),
        validation_sequence_number: optional(node, 'VldtnSeqNb', text),
      }))
      if (aggregated && !individual) return aggregated
      if (individual && !aggregated) return individual
      throw new Error(`Expected either an Aggtd or an Indv in ${node.path}`)
    }),
    // Version 04 and later
    prepaid_account: optional(node, 'PrePdAcct', readAccount),
  }
}

// PaymentCard4 and earlier. The track data and the security code stay unread.
function readPaymentCard(node: Node) {
  return {
    plain: optional(node, 'PlainCardData', (node) => ({
      pan: required(node, 'PAN', digits),
      sequence_number: optional(node, 'CardSeqNb', digits),
      effective: optional(node, 'FctvDt', yearMonth),
      expiry: required(node, 'XpryDt', yearMonth),
      service_code: optional(node, 'SvcCd', digits),
    })),
    country: optional(node, 'CardCtryCd', digits),
    brand: optional(node, 'CardBrnd', (node) => ({
      id: required(node, 'Id', text),
      scheme: optional(node, 'SchmeNm', text),
      issuer: optional(node, 'Issr', text),
    })),
    additional_data: optional(node, 'AddtlCardData', text),
  }
}

// PointOfInteraction1. Its capabilities and components stay unread.
function readPointOfInteraction(node: Node) {
  return {
    id: required(node, 'Id', (node) => ({
      id: required(node, 'Id', text),
      type: optional(node, 'Tp', text),
      issuer: optional(node, 'Issr', text),
      short_name: optional(node, 'ShrtNm', text),
    })),
    system_name: optional(node, 'SysNm', text),
    group_id: optional(node, 'GrpId', text),
  }
}

// CardAggregated1 and later
function readCardAggregated(node: Node) {
  return {
    type: 'aggregated' as const,
    additional_service: optional(node, 'AddtlSvc', text),
    transaction_category: optional(node, 'TxCtgy', text),
    sale_reconciliation_id: optional(node, 'SaleRcncltnId', text),
    sequence_number_range: optional(node, 'SeqNbRg', (node) => ({
      first: optional(node, 'FrstTx', text),
      last: optional(node, 'LastTx', text),
    })),
    // DateOrDateTimePeriod1Choice
    transaction_dates: optional(node, 'TxDtRg', (node) => {
      let dates = optional(node, 'Dt', (node) => ({
        type: 'date' as const,
        from: required(node, 'FrDt', date),
        to: required(node, 'ToDt', date),
      }))
      let times = optional(node, 'DtTm', (node) => ({
        type: 'date_time' as const,
        from: required(node, 'FrDtTm', dateTime),
        to: required(node, 'ToDtTm', dateTime),
      }))
      if (dates && !times) return dates
      if (times && !dates) return times
      throw new Error(`Expected either a Dt or a DtTm in ${node.path}`)
    }),
  }
}

// Reading elements

// The elements a reader looked at, and the elements the result keeps whole: those of a record with
// its own `unread`, and supplementary data. Anything else ends up in the `unread` of its record, so
// an element no reader knows isn't lost. A `Set` is faster than a `WeakSet` here, and `parse` clears
// them when it's done.
let visited = new Set<Element>()
let kept = new Set<Element>()

function child(node: Node, name: string): Node | null {
  let found: Element | null = null
  for (let child of node.element.nodes) {
    if (child.kind !== 'element' || child.name !== name) continue
    if (found) throw new Error(`Expected one ${name} in ${node.path}`)
    found = child
  }
  if (found) visited.add(found)
  return found && { element: found, path: `${node.path}/${name}` }
}

function optional<T>(node: Node, name: string, read: (node: Node) => T): T | null {
  let found = child(node, name)
  return found && read(found)
}

function required<T>(node: Node, name: string, read: (node: Node) => T): T {
  let found = child(node, name)
  if (!found) throw new Error(`Expected ${name} in ${node.path}`)
  return read(found)
}

function all<T>(node: Node, name: string, read: (node: Node) => T): T[] {
  let result: T[] = []
  for (let child of node.element.nodes) {
    if (child.kind !== 'element' || child.name !== name) continue
    visited.add(child)
    result.push(read({ element: child, path: `${node.path}/${name}[${result.length + 1}]` }))
  }
  return result
}

// The elements in a record that no reader looked at, without those of the records inside it. Call
// it after reading the record.
function unread(node: Node) {
  let result: Unread[] = []

  // A path has the position among the elements of the same name when there are several, e.g.
  // `Bal[2]`. The names are counted once per element, so a file with thousands of unknown elements
  // side by side doesn't count them again for each one.
  let walk = (element: Element, path: string) => {
    let counts = new Map<string, number>()
    for (let child of element.nodes) {
      if (child.kind === 'element') counts.set(child.name, (counts.get(child.name) ?? 0) + 1)
    }

    let positions = new Map<string, number>()
    for (let child of element.nodes) {
      if (child.kind !== 'element') continue
      let position = (positions.get(child.name) ?? 0) + 1
      positions.set(child.name, position)
      if (kept.has(child)) continue

      let childPath = `${path}/${child.name}${counts.get(child.name)! > 1 ? `[${position}]` : ''}`
      if (visited.has(child)) walk(child, childPath)
      else result.push({ path: childPath, element: child })
    }
  }

  walk(node.element, node.path)
  kept.add(node.element)
  return result
}

// Reading values

// Max35Text, Max140Text, … have a minimum length of 1
function text(node: Node) {
  let value = ''
  for (let child of node.element.nodes) {
    if (child.kind === 'element')
      throw new Error(`Expected text, got <${child.name}> in ${node.path}`)
    value += child.value
  }
  if (value.trim() === '') throw new Error(`Expected text in ${node.path}`)
  return value
}

// The values of these types collapse their white space in XML Schema, so surrounding white space
// doesn't count
function value(node: Node) {
  return text(node).trim()
}

function oneOf<const T extends string>(node: Node, values: readonly T[]): T {
  let found = value(node)
  if (!values.includes(found as T)) {
    throw new Error(`Expected one of ${values.join(', ')}, got ${quote(found)} in ${node.path}`)
  }
  return found as T
}

function creditDebit(node: Node): CreditDebit {
  return oneOf(node, ['CRDT', 'DBIT'] as const)
}

// A choice of `Cd` and `Prtry`, e.g. BalanceType5Choice or Purpose2Choice
function code(node: Node): Code {
  let value = optional(node, 'Cd', text)
  let proprietary = optional(node, 'Prtry', text)
  if (value !== null && proprietary === null) return { type: 'code', value }
  if (proprietary !== null && value === null) return { type: 'proprietary', value: proprietary }
  throw new Error(`Expected either a Cd or a Prtry in ${node.path}`)
}

// Max5NumericText, Max15NumericText and Number, which has no fraction digits
function digits(node: Node) {
  let found = value(node)
  if (!isDigits(found, 0, found.length)) {
    throw new Error(`Expected a number, got ${quote(found)} in ${node.path}`)
  }
  return found
}

// Max15PlusSignedNumericText: an optional `+` and at most 15 digits
function signedDigits(node: Node) {
  let found = value(node)
  let start = found.charCodeAt(0) === PLUS ? 1 : 0
  if (!isDigits(found, start, found.length) || found.length - start > 15) {
    throw new Error(`Expected a number of days, got ${quote(found)} in ${node.path}`)
  }
  return Number(found.slice(start))
}

// ISOYearMonth: an `xs:gYearMonth`, `YYYY-MM`
function yearMonth(node: Node) {
  let found = value(node)
  if (
    found.length !== 7 ||
    !isDigits(found, 0, 4) ||
    found.charCodeAt(4) !== DASH ||
    !isNumber(found, 5, 2, 12) ||
    found.slice(5) === '00'
  ) {
    throw new Error(`Expected a year and month, got ${quote(found)} in ${node.path}`)
  }
  return found
}

// YesNoIndicator and TrueFalseIndicator, both an `xs:boolean`
function boolean(node: Node) {
  let found = value(node)
  if (found === 'true' || found === '1') return true
  if (found === 'false' || found === '0') return false
  throw new Error(`Expected true or false, got ${quote(found)} in ${node.path}`)
}

// CountryCode: [A-Z]{2,2}
function country(node: Node) {
  let found = value(node)
  if (!isUppercase(found, 2)) {
    throw new Error(`Expected a country code, got ${quote(found)} in ${node.path}`)
  }
  return found
}

// ActiveOrHistoricCurrencyCode: [A-Z]{3,3}
function currency(node: Node) {
  let found = value(node)
  if (!isUppercase(found, 3)) {
    throw new Error(`Expected a currency code, got ${quote(found)} in ${node.path}`)
  }
  return found
}

// ActiveOrHistoricCurrencyAndAmount: a decimal of at most 18 digits, 5 of them after the decimal
// point, and at least 0, with the currency in its `Ccy` attribute. A rule requires the decimals of
// the currency in ISO 4217, and no currency has more than 3.
function amount(node: Node): Amount {
  let value = decimalAmount(node)
  let code = node.element.attributes.Ccy
  if (code === undefined) throw new Error(`Expected a Ccy attribute in ${node.path}`)
  if (!isUppercase(code, 3)) {
    throw new Error(`Expected a currency code, got ${quote(code)} in ${node.path}`)
  }
  return { value, currency: code }
}

// DecimalNumber and the amounts, as whole thousandths. Amounts aren't negative, so only a `+` is
// allowed.
function decimalAmount(node: Node) {
  let found = value(node)
  if (found.charCodeAt(0) === DASH) {
    throw new Error(`Expected an amount, got ${quote(found)} in ${node.path}`)
  }
  return signedDecimalAmount(node)
}

// A DecimalNumber that may be negative, as whole thousandths
function signedDecimalAmount(node: Node) {
  let found = value(node)
  let parsed = decimal(found)
  if (parsed === null) {
    throw new Error(`Expected an amount, got ${quote(found)} in ${node.path}`)
  }

  let thousandths = 0
  for (let i = parsed.integers; i < parsed.point; i++) {
    thousandths = thousandths * 10 + (found.charCodeAt(i) - ZERO)
  }
  for (let i = parsed.point + 1; i < parsed.point + 4; i++) {
    let digit = i < found.length ? found.charCodeAt(i) - ZERO : 0
    thousandths = thousandths * 10 + digit
  }
  for (let i = parsed.point + 4; i < found.length; i++) {
    if (found.charCodeAt(i) !== ZERO) {
      throw new Error(
        `Expected an amount with at most 3 decimals, got ${quote(found)} in ${node.path}`
      )
    }
  }

  if (!Number.isSafeInteger(thousandths)) {
    throw new Error(`Expected a smaller amount, got ${quote(found)} in ${node.path}`)
  }
  // Not `-thousandths`, which is `-0` for an amount of zero
  return parsed.negative ? 0 - thousandths : thousandths
}

// PercentageRate and BaseOneRate are rates, not money, so they stay regular numbers
function rate(node: Node) {
  let found = value(node)
  if (decimal(found) === null)
    throw new Error(`Expected a rate, got ${quote(found)} in ${node.path}`)
  return Number(found)
}

// ISODate: an `xs:date`, `YYYY-MM-DD`. A time zone after it doesn't change the calendar date, so
// it's left out.
function date(node: Node) {
  let found = value(node)
  if (!isDate(found) || !isTimeZone(found, 10)) {
    throw new Error(`Expected a date, got ${quote(found)} in ${node.path}`)
  }
  return found.slice(0, 10)
}

// ISODateTime: an `xs:dateTime`, `YYYY-MM-DDThh:mm:ss`, with an optional fraction of a second and
// an optional time zone. It stays as written, without a time zone when the file doesn't have one.
function dateTime(node: Node) {
  let found = value(node)

  // The fraction of a second: `.` and at least one digit
  let end = 19
  if (found.charCodeAt(end) === DOT) {
    end += 1
    while (isDigit(found.charCodeAt(end))) end += 1
  }

  if (
    !isDate(found) ||
    found.charCodeAt(10) !== UPPER_T ||
    !isNumber(found, 11, 2, 23) ||
    found.charCodeAt(13) !== COLON ||
    !isNumber(found, 14, 2, 59) ||
    found.charCodeAt(16) !== COLON ||
    !isNumber(found, 17, 2, 59) ||
    end === 20 ||
    !isTimeZone(found, end)
  ) {
    throw new Error(`Expected a date and time, got ${quote(found)} in ${node.path}`)
  }
  return found
}

// Scanning values

const TAB = 0x09
const LINE_BREAK = 0x0a
const CARRIAGE_RETURN = 0x0d
const SPACE = 0x20
const DOUBLE_QUOTE = 0x22
const SINGLE_QUOTE = 0x27
const PLUS = 0x2b
const DASH = 0x2d
const DOT = 0x2e
const SLASH = 0x2f
const ZERO = 0x30
const NINE = 0x39
const COLON = 0x3a
const LESS_THAN = 0x3c
const GREATER_THAN = 0x3e
const QUESTION_MARK = 0x3f
const UPPER_A = 0x41
const UPPER_T = 0x54
const UPPER_Z = 0x5a
const BYTE_ORDER_MARK = 0xfeff

function isDigit(code: number) {
  return code >= ZERO && code <= NINE
}

function isDigits(value: string, start: number, end: number) {
  if (end <= start) return false
  for (let i = start; i < end; i++) if (!isDigit(value.charCodeAt(i))) return false
  return true
}

function isUppercase(value: string, length: number) {
  if (value.length !== length) return false
  for (let i = 0; i < length; i++) {
    let code = value.charCodeAt(i)
    if (code < UPPER_A || code > UPPER_Z) return false
  }
  return true
}

// `length` digits at `start`, of at most `max`
function isNumber(value: string, start: number, length: number, max: number) {
  return isDigits(value, start, start + length) && Number(value.slice(start, start + length)) <= max
}

// `xs:decimal`: an optional sign, then digits with an optional decimal point, with at least one
// digit, e.g. `12`, `12.`, `12.50` or `.5`. Returns where the digits start and where the decimal
// point is, or would be.
function decimal(value: string) {
  let sign = value.charCodeAt(0)
  let integers = sign === PLUS || sign === DASH ? 1 : 0
  let point = integers
  while (isDigit(value.charCodeAt(point))) point += 1

  let end = point
  if (value.charCodeAt(point) === DOT) {
    end += 1
    while (isDigit(value.charCodeAt(end))) end += 1
  }

  // At least one digit, before or after the decimal point
  let count = end - integers - (end > point ? 1 : 0)
  if (end !== value.length || count === 0) return null
  return { negative: sign === DASH, integers, point }
}

// `YYYY-MM-DD` at the start, a date that exists
function isDate(value: string) {
  if (
    !isDigits(value, 0, 4) ||
    value.charCodeAt(4) !== DASH ||
    !isDigits(value, 5, 7) ||
    value.charCodeAt(7) !== DASH ||
    !isDigits(value, 8, 10)
  ) {
    return false
  }

  try {
    isoDate(Number(value.slice(0, 4)), Number(value.slice(5, 7)), Number(value.slice(8, 10)))
    return true
  } catch {
    return false
  }
}

// Nothing, `Z`, or `+hh:mm` or `-hh:mm` up to 14:00, from `start` to the end
function isTimeZone(value: string, start: number) {
  if (start === value.length) return true
  if (value.charCodeAt(start) === UPPER_Z) return start + 1 === value.length

  let sign = value.charCodeAt(start)
  return (
    (sign === PLUS || sign === DASH) &&
    start + 6 === value.length &&
    isNumber(value, start + 1, 2, 14) &&
    value.charCodeAt(start + 3) === COLON &&
    isNumber(value, start + 4, 2, value.startsWith('14', start + 1) ? 0 : 59)
  )
}

// DateAndDateTimeChoice
function dateOrDateTime(node: Node) {
  let day = optional(node, 'Dt', date)
  let time = optional(node, 'DtTm', dateTime)
  if (day !== null && time === null) return { type: 'date' as const, date: day }
  if (time !== null && day === null) return { type: 'date_time' as const, date_time: time }
  throw new Error(`Expected either a Dt or a DtTm in ${node.path}`)
}

function formatAmount(thousandths: number) {
  let sign = thousandths < 0 ? '-' : ''
  let absolute = Math.abs(thousandths)
  return `${sign}${Math.trunc(absolute / 1000)}.${`${absolute % 1000}`.padStart(3, '0')}`
}

export { toStatements } from './statements.ts'
