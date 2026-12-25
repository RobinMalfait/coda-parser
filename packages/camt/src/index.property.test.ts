import { readFileSync } from 'node:fs'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { validateXML } from 'xmllint-wasm'
import { parse, sniff, toStatements } from './index.ts'

// Writes the elements of camt.053 in the order of the sequences in the ISO 20022 schemas, with
// their own escaping, so neither depends on the parser or the XML reader.
function el(name: string, ...children: (string | null)[]) {
  return `<${name}>${children.filter((child) => child !== null).join('')}</${name}>`
}
function value(name: string, text: string, attributes = '') {
  return `<${name}${attributes}>${escape(text)}</${name}>`
}
function escape(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// The statements of a camt.053 message, or the reports of a camt.052 one
function records(xml: string) {
  let message = parse(xml)
  return message.type === 'statement' ? message.statements : message.reports
}

let optional = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, { nil: null })

type Version = '02' | '08'
type Type = 'statement' | 'report'

// camt.052 has the elements of camt.053 under other names, and a report may leave its balances out
const NAMES = {
  statement: {
    message: 'camt.053',
    root: 'BkToCstmrStmt',
    record: 'Stmt',
    information: 'AddtlStmtInf',
    balances: 1,
  },
  report: {
    message: 'camt.052',
    root: 'BkToCstmrAcctRpt',
    record: 'Rpt',
    information: 'AddtlRptInf',
    balances: 0,
  },
} as const

// Max35Text and Max140Text, with characters that need escaping. White space around text is part
// of it, but text of only white space isn't allowed.
let text = (maxLength: number) =>
  fc.stringMatching(new RegExp(`^[A-Za-z0-9&<>'"/.,-][A-Za-z0-9 &<>'"/.,-]{0,${maxLength - 1}}$`))
let code4 = fc.stringMatching(/^[A-Z]{4}$/)
// Mostly EUR, so the parts of a batch are often in the currency of their entry
let currency = fc.oneof(
  { arbitrary: fc.constant('EUR'), weight: 4 },
  fc.constantFrom('USD', 'GBP', 'JPY', 'CHF')
)

// ISO 7064 MOD 97-10 of a reference with the first 4 characters moved to the end, every letter
// written as a number (A = 10, …, Z = 35)
function mod97(value: string) {
  let rearranged = value.slice(4) + value.slice(0, 4)
  let numeric = rearranged.replace(/[A-Z]/g, (letter) => `${letter.charCodeAt(0) - 55}`)
  return Number(BigInt(numeric) % 97n)
}
// Check digits that make the reference leave 1 when divided by 97
function withCheckDigits(prefix: string, body: string) {
  let check = 98 - mod97(`${prefix}00${body}`)
  return `${prefix}${`${check}`.padStart(2, '0')}${body}`
}

// ISO 13616 IBANs, with check digits that are right or, mostly, wrong
let validIban = fc
  .tuple(fc.stringMatching(/^[A-Z]{2}$/), fc.stringMatching(/^[A-Z0-9]{1,30}$/))
  .map(([country, bban]) => withCheckDigits(country, bban))
let iban = fc.oneof(fc.stringMatching(/^[A-Z]{2}[0-9]{2}[A-Z0-9]{1,30}$/), validIban)
// ISO 7064 MOD 97-10 computes check digits from 02 to 98, so 00, 01 and 99 are always wrong, even
// when the remainder is 1
let hasCheckDigits = (value: string) =>
  Number(value.slice(2, 4)) >= 2 && Number(value.slice(2, 4)) <= 98 && mod97(value) === 1
let isIban = (value: string) =>
  /^[A-Z]{2}[0-9]{2}[A-Z0-9]{1,30}$/.test(value) && hasCheckDigits(value)

// ISO 11649 creditor references, `RF`, 2 check digits and at most 21 letters or digits
let creditorReference = fc
  .stringMatching(/^[A-Z0-9]{1,21}$/)
  .map((body) => withCheckDigits('RF', body))
let isCreditorReference = (value: string) =>
  /^RF[0-9]{2}[A-Z0-9]{1,21}$/.test(value) && hasCheckDigits(value)

// Belgian structured communications: 10 digits, then the 10 digits modulo 97, or 97 when that is 0
let structuredCommunication = fc
  .stringMatching(/^[0-9]{10}$/)
  .map((digits) => `${digits}${`${Number(digits) % 97 || 97}`.padStart(2, '0')}`)
let isStructuredCommunication = (value: string) =>
  /^[0-9]{12}$/.test(value) && Number(value.slice(0, 10)) % 97 === Number(value.slice(10)) % 97
let digits = fc.stringMatching(/^[1-9][0-9]{0,8}$/)

// ISODate, `YYYY-MM-DD`
let date = fc
  .date({ min: new Date('1990-01-01'), max: new Date('2099-12-31'), noInvalidDate: true })
  .map((value) => value.toISOString().slice(0, 10))

// ISODateTime, with or without a fraction and a time zone
let dateTime = fc
  .tuple(
    fc.date({ min: new Date('1990-01-01'), max: new Date('2099-12-31'), noInvalidDate: true }),
    fc.constantFrom('', '.5', '.123'),
    fc.constantFrom('', 'Z', '+01:00', '-05:30', '+14:00')
  )
  .map(([value, fraction, zone]) => value.toISOString().slice(0, 19) + fraction + zone)

// ActiveOrHistoricCurrencyAndAmount: at most 18 digits, of which 5 after the decimal point. The
// amount in thousandths is written with 0 to 5 decimals, e.g. 12500 as "12.5" or "12.50000".
let amount = fc
  .tuple(fc.integer({ min: 0, max: 10 ** 12 }), fc.nat({ max: 5 }), currency)
  .map(([thousandths, decimals, currency]) => {
    let whole = `${Math.trunc(thousandths / 1000)}`
    let fraction = `${thousandths % 1000}`.padStart(3, '0')
    // Fewer decimals only when the ones it leaves out are zeros
    while (decimals < 3 && fraction.endsWith('0')) fraction = fraction.slice(0, -1)
    if (decimals > 3) fraction = fraction.padEnd(decimals, '0')
    return {
      xml: fraction === '' ? whole : `${whole}.${fraction}`,
      value: { value: thousandths, currency },
    }
  })

let creditDebit = fc.constantFrom('CRDT' as const, 'DBIT' as const)

