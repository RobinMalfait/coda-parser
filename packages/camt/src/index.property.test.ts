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
let optional = <T>(arbitrary: fc.Arbitrary<T>) => fc.option(arbitrary, { nil: null })

type Version = '02' | '08'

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

function statement(version: Version) {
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
        { minLength: 1, maxLength: 3 }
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
          'Stmt',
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
            : value('AddtlStmtInf', input.additional_information)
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

function message(version: Version) {
  return fc
    .record({
      message_id: text(35),
      created_at: dateTime,
      statements: fc.array(statement(version), { minLength: 1, maxLength: 3 }),
    })
    .map((input) => ({
      statements: input.statements,
      xml: `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.${version}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${el(
        'BkToCstmrStmt',
        el('GrpHdr', value('MsgId', input.message_id), value('CreDtTm', input.created_at)),
        ...input.statements.map((statement) => statement.xml)
      )}</Document>`,
      value: {
        version: `camt.053.001.${version}`,
        group_header: {
          message_id: input.message_id,
          created_at: input.created_at,
          recipient: null,
          pagination: null,
          additional_information: null,
        },
        statements: input.statements.map((statement) => expect.objectContaining(statement.value)),
        supplementary_data: [],
        unread: [],
      },
    }))
}

let messages = fc.oneof(message('02'), message('08'))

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
      let together = parse(input.xml).statements
      let separately = input.statements.flatMap(
        (statement) =>
          parse(
            input.xml.replace(
              input.statements.map((statement) => statement.xml).join(''),
              statement.xml
            )
          ).statements
      )
      expect(together).toEqual(separately)
    })
  )
})

// Changing a digit of an amount changes the sum the summary has
it('throws when an amount no longer adds up to the summary', async () => {
  let withSummary = messages.filter((input) =>
    input.statements.some(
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
          input.xml.lastIndexOf('<Stmt>', match.index)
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
        .constantFrom('02' as const, '08' as const)
        .chain((version) => message(version).map((message) => ({ version, message }))),
      ({ version, message }) => {
        let expected = message.statements.map((statement) => expectedStatement(version, statement))
        if (expected.every(addsUp)) {
          expect(toStatements(parse(message.xml))).toEqual(expected)
        } else {
          expect(() => toStatements(parse(message.xml))).toThrowError(
            /^Expected a closing balance of -?\d+\.\d{3}, got -?\d+\.\d{3} in Document\/BkToCstmrStmt\/Stmt\[\d+\]$/
          )
        }
      }
    )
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
      // After the start or end tag of any element inside BkToCstmrStmt
      let start = input.xml.indexOf('<BkToCstmrStmt>') + '<BkToCstmrStmt>'.length
      let end = input.xml.indexOf('</BkToCstmrStmt>')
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
      expect(paths[0]).toMatch(/^Document\/BkToCstmrStmt(\/[A-Za-z0-9]+(\[\d+\])?)*\/Extra$/)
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
  it.each(['02', '08'] as const)('camt.053.001.%s', async (version) => {
    let schema = readFileSync(
      new URL(`../resources/camt.053.001.${version}.xsd`, import.meta.url),
      'utf8'
    )
    let samples = await fc.sample(message(version), { numRuns: 200 })

    let result = await validateXML({
      xml: samples.map((sample, i) => ({ fileName: `${i}.xml`, contents: sample.xml })),
      schema: [{ fileName: `camt.053.001.${version}.xsd`, contents: schema }],
    })

    expect(result.errors.map((error) => error.rawMessage)).toEqual([])
  })
})