// CashAvailabilityDate1Choice: a number of days, Max15PlusSignedNumericText, or a date
let availabilityDate = fc.oneof(
  fc.tuple(fc.constantFrom('', '+'), fc.nat({ max: 999 })).map(([sign, days]) => ({
    xml: value('NbOfDays', `${sign}${days}`),
    value: { type: 'days', days },
  })),
  date.map((date) => ({ xml: value('ActlDt', date), value: { type: 'date', date } }))
)

let dateChoice = fc.oneof(
  date.map((date) => ({ xml: value('Dt', date), value: { type: 'date', date } })),
  dateTime.map((date_time) => ({
    xml: value('DtTm', date_time),
    value: { type: 'date_time', date_time },
  }))
)

function party(version: Version) {
  return fc
    .record({ name: optional(text(70)), country: optional(fc.stringMatching(/^[A-Z]{2}$/)) })
    .map(({ name, country }) => {
      let fields = [
        name === null ? null : value('Nm', name),
        country === null ? null : el('PstlAdr', value('Ctry', country)),
      ]
      return {
        input: { name, country },
        // Party40Choice from version 08 on
        xml: version === '08' ? el('Pty', ...fields) : fields.join(''),
        value: {
          type: 'party',
          name,
          postal_address:
            country === null ? null : expect.objectContaining({ country, address_lines: [] }),
        },
      }
    })
}

let account = iban.map((iban) => ({
  xml: el('Id', value('IBAN', iban)),
  value: {
    id: { type: 'iban', iban },
    type: null,
    currency: null,
    name: null,
    owner: null,
    servicer: null,
  },
}))

function transaction(version: Version) {
  return fc
    .record({
      end_to_end_id: optional(text(35)),
      mandate_id: optional(text(35)),
      amount: optional(fc.tuple(amount, creditDebit)),
      debtor: optional(party(version)),
      debtor_account: optional(account),
      creditor: optional(party(version)),
      creditor_account: optional(account),
      purpose: optional(code4),
      unstructured: fc.array(text(140), { maxLength: 2 }),
      structured: optional(
        fc.oneof(
          fc.record({
            code: fc.constantFrom('SCOR', 'RADM', 'RPIN'),
            issuer: optional(fc.constantFrom('BBA', 'ISO')),
            reference: text(35),
          }),
          fc.record({
            code: fc.constant('SCOR'),
            issuer: fc.constant('BBA'),
            reference: structuredCommunication,
          }),
          fc.record({
            code: fc.constant('SCOR'),
            issuer: optional(fc.constant('ISO')),
            reference: creditorReference,
          })
        )
      ),
      additional_information: optional(text(500)),
    })
    .map((input) => {
      // The amount of a transaction is in version 03 and later, before that it can be the
      // transaction amount of its amount details, without a credit debit indicator
      let amount = version === '08' ? input.amount : null
      let transactionAmount = version === '02' ? (input.amount?.[0] ?? null) : null
      let parties = [input.debtor, input.debtor_account, input.creditor, input.creditor_account]
      let hasParties = parties.some((party) => party !== null)
      let hasRemittance = input.unstructured.length > 0 || input.structured !== null
      let hasReferences = input.end_to_end_id !== null || input.mandate_id !== null

      return {
        input,
        xml: el(
          'TxDtls',
          hasReferences
            ? el(
                'Refs',
                input.end_to_end_id === null ? null : value('EndToEndId', input.end_to_end_id),
                input.mandate_id === null ? null : value('MndtId', input.mandate_id)
              )
            : null,
          amount === null
            ? null
            : value('Amt', amount[0].xml, ` Ccy="${amount[0].value.currency}"`),
          amount === null ? null : value('CdtDbtInd', amount[1]),
          transactionAmount &&
            el(
              'AmtDtls',
              el(
                'TxAmt',
                value('Amt', transactionAmount.xml, ` Ccy="${transactionAmount.value.currency}"`)
              )
            ),
          hasParties
            ? el(
                'RltdPties',
                input.debtor && el('Dbtr', input.debtor.xml),
                input.debtor_account && el('DbtrAcct', input.debtor_account.xml),
                input.creditor && el('Cdtr', input.creditor.xml),
                input.creditor_account && el('CdtrAcct', input.creditor_account.xml)
              )
            : null,
          input.purpose === null ? null : el('Purp', value('Cd', input.purpose)),
          hasRemittance
            ? el(
                'RmtInf',
                ...input.unstructured.map((line) => value('Ustrd', line)),
                input.structured &&
                  el(
                    'Strd',
                    el(
                      'CdtrRefInf',
                      el(
                        'Tp',
                        el('CdOrPrtry', value('Cd', input.structured.code)),
                        input.structured.issuer === null
                          ? null
                          : value('Issr', input.structured.issuer)
                      ),
                      value('Ref', input.structured.reference)
                    )
                  )
              )
            : null,
          input.additional_information === null
            ? null
            : value('AddtlTxInf', input.additional_information)
        ),
        value: {
          references: hasReferences
            ? expect.objectContaining({
                end_to_end_id: input.end_to_end_id,
                mandate_id: input.mandate_id,
              })
            : null,
          amount: amount?.[0].value ?? null,
          credit_debit: amount?.[1] ?? null,
          amount_details: transactionAmount && {
            instructed: null,
            transaction: { amount: transactionAmount.value, currency_exchange: null },
            counter_value: null,
            announced_posting: null,
            proprietary: [],
          },
          related_parties: hasParties
            ? expect.objectContaining({
                debtor: input.debtor && expect.objectContaining(input.debtor.value),
                debtor_account: input.debtor_account?.value ?? null,
                creditor: input.creditor && expect.objectContaining(input.creditor.value),
                creditor_account: input.creditor_account?.value ?? null,
              })
            : null,
          purpose: input.purpose && { type: 'code', value: input.purpose },
          remittance_information: hasRemittance
            ? {
                unstructured: input.unstructured,
                structured: input.structured
                  ? [
                      expect.objectContaining({
                        creditor_reference: {
                          type: {
                            code: { type: 'code', value: input.structured.code },
                            issuer: input.structured.issuer,
                          },
                          reference: input.structured.reference,
                        },
                      }),
                    ]
                  : [],
              }
            : null,
          additional_information: input.additional_information,
          unread: [],
        },
      }
    })
}

function entry(version: Version) {
  return fc
    .record({
      reference: optional(text(35)),
      amount,
      credit_debit: creditDebit,
      reversal: optional(fc.boolean()),
      status: fc.constantFrom('BOOK', 'PDNG', 'INFO'),
      booking_date: optional(dateChoice),
      value_date: optional(dateChoice),
      account_servicer_reference: optional(text(35)),
      domain: optional(fc.tuple(code4, code4, code4)),
      proprietary: optional(
        fc.tuple(fc.stringMatching(/^[0-9]{7}$/), optional(fc.constant('BBA')))
      ),
      details: fc.array(
        fc.record({
          batch: optional(
            fc.record({ payment_information_id: text(35), number: fc.nat({ max: 999 }) })
          ),
          transactions: fc.array(transaction(version), { maxLength: 2 }),
        }),
        { maxLength: 2 }
      ),
      additional_information: optional(text(500)),
    })
    .map((input) => {
      // A bank transaction code has a domain, a proprietary code, or both
      let domain = input.domain ?? (input.proprietary ? null : (['PMNT', 'RCDT', 'ESCT'] as const))

      return {
        input,
        domain,
        amount: input.amount,
        credit_debit: input.credit_debit,
        xml: el(
          'Ntry',
          input.reference === null ? null : value('NtryRef', input.reference),
          value('Amt', input.amount.xml, ` Ccy="${input.amount.value.currency}"`),
          value('CdtDbtInd', input.credit_debit),
          input.reversal === null ? null : value('RvslInd', `${input.reversal}`),
          // A code up to version 07, a choice from version 08 on
          version === '08' ? el('Sts', value('Cd', input.status)) : value('Sts', input.status),
          input.booking_date && el('BookgDt', input.booking_date.xml),
          input.value_date && el('ValDt', input.value_date.xml),
          input.account_servicer_reference === null
            ? null
            : value('AcctSvcrRef', input.account_servicer_reference),
          el(
            'BkTxCd',
            domain &&
              el(
                'Domn',
                value('Cd', domain[0]),
                el('Fmly', value('Cd', domain[1]), value('SubFmlyCd', domain[2]))
              ),
            input.proprietary &&
              el(
                'Prtry',
                value('Cd', input.proprietary[0]),
                input.proprietary[1] === null ? null : value('Issr', input.proprietary[1])
              )
          ),
          ...input.details.map((details) =>
            el(
              'NtryDtls',
              details.batch &&
                el(
                  'Btch',
                  value('PmtInfId', details.batch.payment_information_id),
                  value('NbOfTxs', `${details.batch.number}`)
                ),
              ...details.transactions.map((transaction) => transaction.xml)
            )
          ),
          input.additional_information === null
            ? null
            : value('AddtlNtryInf', input.additional_information)
        ),
        value: {
          reference: input.reference,
          amount: input.amount.value,
          credit_debit: input.credit_debit,
          reversal: input.reversal,
          status: { type: 'code', value: input.status },
          booking_date: input.booking_date?.value ?? null,
          value_date: input.value_date?.value ?? null,
          account_servicer_reference: input.account_servicer_reference,
          bank_transaction_code: {
            domain: domain && {
              code: domain[0],
              family: { code: domain[1], sub_family: domain[2] },
            },
            proprietary: input.proprietary && {
              code: input.proprietary[0],
              issuer: input.proprietary[1],
            },
          },
          details: input.details.map((details) => ({
            batch:
              details.batch &&
              expect.objectContaining({
                payment_information_id: details.batch.payment_information_id,
                number_of_transactions: details.batch.number,
              }),
            transactions: details.transactions.map((transaction) =>
              expect.objectContaining(transaction.value)
            ),
          })),
          additional_information: input.additional_information,
          unread: [],
        },
      }
    })
}

let BALANCE_TYPES = ['OPBD', 'CLBD', 'PRCD', 'ITBD', 'OPAV', 'CLAV', 'FWAV', 'ITAV', 'INFO', 'XPCD']

function statement(version: Version, type: Type) {
  let names = NAMES[type]
  return fc
    .record({
      id: text(35),
      electronic_sequence: optional(digits),
      legal_sequence: optional(digits),
      created_at: dateTime,
      period: optional(fc.tuple(dateTime, dateTime)),
      copy_duplicate: optional(fc.constantFrom('CODU', 'COPY', 'DUPL')),
      account: iban,
      currency: optional(currency),
      balances: fc.array(
        fc.tuple(
          fc.constantFrom(...BALANCE_TYPES),
          amount,
          creditDebit,
          dateChoice,
          fc.array(fc.tuple(availabilityDate, amount, creditDebit), { maxLength: 2 })
        ),
        { minLength: names.balances, maxLength: 3 }
      ),
      summary: fc.boolean(),
      entries: fc.array(entry(version), { maxLength: 4 }),
      additional_information: optional(text(500)),
    })
    .map((input) => {
      let credits = input.entries.filter((entry) => entry.credit_debit === 'CRDT')
      let debits = input.entries.filter((entry) => entry.credit_debit === 'DBIT')
      let sum = (entries: typeof input.entries) =>
        entries.reduce((total, entry) => total + entry.amount.value.value, 0)
      let decimal = (thousandths: number) =>
        `${Math.trunc(thousandths / 1000)}.${`${thousandths % 1000}`.padStart(3, '0')}`
      let net = sum(credits) - sum(debits)

      return {
        input,
        xml: el(
          names.record,
          value('Id', input.id),
          input.electronic_sequence === null
            ? null
            : value('ElctrncSeqNb', input.electronic_sequence),
          input.legal_sequence === null ? null : value('LglSeqNb', input.legal_sequence),
          value('CreDtTm', input.created_at),
          input.period &&
            el('FrToDt', value('FrDtTm', input.period[0]), value('ToDtTm', input.period[1])),
          input.copy_duplicate === null ? null : value('CpyDplctInd', input.copy_duplicate),
          el(
            'Acct',
            el('Id', value('IBAN', input.account)),
            input.currency === null ? null : value('Ccy', input.currency)
          ),
          ...input.balances.map(([type, amount, creditDebit, date, availability]) =>
            el(
              'Bal',
              el('Tp', el('CdOrPrtry', value('Cd', type))),
              value('Amt', amount.xml, ` Ccy="${amount.value.currency}"`),
              value('CdtDbtInd', creditDebit),
              el('Dt', date.xml),
              ...availability.map(([date, amount, creditDebit]) =>
                el(
                  'Avlbty',
                  el('Dt', date.xml),
                  value('Amt', amount.xml, ` Ccy="${amount.value.currency}"`),
                  value('CdtDbtInd', creditDebit)
                )
              )
            )
          ),
          input.summary
            ? el(
                'TxsSummry',
                el(
                  'TtlNtries',
                  value('NbOfNtries', `${input.entries.length}`),
                  value('Sum', decimal(sum(input.entries))),
                  // TtlNetNtryAmt and CdtDbtInd up to version 03, TtlNetNtry from version 04 on
                  ...(version === '02'
                    ? [
                        value('TtlNetNtryAmt', decimal(Math.abs(net))),
                        value('CdtDbtInd', net < 0 ? 'DBIT' : 'CRDT'),
                      ]
                    : [
                        el(
                          'TtlNetNtry',
                          value('Amt', decimal(Math.abs(net))),
                          value('CdtDbtInd', net < 0 ? 'DBIT' : 'CRDT')
                        ),
                      ])
                ),
                el(
                  'TtlCdtNtries',
                  value('NbOfNtries', `${credits.length}`),
                  value('Sum', decimal(sum(credits)))
                ),
                el(
                  'TtlDbtNtries',
                  value('NbOfNtries', `${debits.length}`),
                  value('Sum', decimal(sum(debits)))
                )
              )
            : null,
          ...input.entries.map((entry) => entry.xml),
          input.additional_information === null
            ? null
            : value(names.information, input.additional_information)
        ),
        value: {
          id: input.id,
          electronic_sequence: input.electronic_sequence,
          legal_sequence: input.legal_sequence,
          created_at: input.created_at,
          period: input.period && { from: input.period[0], to: input.period[1] },
          copy_duplicate: input.copy_duplicate,
          account: expect.objectContaining({
            id: { type: 'iban', iban: input.account },
            currency: input.currency,
          }),
          balances: input.balances.map(([type, amount, credit_debit, date, availability]) => ({
            type: { code: { type: 'code', value: type }, sub_type: null },
            credit_lines: [],
            amount: amount.value,
            credit_debit,
            date: date.value,
            availability: availability.map(([date, amount, credit_debit]) => ({
              date: date.value,
              amount: amount.value,
              credit_debit,
            })),
          })),
          summary: input.summary
            ? expect.objectContaining({
                total: {
                  count: input.entries.length,
                  sum: sum(input.entries),
                  net: { amount: Math.abs(net), credit_debit: net < 0 ? 'DBIT' : 'CRDT' },
                },
                credits: { count: credits.length, sum: sum(credits) },
                debits: { count: debits.length, sum: sum(debits) },
              })
            : null,
          entries: input.entries.map((entry) => expect.objectContaining(entry.value)),
          additional_information: input.additional_information,
          // Everything the generators write is read
          unread: [],
        },
      }
    })
}

function message(version: Version, type: Type) {
  let names = NAMES[type]
  return fc
    .record({
      message_id: text(35),
      created_at: dateTime,
      records: fc.array(statement(version, type), { minLength: 1, maxLength: 3 }),
    })
    .map((input) => ({
      type,
      records: input.records,
      xml: `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:${names.message}.001.${version}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${el(
        names.root,
        el('GrpHdr', value('MsgId', input.message_id), value('CreDtTm', input.created_at)),
        ...input.records.map((statement) => statement.xml)
      )}</Document>`,
      value: {
        type,
        version: `${names.message}.001.${version}`,
        group_header: {
          message_id: input.message_id,
          created_at: input.created_at,
          recipient: null,
          pagination: null,
          additional_information: null,
        },
        [type === 'statement' ? 'statements' : 'reports']: input.records.map((statement) =>
          expect.objectContaining(statement.value)
        ),
        supplementary_data: [],
        unread: [],
      },
    }))
}

let messages = fc.oneof(
  message('02', 'statement'),
  message('08', 'statement'),
  message('02', 'report'),
  message('08', 'report')
)

it('reads everything that is in a statement, exactly once', async () => {
  await fc.assert(
    fc.property(messages, ({ xml, value }) => {
      expect(parse(xml)).toEqual(value)
    })
  )
})

it('reads several statements the same as each statement on its own', async () => {
  await fc.assert(
    fc.property(messages, (input) => {
      let together = records(input.xml)
      let separately = input.records.flatMap((statement) =>
        records(
          input.xml.replace(input.records.map((statement) => statement.xml).join(''), statement.xml)
        )
      )
      expect(together).toEqual(separately)
    })
  )
})

// Changing a digit of an amount changes the sum the summary has
it('throws when an amount no longer adds up to the summary', async () => {
  let withSummary = messages.filter((input) =>
    input.records.some(
      (statement) => statement.xml.includes('<TxsSummry>') && statement.xml.includes('<Ntry>')
    )
  )

  await fc.assert(
    fc.property(withSummary, fc.nat(), fc.integer({ min: 1, max: 9 }), (input, index, change) => {
      let amounts = [
        ...input.xml.matchAll(/<Ntry>(?:<NtryRef>[^<]*<\/NtryRef>)?<Amt Ccy="[A-Z]{3}">([\d.]+)</g),
      ].filter(
        (match) =>
          input.xml.lastIndexOf('<TxsSummry>', match.index) >
          Math.max(
            input.xml.lastIndexOf('<Stmt>', match.index),
            input.xml.lastIndexOf('<Rpt>', match.index)
          )
      )
      let match = amounts[index % amounts.length]
      let digits = [...match[1].matchAll(/\d/g)]
      let digit = digits[index % digits.length]
      // The match ends with the `<` of `</Amt>`
      let position = match.index + match[0].length - 1 - match[1].length + digit.index
      let changed = `${(Number(digit[0]) + change) % 10}`

      let broken = input.xml.slice(0, position) + changed + input.xml.slice(position + 1)
      // Only a digit that changes the amount, not a trailing zero after the decimal point
      fc.pre(
        Number(match[1]) !==
          Number(broken.slice(position - digit.index, position - digit.index + match[1].length))
      )

      expect(() => parse(broken)).toThrowError(
        /^Expected (a sum|a net amount|\d+ entries|an amount with at most 3 decimals)/
      )
    })
  )
})

it('either reads a broken file or throws an error with its position', async () => {
  await fc.assert(
    fc.property(
      messages,
      fc.nat(),
      fc.nat({ max: 3 }),
      fc.constantFrom('', '<', '>', '/', '&', '1', '.', ',', '-', 'X', ' '),
      (input, position, remove, insert) => {
        position %= input.xml.length
        let broken = input.xml.slice(0, position) + insert + input.xml.slice(position + remove)
        try {
          parse(broken)
        } catch (error) {
          expect(error).toBeInstanceOf(Error)
          expect((error as Error).message).toMatch(
            /( on line \d+, column \d+| in Document(\/[A-Za-z0-9[\]]+)*|, got .*)$/
          )
        }
      }
    )
  )
})

// What every generated statement maps to, worked out from what the generators wrote
type Generated<T extends (...args: any) => fc.Arbitrary<any>> =
  ReturnType<T> extends fc.Arbitrary<infer U> ? U : never
type GeneratedTransaction = Generated<typeof transaction>
type GeneratedEntry = Generated<typeof entry>
type GeneratedStatement = Generated<typeof statement>

// A debit of zero is 0, not -0
let signed = (creditDebit: 'CRDT' | 'DBIT', value: number) =>
  creditDebit === 'DBIT' ? 0 - value : value
let day = (date: { value: { date?: string; date_time?: string } } | null) =>
  date === null ? null : (date.value.date ?? date.value.date_time!.slice(0, 10))

function expectedAccount(written: string | null, currency: string | null = null) {
  if (written === null) return null
  return { number: written, iban: isIban(written) ? written : null, bic: null, currency }
}

function expectedCommunication(transaction: GeneratedTransaction['input']) {
  let structured = transaction.structured
  if (structured) {
    let reference = structured.reference.trim()
    if (structured.issuer === 'BBA') {
      return isStructuredCommunication(reference)
        ? { type: 'structured', scheme: 'BE', reference }
        : { type: 'unknown', value: reference }
    }
    if (structured.issuer === 'ISO' || reference.startsWith('RF')) {
      return isCreditorReference(reference)
        ? { type: 'structured', scheme: 'RF', reference }
        : { type: 'unknown', value: reference }
    }
    return { type: 'unknown', value: reference }
  }
  if (transaction.unstructured.length > 0) {
    return { type: 'unstructured', value: transaction.unstructured.join('\n') }
  }
  return null
}

function expectedParts(
  entry: GeneratedEntry,
  transaction: GeneratedTransaction | null,
  creditDebit: 'CRDT' | 'DBIT'
) {
  let input = transaction?.input ?? null
  // Money that goes out goes to the creditor, unless the entry reverses it
  let outgoing = (creditDebit === 'DBIT') !== (entry.input.reversal === true)
  let party = outgoing ? input?.creditor : input?.debtor
  let account = outgoing ? input?.creditor_account : input?.debtor_account
  let country = party?.input.country ?? null

  return {
    end_to_end_id: input?.end_to_end_id ?? null,
    mandate_id: input?.mandate_id ?? null,
    creditor_id: null,
    purpose: input?.purpose ?? null,
    category_purpose: null,
    return: entry.input.reversal ? { type: 'reversal', reason: null } : null,
    instructed_amount: null,
    counterparty: {
      name: party?.value.name ?? null,
      account: expectedAccount(account?.value.id.iban ?? null),
      address: country === null ? null : { lines: [], country },
      ultimate: null,
    },
    communication: input ? expectedCommunication(input) : null,
  }
}

function expectedTransaction(version: Version, entry: GeneratedEntry) {
  let transactions = entry.input.details.flatMap((details) => details.transactions)
  let single = transactions.length === 1 ? transactions[0] : null
  let code = {
    iso: entry.domain && {
      domain: entry.domain[0],
      family: entry.domain[1],
      subfamily: entry.domain[2],
    },
    proprietary: entry.input.proprietary && {
      issuer: entry.input.proprietary[1],
      code: entry.input.proprietary[0],
    },
  }

  let parts = transactions.length > 1 ? transactions : []
  let details: (object | null)[] = parts.map((transaction) => {
    let written = transaction.input.amount
    // Version 02 only has the amount in its amount details, in the account's currency, and
    // without a credit debit indicator
    let amount = written?.[0].value ?? null
    let creditDebit = version === '08' ? written?.[1] : entry.credit_debit
    if (amount === null || (version === '02' && amount.currency !== entry.amount.value.currency)) {
      return null
    }
    return Object.assign(expectedParts(entry, transaction, creditDebit!), {
      amount: signed(creditDebit!, amount.value),
      currency: amount.currency,
      status: 'booked',
      booking_date: day(entry.input.booking_date),
      value_date: day(entry.input.value_date),
      bank_reference: null,
      code,
      details: [],
      source: expect.objectContaining(transaction.value),
    })
  })
  // A batch with a part without an amount in the account's currency stays one transaction
  if (details.includes(null)) details = []

  return Object.assign(expectedParts(entry, single, entry.credit_debit), {
    amount: signed(entry.credit_debit, entry.amount.value.value),
    currency: entry.amount.value.currency,
    status: 'booked',
    booking_date: day(entry.input.booking_date),
    value_date: day(entry.input.value_date),
    bank_reference: entry.input.account_servicer_reference,
    code,
    details,
    source: expect.objectContaining(entry.value),
  })
}

// The opening balance and the booked entries make the closing balance, when they're all in one
// currency
function addsUp(statement: ReturnType<typeof expectedStatement>) {
  let { opening_balance: opening, closing_balance: closing, transactions } = statement
  if (opening === null || closing === null) return true
  let currencies = new Set([
    opening.currency,
    closing.currency,
    ...transactions.map((t) => t.currency),
  ])
  if (currencies.size > 1) return true
  let total = opening.amount
  for (let transaction of transactions) total += transaction.amount
  return total === closing.amount
}

function expectedStatement(version: Version, statement: GeneratedStatement) {
  let balance = (code: string) => {
    let found = statement.input.balances.find(([type]) => type === code)
    if (!found) return null
    let [, amount, creditDebit, date] = found
    return {
      amount: signed(creditDebit, amount.value.value),
      currency: amount.value.currency,
      date: day(date),
    }
  }

  let transactions = []
  for (let entry of statement.input.entries) {
    if (entry.input.status !== 'BOOK') continue
    transactions.push(expectedTransaction(version, entry))
  }

  return {
    account: expectedAccount(statement.input.account, statement.input.currency),
    sequence: statement.input.legal_sequence,
    // The date of CreDtTm, its first 10 characters
    created_at: statement.input.created_at.slice(0, 10),
    opening_balance: balance('OPBD') ?? balance('PRCD'),
    closing_balance: balance('CLBD'),
    transactions,
    source: expect.objectContaining(statement.value),
  }
}

it('maps the booked entries of every statement to transactions', async () => {
  await fc.assert(
    fc.property(
      fc
        .tuple(
          fc.constantFrom('02' as const, '08' as const),
          fc.constantFrom('statement' as const, 'report' as const)
        )
        .chain(([version, type]) =>
          message(version, type).map((message) => ({ version, message }))
        ),
      ({ version, message }) => {
        let expected = message.records.map((statement) => expectedStatement(version, statement))
        if (expected.every(addsUp)) {
          expect(toStatements(parse(message.xml))).toEqual(expected)
        } else {
          let { root, record } = NAMES[message.type]
          expect(() => toStatements(parse(message.xml))).toThrowError(
            new RegExp(
              `^Expected a closing balance of -?\\d+\\.\\d{3}, got -?\\d+\\.\\d{3} in Document/${root}/${record}\\[\\d+\\]$`
            )
          )
        }
      }
    )
  )
})

// The namespace names the message, and its root element has to be that message's
it('throws when the namespace names another message', async () => {
  await fc.assert(
    fc.property(messages, fc.constantFrom('camt.052', 'camt.053', 'camt.054'), (input, other) => {
      let expected = NAMES[input.type].message
      fc.pre(other !== expected)

      let xml = input.xml.replace(`xsd:${expected}.`, `xsd:${other}.`)
      expect(() => parse(xml)).toThrowError(
        new Error(
          `Expected a ${expected} message, got ${input.value.version.replace(expected, other)}`
        )
      )
    })
  )
})

// Every `unread` list in a result, without looking inside the elements they keep
function unreadPaths(value: unknown, paths: string[] = []) {
  if (Array.isArray(value)) {
    for (let item of value) unreadPaths(item, paths)
  } else if (typeof value === 'object' && value !== null && !('kind' in value)) {
    for (let [key, item] of Object.entries(value)) {
      if (key === 'unread') paths.push(...(item as { path: string }[]).map(({ path }) => path))
      else unreadPaths(item, paths)
    }
  }
  return paths
}

it('keeps an element it doesn’t know in exactly one unread list', async () => {
  await fc.assert(
    fc.property(messages, fc.nat(), (input, index) => {
      // After the start or end tag of any element inside BkToCstmrStmt or BkToCstmrAcctRpt
      let { root } = NAMES[input.type]
      let start = input.xml.indexOf(`<${root}>`) + `<${root}>`.length
      let end = input.xml.indexOf(`</${root}>`)
      let tags = [...input.xml.slice(start, end).matchAll(/>/g)].map(
        (match) => start + match.index + 1
      )
      let position = tags[index % tags.length]
      let extra =
        input.xml.slice(0, position) + '<Extra><Inner>1</Inner></Extra>' + input.xml.slice(position)

      let message
      try {
        message = parse(extra)
      } catch (error) {
        // Inside an element that only holds text, or a choice that then has two children
        expect((error as Error).message).toMatch(/ in Document(\/[A-Za-z0-9[\]]+)*$/)
        return
      }
      let paths = unreadPaths(message)
      expect(paths).toHaveLength(1)
      expect(paths[0]).toMatch(new RegExp(`^Document/${root}(/[A-Za-z0-9]+(\\[\\d+\\])?)*/Extra$`))
    })
  )
})

it('recognizes every statement it reads', async () => {
  await fc.assert(
    fc.property(messages, ({ xml }) => {
      expect(sniff(xml)).toBe(true)
    })
  )
})

// The generators follow the schemas: every statement they write is valid. This needs xmllint,
// which takes a few seconds, so it only runs during development.
describe.skipIf(process.env.CI)('the generators write valid statements', () => {
  it.each([
    ['02', 'statement'],
    ['08', 'statement'],
    ['02', 'report'],
    ['08', 'report'],
  ] as const)('version %s of a %s', async (version, type) => {
    let file = `${NAMES[type].message}.001.${version}.xsd`
    let schema = readFileSync(new URL(`../resources/${file}`, import.meta.url), 'utf8')
    let samples = await fc.sample(message(version, type), { numRuns: 200 })

    let result = await validateXML({
      xml: samples.map((sample, i) => ({ fileName: `${i}.xml`, contents: sample.xml })),
      schema: [{ fileName: file, contents: schema }],
    })

    expect(result.errors.map((error) => error.rawMessage)).toEqual([])
  })
})

// A camt.053.001.02 message with one statement, for the properties below
function minimal(statement: string, createdAt = '2026-12-24T10:30:00') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">${el(
    'BkToCstmrStmt',
    el('GrpHdr', value('MsgId', 'MSG-1'), value('CreDtTm', createdAt)),
    `<Stmt><Id>STMT-1</Id><CreDtTm>2026-12-24T10:30:00</CreDtTm><Acct><Id><IBAN>BE68539007547034</IBAN></Id></Acct>${statement}</Stmt>`
  )}</Document>`
}

// A whole number of thousandths as a decimal, without its sign, e.g. -12500 as "12.500"
function decimal(thousandths: number) {
  let absolute = Math.abs(thousandths)
  return `${Math.trunc(absolute / 1000)}.${`${absolute % 1000}`.padStart(3, '0')}`
}

// A balance or an entry of a signed amount, a debit when it's negative. `debitZero` writes a zero
// as a debit.
function balance(type: string, thousandths: number, { currency = 'EUR', debitZero = false } = {}) {
  return el(
    'Bal',
    el('Tp', el('CdOrPrtry', value('Cd', type))),
    value('Amt', decimal(thousandths), ` Ccy="${currency}"`),
    value('CdtDbtInd', thousandths < 0 || (thousandths === 0 && debitZero) ? 'DBIT' : 'CRDT'),
    el('Dt', value('Dt', '2026-12-24'))
  )
}
function ntry(thousandths: number, { status = 'BOOK', code = 'X', debitZero = false } = {}) {
  return el(
    'Ntry',
    value('Amt', decimal(thousandths), ' Ccy="EUR"'),
    value('CdtDbtInd', thousandths < 0 || (thousandths === 0 && debitZero) ? 'DBIT' : 'CRDT'),
    value('Sts', status),
    el('BkTxCd', el('Prtry', value('Cd', code)))
  )
}

// Days in a month of the proleptic Gregorian calendar, as xs:date has it
function daysInMonth(year: number, month: number) {
  let leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
}

// `Date.UTC` reads the years 0 to 99 as 1900 to 1999, and core allows the years 1000 to 9999
it('reads a date only when it exists, from the year 1000 on', async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 9999 }),
      fc.integer({ min: 0, max: 13 }),
      fc.integer({ min: 0, max: 32 }),
      (year, month, day) => {
        let date = `${`${year}`.padStart(4, '0')}-${`${month}`.padStart(2, '0')}-${`${day}`.padStart(2, '0')}`
        let xml = minimal(balance('OPBD', 0).replace('2026-12-24', date))

        if (
          year >= 1000 &&
          month >= 1 &&
          month <= 12 &&
          day >= 1 &&
          day <= daysInMonth(year, month)
        ) {
          expect(records(xml)[0].balances[0].date).toEqual({ type: 'date', date })
        } else {
          expect(() => parse(xml)).toThrowError(
            new Error(
              `Expected a date, got "${date}" in Document/BkToCstmrStmt/Stmt[1]/Bal[1]/Dt/Dt`
            )
          )
        }
      }
    )
  )
})

// XML Schema allows time zones from -14:00 to +14:00
it('reads a time zone up to 14 hours', async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom('+', '-'),
      fc.integer({ min: 0, max: 23 }),
      fc.integer({ min: 0, max: 59 }),
      (sign, hours, minutes) => {
        let dateTime = `2026-12-24T10:30:00${sign}${`${hours}`.padStart(2, '0')}:${`${minutes}`.padStart(2, '0')}`
        let xml = minimal(balance('OPBD', 0), dateTime)

        if (hours * 60 + minutes <= 14 * 60) {
          expect(parse(xml).group_header.created_at).toBe(dateTime)
        } else {
          expect(() => parse(xml)).toThrowError(
            new Error(
              `Expected a date and time, got "${dateTime}" in Document/BkToCstmrStmt/GrpHdr/CreDtTm`
            )
          )
        }
      }
    )
  )
})

// EntryStatus2Code, up to version 07
it('reads only BOOK, PDNG and INFO as the status of an entry up to version 07', async () => {
  let status = fc.oneof(fc.constantFrom('BOOK', 'PDNG', 'INFO'), fc.stringMatching(/^[A-Za-z]{4}$/))

  await fc.assert(
    fc.property(status, (status) => {
      let xml = minimal(balance('OPBD', 0) + ntry(1000, { status }))

      if (['BOOK', 'PDNG', 'INFO'].includes(status)) {
        expect(records(xml)[0].entries[0].status).toEqual({ type: 'code', value: status })
      } else {
        expect(() => parse(xml)).toThrowError(
          new Error(
            `Expected one of BOOK, PDNG, INFO, got "${status}" in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Sts`
          )
        )
      }
    })
  )
})

// NumberAndSumOfTransactions2: TtlNetNtryAmt is a DecimalNumber, and its CdtDbtInd is optional
it('reads a version 02 net amount with a sign or with a credit debit indicator', async () => {
  let amounts = fc.array(fc.integer({ min: -(10 ** 9), max: 10 ** 9 }), { maxLength: 5 })

  await fc.assert(
    fc.property(amounts, fc.boolean(), (amounts, signed) => {
      let net = amounts.reduce((total, amount) => total + amount, 0)
      let totals = signed
        ? value('TtlNetNtryAmt', `${net < 0 ? '-' : ''}${decimal(net)}`)
        : value('TtlNetNtryAmt', decimal(net)) + value('CdtDbtInd', net < 0 ? 'DBIT' : 'CRDT')
      let xml = minimal(
        balance('OPBD', 0) +
          el('TxsSummry', el('TtlNtries', totals)) +
          amounts.map((amount) => ntry(amount)).join('')
      )

      expect(records(xml)[0].summary?.total?.net).toEqual(
        signed
          ? { amount: net, credit_debit: null }
          : { amount: Math.abs(net), credit_debit: net < 0 ? 'DBIT' : 'CRDT' }
      )
    })
  )
})

// TotalsPerBankTransactionCode2: the entries with a bank transaction code, counted and added up
it('throws when the totals for a bank transaction code don’t match its entries', async () => {
  let codes = ['A', 'B', 'C']
  let entries = fc.array(
    fc.record({ amount: fc.integer({ min: 0, max: 10 ** 6 }), code: fc.constantFrom(...codes) }),
    { maxLength: 6 }
  )
  let off = fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, fc.integer({ min: 1, max: 3 }))

  await fc.assert(
    fc.property(
      entries,
      fc.array(fc.tuple(off, off), { minLength: 3, maxLength: 3 }),
      (entries, offsets) => {
        let groups = codes.map((code, i) => {
          let found = entries.filter((entry) => entry.code === code)
          let sum = found.reduce((total, entry) => total + entry.amount, 0)
          let [count, amount] = offsets[i]
          return el(
            'TtlNtriesPerBkTxCd',
            value('NbOfNtries', `${found.length + count}`),
            value('Sum', decimal(sum + amount)),
            el('BkTxCd', el('Prtry', value('Cd', code)))
          )
        })
        let xml = minimal(
          balance('OPBD', 0) +
            el('TxsSummry', ...groups) +
            entries.map((entry) => ntry(entry.amount, { code: entry.code })).join('')
        )

        let wrong = offsets.findIndex(([count, amount]) => count !== 0 || amount !== 0)
        if (wrong === -1) {
          expect(() => parse(xml)).not.toThrow()
        } else {
          let zone = offsets[wrong][0] !== 0 ? 'NbOfNtries' : 'Sum'
          expect(() => parse(xml)).toThrowError(
            new RegExp(
              `^Expected .+ in Document/BkToCstmrStmt/Stmt\\[1\\]/TxsSummry/TtlNtriesPerBkTxCd\\[${wrong + 1}\\]/${zone}$`
            )
          )
        }
      }
    )
  )
})

// Past 9,007,199,254,740.991 a total would be rounded, and could match a wrong summary
it('throws when the entries add up past the safe integers', async () => {
  let amount = fc.oneof(
    fc.integer({ min: Number.MAX_SAFE_INTEGER - 10 ** 6, max: Number.MAX_SAFE_INTEGER }),
    fc.integer({ min: 0, max: 10 ** 6 })
  )

  await fc.assert(
    fc.property(
      fc.array(amount, { maxLength: 3 }),
      fc.array(amount, { maxLength: 3 }),
      (credits, debits) => {
        let total = (amounts: number[]) => amounts.reduce((sum, amount) => sum + BigInt(amount), 0n)
        let net = total(credits) - total(debits)
        fc.pre(net <= BigInt(Number.MAX_SAFE_INTEGER) && -net <= BigInt(Number.MAX_SAFE_INTEGER))

        let summary = el(
          'TxsSummry',
          el(
            'TtlNtries',
            value('TtlNetNtryAmt', decimal(Number(net))),
            value('CdtDbtInd', net < 0n ? 'DBIT' : 'CRDT')
          )
        )
        let xml = minimal(
          balance('OPBD', 0) +
            summary +
            credits.map((amount) => ntry(amount)).join('') +
            debits.map((amount) => ntry(0 - amount, { debitZero: true })).join('')
        )

        let max = BigInt(Number.MAX_SAFE_INTEGER)
        if (total(credits) > max || total(debits) > max) {
          expect(() => parse(xml)).toThrowError(
            new Error(
              'Expected entries that add up to a smaller amount in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries'
            )
          )
        } else {
          expect(records(xml)[0].summary?.total?.net?.amount).toBe(Math.abs(Number(net)))
        }
      }
    )
  )
})

// An error quotes the start of the zone it couldn't read, which can be a long text with someone's
// payments
it('quotes at most 40 characters of a value it can’t read', async () => {
  let long = fc
    .array(fc.constantFrom('a', 'b', ' ', '€', '"', '💶'), { minLength: 40, maxLength: 2000 })
    .map((chars) => `x${chars.join('')}x`)

  await fc.assert(
    fc.property(long, (text) => {
      let xml = minimal(
        balance('OPBD', 0).replace('<Amt Ccy="EUR">0.000</Amt>', value('Amt', text, ' Ccy="EUR"'))
      )
      // 40 code units, as `String.prototype.slice` counts them
      let quoted = JSON.stringify(`${text.slice(0, 40)}…`)
      expect(() => parse(xml)).toThrowError(
        new Error(`Expected an amount, got ${quoted} in Document/BkToCstmrStmt/Stmt[1]/Bal[1]/Amt`)
      )
    })
  )
})

// An attribute value may contain a `>`, and an empty element can't hold the statements or reports
it('sniffs the start tags of a message, whatever their attributes', async () => {
  let attributeValue = fc
    .array(fc.constantFrom('a', '>', '/', ' ', '=', "'"), { maxLength: 8 })
    .map((chars) => chars.join(''))
  let attributes = fc
    .array(attributeValue, { maxLength: 3 })
    .map((values) => values.map((value, i) => ` a${i}="${value}"`).join(''))
  let comment = fc
    .array(fc.constantFrom('a', '>', '-', ' ', '<'), { maxLength: 8 })
    .map((chars) => chars.join(''))
    // `[15] Comment` allows no `--` inside it, and no `-` before its `-->`
    .filter((comment) => !comment.includes('--') && !comment.endsWith('-'))

  await fc.assert(
    fc.property(
      attributes,
      attributes,
      comment,
      fc.boolean(),
      fc.constantFrom('BkToCstmrStmt', 'BkToCstmrAcctRpt'),
      (first, second, comment, empty, root) => {
        let text = `<!--${comment}--><Document${first}${empty ? '/' : ''}><${root}${second}>`
        expect(sniff(text)).toBe(!empty)
      }
    )
  )
})

// The opening balance and the booked entries add up to the closing balance, as in every other
// format. Pending and informational entries don't count.
it('maps a statement only when its booked entries add up to its closing balance', async () => {
  let amount = fc.oneof(fc.constant(0), fc.integer({ min: -(10 ** 9), max: 10 ** 9 }))
  let entries = fc.array(
    fc.record({ amount, status: fc.constantFrom('BOOK', 'BOOK', 'PDNG', 'INFO') }),
    { maxLength: 5 }
  )
  let off = fc.oneof(
    { arbitrary: fc.constant(0), weight: 3 },
    fc.integer({ min: -1000, max: 1000 })
  )

  await fc.assert(
    fc.property(amount, entries, off, fc.boolean(), (opening, entries, off, debitZero) => {
      let booked = entries.filter((entry) => entry.status === 'BOOK')
      let closing = booked.reduce((total, entry) => total + entry.amount, opening) + off
      let xml = minimal(
        balance('OPBD', opening, { debitZero }) +
          balance('CLBD', closing, { debitZero }) +
          entries.map((entry) => ntry(entry.amount, { status: entry.status, debitZero })).join('')
      )

      if (off !== 0) {
        expect(() => toStatements(parse(xml))).toThrowError(
          /^Expected a closing balance of -?\d+\.\d{3}, got -?\d+\.\d{3} in Document\/BkToCstmrStmt\/Stmt\[1\]$/
        )
        return
      }

      let [statement] = toStatements(parse(xml))
      // `toEqual` tells 0 and -0 apart: a debit of zero is 0
      expect(statement.opening_balance?.amount).toEqual(opening === 0 ? 0 : opening)
      expect(statement.closing_balance?.amount).toEqual(closing === 0 ? 0 : closing)
      expect(statement.transactions.map((transaction) => transaction.amount)).toEqual(
        booked.map((entry) => (entry.amount === 0 ? 0 : entry.amount))
      )
    })
  )
})

// ISO 11649 prints a creditor reference in groups of 4, and its electronic form has no spaces
it('maps an RF reference in its print form or in lower case to its electronic form', async () => {
  let print = (reference: string) => reference.match(/.{1,4}/g)!.join(' ')

  await fc.assert(
    fc.property(
      fc.oneof(creditorReference, fc.stringMatching(/^RF[0-9]{2}[A-Z0-9]{1,21}$/)),
      fc.boolean(),
      fc.boolean(),
      (electronic, spaced, lower) => {
        let written = spaced ? print(electronic) : electronic
        if (lower) written = written.toLowerCase()
        let remittance = el(
          'NtryDtls',
          el(
            'TxDtls',
            el(
              'RmtInf',
              el(
                'Strd',
                el(
                  'CdtrRefInf',
                  el('Tp', el('CdOrPrtry', value('Cd', 'SCOR')), value('Issr', 'ISO')),
                  value('Ref', written)
                )
              )
            )
          )
        )
        let xml = minimal(
          balance('OPBD', 0) + ntry(1000).replace('</Ntry>', `${remittance}</Ntry>`)
        )

        expect(toStatements(parse(xml))[0].transactions[0].communication).toEqual(
          isCreditorReference(electronic)
            ? { type: 'structured', scheme: 'RF', reference: electronic }
            : { type: 'unknown', value: written }
        )
      }
    )
  )
})

// A path numbers an element among the elements of the same name next to it, when there are several
it('numbers the paths of unread elements by their position among the same names', async () => {
  let siblings = fc.array(fc.constantFrom('Foo', 'Bar', 'Baz'), { maxLength: 12 })

  await fc.assert(
    fc.property(siblings, (names) => {
      let xml = minimal(balance('OPBD', 0) + names.map((name) => `<${name}/>`).join(''))

      let expected = names.map((name, i) => {
        let count = names.filter((other) => other === name).length
        let position = names.slice(0, i + 1).filter((other) => other === name).length
        return `Document/BkToCstmrStmt/Stmt[1]/${name}${count > 1 ? `[${position}]` : ''}`
      })
      expect(records(xml)[0].unread.map((unread) => unread.path)).toEqual(expected)
    })
  )
})
