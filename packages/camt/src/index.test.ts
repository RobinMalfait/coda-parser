import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse, sniff, type Message } from './index.ts'

function sample(name: string) {
  return readFileSync(new URL(`./samples/${name}`, import.meta.url), 'utf8')
}

// The statements of a camt.053 message
function statements(xml: string) {
  let message = parse(xml)
  if (message.type !== 'statement') throw new Error(`Expected a statement, got a ${message.type}`)
  return message.statements
}

// genkgo/camt, a PHP parser, comes with what it reads from each of its samples. Those of one
// statement or report are compared here, its result for several statements leaves statements out.
describe('reads the samples of genkgo/camt the same', () => {
  let files = readdirSync(new URL('./samples/genkgo/', import.meta.url)).filter(
    (file) =>
      file.endsWith('.json') &&
      file !== 'camt053.v2.multi.statement.json' &&
      file !== 'camt052.v2.with-account-name.json'
  )

  // ISO 4217 minor units of the currencies in the samples, genkgo/camt counts in them
  const MINOR_UNITS: Record<string, number> = { EUR: 2, SEK: 2, CHF: 2, USD: 2, JPY: 0 }

  // genkgo/camt reads a date as midnight in UTC, and a time in UTC
  function instant(
    value: { type: 'date'; date: string } | { type: 'date_time'; date_time: string } | null
  ) {
    if (value === null) return null
    let date =
      value.type === 'date' ? new Date(`${value.date}T00:00:00Z`) : new Date(value.date_time)
    return date.toISOString().replace('.000Z', '+00:00')
  }

  function minorUnits(value: number, currency: string, creditDebit: 'CRDT' | 'DBIT' | null) {
    let units = Math.round(value / 10 ** (3 - MINOR_UNITS[currency]))
    return `${creditDebit === 'DBIT' ? -units : units}`
  }

  function ours(message: Message) {
    let [statement] = message.type === 'statement' ? message.statements : message.reports
    return {
      message_id: message.group_header.message_id,
      account:
        statement.account.id.type === 'iban' ? statement.account.id.iban : statement.account.id.id,
      balances: statement.balances.map((balance) => ({
        type: balance.type.code.value,
        amount: minorUnits(balance.amount.value, balance.amount.currency, balance.credit_debit),
        currency: balance.amount.currency,
        date: instant(balance.date),
      })),
      entries: statement.entries.map((entry) => {
        let [transaction] = entry.details.flatMap((details) => details.transactions)
        let parties = transaction?.related_parties
        return {
          amount: minorUnits(entry.amount.value, entry.amount.currency, entry.credit_debit),
          currency: entry.amount.currency,
          credit_debit: entry.credit_debit,
          status: entry.status.value,
          account_servicer_reference: entry.account_servicer_reference,
          booking_date: instant(entry.booking_date),
          value_date: instant(entry.value_date),
          domain: entry.bank_transaction_code.domain,
          proprietary: entry.bank_transaction_code.proprietary && {
            code: entry.bank_transaction_code.proprietary.code,
            issuer: entry.bank_transaction_code.proprietary.issuer ?? '',
          },
          end_to_end_id: transaction?.references?.end_to_end_id ?? null,
          parties: [
            parties?.ultimate_creditor ?? null,
            parties?.creditor ?? null,
            parties?.ultimate_debtor ?? null,
            parties?.debtor ?? null,
          ]
            .filter((party) => party !== null)
            .map((party) => party.name),
          creditor_reference:
            transaction?.remittance_information?.structured[0]?.creditor_reference?.reference ??
            null,
        }
      }),
    }
  }

  function theirs(json: any) {
    let [entry] = json.getEntries
    let record = entry?.getRecord
    let BALANCE_TYPES: Record<string, string[]> = {
      opening: ['OPBD', 'PRCD'],
      opening_available: ['OPAV'],
      closing: ['CLBD'],
      closing_available: ['CLAV'],
      forward_available: ['FWAV'],
      information: ['INFO'],
      interim_available: ['ITAV'],
      interim: ['ITBD'],
      expected_credit: ['XPCD'],
    }
    return {
      message_id: json.getGroupHeader.getMessageId,
      account: record?.getAccount.getIdentification,
      balances: record?.getBalances.map((balance: any) => ({
        type: expect.toBeOneOf(BALANCE_TYPES[balance.getType]),
        amount: balance.getAmount.getAmount,
        currency: balance.getAmount.getCurrency.getCode,
        date: balance.getDate[0],
      })),
      entries: json.getEntries.map((entry: any) => {
        let transaction = entry.getTransactionDetail
        return {
          amount: entry.getAmount.getAmount,
          currency: entry.getAmount.getCurrency.getCode,
          credit_debit: entry.getCreditDebitIndicator,
          status: entry.getStatus,
          account_servicer_reference: entry.getAccountServicerReference,
          booking_date: entry.getBookingDate?.[0] ?? null,
          value_date: entry.getValueDate?.[0] ?? null,
          domain: entry.getBankTransactionCode.getDomain && {
            code: entry.getBankTransactionCode.getDomain.getCode,
            family: {
              code: entry.getBankTransactionCode.getDomain.getFamily.getCode,
              sub_family: entry.getBankTransactionCode.getDomain.getFamily.getSubFamilyCode,
            },
          },
          proprietary: entry.getBankTransactionCode.getProprietary && {
            code: entry.getBankTransactionCode.getProprietary.getCode,
            issuer: entry.getBankTransactionCode.getProprietary.getIssuer,
          },
          end_to_end_id: transaction?.getReference?.getEndToEndId ?? null,
          parties: (transaction?.getRelatedParties ?? []).map(
            (party: any) => party.getRelatedPartyType.getName
          ),
          creditor_reference:
            transaction?.getRemittanceInformation?.getCreditorReferenceInformation?.getRef ?? null,
        }
      }),
    }
  }

  it.each(files)('%s', (file) => {
    let message = parse(sample(`genkgo/${file.replace('.json', '.xml')}`))
    let json = JSON.parse(sample(`genkgo/${file}`))

    let expected = theirs(json)
    let actual = ours(message)
    if (json.getEntries.length === 0) {
      expect(actual.message_id).toBe(expected.message_id)
      expect(actual.entries).toEqual([])
    } else {
      expect(actual).toEqual(expected)
    }
  })

  it('camt053.v2.multi.statement.xml', () => {
    expect(
      statements(sample('genkgo/camt053.v2.multi.statement.xml')).map((statement) => ({
        id: statement.id,
        entries: statement.entries.map((entry) => [entry.credit_debit, entry.amount]),
      }))
    ).toEqual([
      { id: '253EURNL26VAYB8060476890', entries: [['CRDT', { value: 8850, currency: 'EUR' }]] },
      { id: '254EURNL26VAYB8060476890', entries: [['DBIT', { value: 7000, currency: 'EUR' }]] },
    ])
  })

  it('camt053.v2.wrong.xml', () => {
    expect(() => parse(sample('genkgo/camt053.v2.wrong.xml'))).toThrowError(
      'Expected a Stmt in Document/BkToCstmrStmt'
    )
  })

  // The schema allows an empty BkTxCd, but its rule requires a Domn, a Prtry or both
  it('camt052.v2.with-account-name.xml', () => {
    expect(() => parse(sample('genkgo/camt052.v2.with-account-name.xml'))).toThrowError(
      'Expected a Domn or a Prtry in Document/BkToCstmrAcctRpt/Rpt[1]/Ntry[1]/BkTxCd'
    )
  })
})

describe('reads camt.052 reports', () => {
  let report = sample('genkgo/camt052.v8.xml')

  it('reads a report without balances', () => {
    let message = parse(report)
    if (message.type !== 'report') throw new Error(`Expected a report, got a ${message.type}`)

    expect(message.version).toBe('camt.052.001.08')
    expect(message.reports).toHaveLength(1)
    expect(message.reports[0]).toMatchObject({
      id: 'AAAASESS-FP-ACCR001',
      created_at: '2007-10-18T12:30:00+01:00',
      period: { from: '2007-10-18T08:00:00+01:00', to: '2007-10-18T12:30:00+01:00' },
      balances: [],
      additional_information: 'Additional Information',
      unread: [],
    })
    expect(message.reports[0].entries.map((entry) => [entry.credit_debit, entry.amount])).toEqual([
      ['DBIT', { value: 200000000, currency: 'SEK' }],
    ])
  })

  // RptPgntn and AddtlRptInf, where a statement has StmtPgntn and AddtlStmtInf
  it('reads the elements that have Rpt in their name instead of Stmt', () => {
    let message = parse(
      report
        .replace(
          '<ElctrncSeqNb>',
          '<RptPgntn><PgNb>2</PgNb><LastPgInd>false</LastPgInd></RptPgntn><ElctrncSeqNb>'
        )
        .replace('<AddtlRptInf>', '<AddtlStmtInf>Statement</AddtlStmtInf><AddtlRptInf>')
    )
    if (message.type !== 'report') throw new Error(`Expected a report, got a ${message.type}`)

    expect(message.reports[0].pagination).toEqual({ page: '2', last: false })
    expect(message.reports[0].additional_information).toBe('Additional Information')
    expect(message.reports[0].unread.map((unread) => unread.path)).toEqual([
      'Document/BkToCstmrAcctRpt/Rpt[1]/AddtlStmtInf',
    ])
  })

  // The same report as a statement, which needs a balance
  it('requires a balance only in a statement', () => {
    let statement = report
      .replaceAll('camt.052.001.08', 'camt.053.001.08')
      .replaceAll('BkToCstmrAcctRpt>', 'BkToCstmrStmt>')
      .replaceAll('Rpt>', 'Stmt>')
      .replaceAll('AddtlRptInf>', 'AddtlStmtInf>')

    expect(() => parse(statement)).toThrowError(
      new Error('Expected a Bal in Document/BkToCstmrStmt/Stmt[1]')
    )
  })

  it.each([
    [
      report.replace('camt.052.001.08', 'camt.053.001.08'),
      'Expected a camt.052 message, got camt.053.001.08',
    ],
    [
      report.replace('camt.052.001.08', 'camt.054.001.08'),
      'Expected a camt.052 message, got camt.054.001.08',
    ],
    [
      report.replaceAll('BkToCstmrAcctRpt>', 'BkToCstmrDbtCdtNtfctn>'),
      'Expected either a BkToCstmrStmt or a BkToCstmrAcctRpt in Document',
    ],
    [
      report.replace('</Document>', '<BkToCstmrStmt/></Document>'),
      'Expected either a BkToCstmrStmt or a BkToCstmrAcctRpt in Document',
    ],
    [report.replace(/<Rpt>.*<\/Rpt>/s, ''), 'Expected a Rpt in Document/BkToCstmrAcctRpt'],
  ])('throws on %#', (xml, message) => {
    expect(() => parse(xml)).toThrowError(new Error(message))
  })
})

// The examples in chapter 7 of the Febelfin guideline, with the values the guideline shows
describe('reads the Febelfin subset', () => {
  let message = parse(sample('febelfin.xml'))
  let [statement] = statements(sample('febelfin.xml'))
  let transactions = statement.entries.map((entry) =>
    entry.details.flatMap((details) => details.transactions)
  )

  it('reads the statement (7.3)', () => {
    expect(message.version).toBe('camt.053.001.02')
    expect(message.group_header).toEqual({
      message_id: 'XML-Example',
      created_at: '2009-05-12T00:00:00',
      recipient: expect.objectContaining({ name: 'Name Recipient' }),
      pagination: { page: '1', last: true },
      additional_information: null,
    })
    expect(statement).toMatchObject({
      id: 'XML-Example_2009-05-12T00:00:00',
      electronic_sequence: '128',
      legal_sequence: '130',
      period: { from: '2009-04-29T00:00:00', to: '2009-04-29T00:00:00' },
      account: {
        id: { type: 'iban', iban: 'BE55442968847144' },
        type: { type: 'proprietary', value: 'Account Type' },
        currency: 'EUR',
        owner: {
          name: 'Name Accountowner',
          id: { type: 'organisation', other: [{ id: '00462920226', scheme: null, issuer: null }] },
        },
        servicer: { bic: 'ABANKBEB' },
      },
      balances: [
        {
          type: { code: { type: 'code', value: 'OPBD' } },
          amount: { value: 1773750, currency: 'EUR' },
          credit_debit: 'CRDT',
          date: { type: 'date', date: '2009-04-28' },
        },
        { type: { code: { type: 'code', value: 'CLBD' } } },
      ],
    })
  })

  // The Belgian bank transaction code, as in CODA, is the proprietary code with the issuer BBA
  it('reads the bank transaction codes (5.2)', () => {
    expect(statement.entries.map((entry) => entry.bank_transaction_code.proprietary)).toEqual(
      [
        '0101000',
        '4101000',
        '1152000',
        '1305000',
        '0552000',
        '0503000',
        '0150000',
        '0550000',
        '0503000',
        '4101000',
      ].map((code) => ({ code, issuer: 'BBA' }))
    )
    expect(statement.entries[0].bank_transaction_code.domain).toEqual({
      code: 'PMNT',
      family: { code: 'ICDT', sub_family: 'ESCT' },
    })
  })

  it('reads a single SEPA credit transfer (7.4.1)', () => {
    expect(statement.entries[0]).toMatchObject({
      amount: { value: 1024030, currency: 'EUR' },
      credit_debit: 'DBIT',
      status: { type: 'code', value: 'BOOK' },
      booking_date: { type: 'date', date: '2008-10-20' },
      value_date: { type: 'date', date: '2008-10-19' },
      account_servicer_reference: 'Bank Reference',
    })
    expect(transactions[0]).toMatchObject([
      {
        related_parties: {
          creditor: { type: 'party', name: 'HOTEL RESERVATION' },
          creditor_account: { id: { type: 'iban', iban: 'DE79370400440123619900' } },
        },
        related_agents: { creditor_agent: { bic: 'COBADEFF370' } },
        remittance_information: { unstructured: ['INV 2150135'], structured: [] },
      },
    ])
  })

  it('reads the amounts in another currency (7.4.2)', () => {
    expect(statement.entries[1].details[0].batch).toEqual({
      message_id: null,
      payment_information_id: 'GD0819000000191',
      number_of_transactions: 4,
      total_amount: { value: 29214470, currency: 'EUR' },
      credit_debit: 'DBIT',
    })
    expect(transactions[1][0].amount_details).toMatchObject({
      instructed: { amount: { value: 7500000, currency: 'GBP' } },
      counter_value: {
        amount: { value: 9514530, currency: 'EUR' },
        currency_exchange: {
          source_currency: 'GBP',
          target_currency: 'EUR',
          unit_currency: 'EUR',
          exchange_rate: 0.788268,
        },
      },
    })
  })

  it('reads charges and taxes (7.4.3)', () => {
    expect(transactions[2][0]).toMatchObject({
      amount_details: { proprietary: [{ type: '100', amount: { value: 19210, currency: 'EUR' } }] },
      charges: {
        total: null,
        records: [
          {
            amount: { value: 2470, currency: 'EUR' },
            credit_debit: 'DBIT',
            type: { type: 'proprietary', id: '014', issuer: 'BBA' },
            tax: { id: '011', rate: 0.21, amount: { value: 520, currency: 'EUR' } },
          },
        ],
      },
      tax: {
        total: { value: 7400, currency: 'EUR' },
        records: [
          {
            type: '051',
            amount: {
              rate: 0.25,
              taxable_base: { value: 15750, currency: 'EUR' },
              total: { value: 3940, currency: 'EUR' },
            },
          },
          {
            type: '429',
            amount: { rate: null, taxable_base: null, total: { value: 3460, currency: 'EUR' } },
          },
        ],
      },
    })
  })

  // The Belgian structured communication has the issuer BBA (4.2)
  it('reads received payments with a structured creditor reference (7.4.7)', () => {
    expect(transactions[6][0]).toMatchObject({
      related_parties: { debtor: { name: 'HAYETTE CHRISTOPHE' } },
      remittance_information: {
        structured: [
          {
            creditor_reference: {
              type: { code: { type: 'code', value: 'SCOR' }, issuer: 'BBA' },
              reference: '080872301868',
            },
          },
        ],
      },
    })
  })

  it('reads a direct debit with its mandate and return reason (7.4.9)', () => {
    expect(statement.entries[8]).toMatchObject({ reversal: true, credit_debit: 'DBIT' })
    expect(transactions[8][0]).toMatchObject({
      references: { end_to_end_id: '0000337349', mandate_id: '300107' },
      related_parties: { creditor: { name: 'SACHA TOUILLE' } },
      related_dates: { acceptance: '2010-10-07T00:00:00', transaction: '2010-01-06T00:00:00' },
      return_information: { reason: { type: 'code', value: 'MS03' } },
    })
  })
})

// A shortened statement of version 08, with the elements that changed since version 02
let VERSION_08 = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr>
      <MsgId>MSG-1</MsgId>
      <CreDtTm>2026-12-24T10:30:00+01:00</CreDtTm>
    </GrpHdr>
    <Stmt>
      <Id>STMT-1</Id>
      <StmtPgntn><PgNb>1</PgNb><LastPgInd>true</LastPgInd></StmtPgntn>
      <Acct><Id><IBAN>BE68539007547034</IBAN></Id><Ccy>EUR</Ccy></Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">100.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Dt><Dt>2026-12-23</Dt></Dt>
      </Bal>
      <Ntry>
        <Amt Ccy="EUR">12.50</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><DtTm>2026-12-24T09:00:00+01:00</DtTm></BookgDt>
        <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>ICDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>
        <Chrgs>
          <TtlChrgsAndTaxAmt Ccy="EUR">0.50</TtlChrgsAndTaxAmt>
          <Rcrd><Amt Ccy="EUR">0.50</Amt><CdtDbtInd>DBIT</CdtDbtInd><Br>DEBT</Br></Rcrd>
        </Chrgs>
        <NtryDtls>
          <TxDtls>
            <Refs>
              <EndToEndId>E2E-1</EndToEndId>
              <UETR>5ab5d3c6-1f0e-4b5e-9a39-3e6b8a2f5d1c</UETR>
            </Refs>
            <Amt Ccy="EUR">12.50</Amt>
            <CdtDbtInd>DBIT</CdtDbtInd>
            <RltdPties>
              <Cdtr><Pty><Nm>Bakery</Nm><PstlAdr><TwnNm>Gent</TwnNm><Ctry>BE</Ctry></PstlAdr></Pty></Cdtr>
              <CdtrAcct><Id><IBAN>BE71096123456769</IBAN></Id></CdtrAcct>
              <UltmtCdtr><Agt><FinInstnId><BICFI>GKCCBEBB</BICFI></FinInstnId></Agt></UltmtCdtr>
            </RltdPties>
            <RmtInf>
              <Strd>
                <CdtrRefInf>
                  <Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry><Issr>ISO</Issr></Tp>
                  <Ref>RF18539007547034</Ref>
                </CdtrRefInf>
              </Strd>
            </RmtInf>
          </TxDtls>
        </NtryDtls>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`

it('reads the elements that changed in version 08', () => {
  let message = parse(VERSION_08)
  let [statement] = statements(VERSION_08)
  let [entry] = statement.entries
  let [transaction] = entry.details[0].transactions

  expect(message.version).toBe('camt.053.001.08')
  expect(statement.pagination).toEqual({ page: '1', last: true })
  expect(entry.status).toEqual({ type: 'code', value: 'BOOK' })
  expect(entry.booking_date).toEqual({ type: 'date_time', date_time: '2026-12-24T09:00:00+01:00' })
  expect(entry.charges).toEqual({
    total: { value: 500, currency: 'EUR' },
    records: [
      expect.objectContaining({
        amount: { value: 500, currency: 'EUR' },
        credit_debit: 'DBIT',
        bearer: 'DEBT',
      }),
    ],
  })
  expect(transaction).toMatchObject({
    references: { end_to_end_id: 'E2E-1', uetr: '5ab5d3c6-1f0e-4b5e-9a39-3e6b8a2f5d1c' },
    amount: { value: 12500, currency: 'EUR' },
    credit_debit: 'DBIT',
    related_parties: {
      creditor: {
        type: 'party',
        name: 'Bakery',
        postal_address: { town_name: 'Gent', country: 'BE' },
      },
      creditor_account: { id: { type: 'iban', iban: 'BE71096123456769' } },
      ultimate_creditor: { type: 'agent', bic: 'GKCCBEBB' },
    },
    remittance_information: {
      structured: [
        {
          creditor_reference: {
            type: { code: { type: 'code', value: 'SCOR' }, issuer: 'ISO' },
            reference: 'RF18539007547034',
          },
        },
      ],
    },
  })
})

// A statement of version 08 with the elements Febelfin and genkgo's samples don't have: availability,
// the technical input channel, card transactions, related remittance information, cash deposits,
// supplementary data, and a securities account and point of interaction capabilities, which stay
// unread. It validates against the XSD.
let EXTRAS = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr>
      <MsgId>MSG-1</MsgId>
      <CreDtTm>2026-12-24T10:30:00+01:00</CreDtTm>
    </GrpHdr>
    <Stmt>
      <Id>STMT-1</Id>
      <Acct><Id><IBAN>BE68539007547034</IBAN></Id></Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLAV</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">100.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Dt><Dt>2026-12-24</Dt></Dt>
        <Avlbty>
          <Dt><NbOfDays>+1</NbOfDays></Dt>
          <Amt Ccy="EUR">40.00</Amt>
          <CdtDbtInd>CRDT</CdtDbtInd>
        </Avlbty>
        <Avlbty>
          <Dt><ActlDt>2026-12-28</ActlDt></Dt>
          <Amt Ccy="EUR">60.00</Amt>
          <CdtDbtInd>CRDT</CdtDbtInd>
        </Avlbty>
      </Bal>
      <Ntry>
        <Amt Ccy="EUR">12.50</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>CCRD</Cd><SubFmlyCd>POSD</SubFmlyCd></Fmly></Domn></BkTxCd>
        <TechInptChanl><Cd>CARD</Cd></TechInptChanl>
        <CardTx>
          <Card>
            <PlainCardData><PAN>5555444433331111</PAN><XpryDt>2028-09</XpryDt></PlainCardData>
            <CardCtryCd>056</CardCtryCd>
            <CardBrnd><Id>MASTERCARD</Id></CardBrnd>
          </Card>
          <POI>
            <Id><Id>TERMINAL-7</Id><ShrtNm>Bakery</ShrtNm></Id>
            <Cpblties><PrtLineWidth>40</PrtLineWidth></Cpblties>
          </POI>
          <AggtdNtry>
            <SeqNbRg><FrstTx>1</FrstTx><LastTx>3</LastTx></SeqNbRg>
            <TxDtRg><Dt><FrDt>2026-12-23</FrDt><ToDt>2026-12-24</ToDt></Dt></TxDtRg>
          </AggtdNtry>
        </CardTx>
        <NtryDtls>
          <TxDtls>
            <Amt Ccy="EUR">12.50</Amt>
            <CdtDbtInd>DBIT</CdtDbtInd>
            <RltdRmtInf>
              <RmtId>REMITTANCE-1</RmtId>
              <RmtLctnDtls><Mtd>EMAL</Mtd><ElctrncAdr>invoices@example.com</ElctrncAdr></RmtLctnDtls>
              <RmtLctnDtls>
                <Mtd>POST</Mtd>
                <PstlAdr><Nm>Bakery</Nm><Adr><TwnNm>Gent</TwnNm><Ctry>BE</Ctry></Adr></PstlAdr>
              </RmtLctnDtls>
            </RltdRmtInf>
            <SfkpgAcct><Id>SECURITIES-1</Id></SfkpgAcct>
            <CshDpst>
              <NoteDnmtn Ccy="EUR">5.00</NoteDnmtn>
              <NbOfNotes>2</NbOfNotes>
              <Amt Ccy="EUR">10.00</Amt>
            </CshDpst>
            <CardTx>
              <Tx>
                <Indv>
                  <SaleRefNb>SALE-9</SaleRefNb>
                  <TxId><TxDtTm>2026-12-24T09:00:00</TxDtTm><TxRef>TX-9</TxRef></TxId>
                </Indv>
              </Tx>
            </CardTx>
            <SplmtryData>
              <PlcAndNm>/Document/Extra</PlcAndNm>
              <Envlp><Extra xmlns="urn:example">Kept as it is</Extra></Envlp>
            </SplmtryData>
          </TxDtls>
        </NtryDtls>
      </Ntry>
    </Stmt>
    <SplmtryData>
      <Envlp><Note xmlns="urn:example">For the whole message</Note></Envlp>
    </SplmtryData>
  </BkToCstmrStmt>
</Document>`

describe('reads the elements other samples leave out', () => {
  let message = parse(EXTRAS)
  let [statement] = statements(EXTRAS)
  let [entry] = statement.entries
  let [transaction] = entry.details[0].transactions

  it('reads the availability of a balance', () => {
    expect(statement.balances[0].availability).toEqual([
      {
        date: { type: 'days', days: 1 },
        amount: { value: 40000, currency: 'EUR' },
        credit_debit: 'CRDT',
      },
      {
        date: { type: 'date', date: '2026-12-28' },
        amount: { value: 60000, currency: 'EUR' },
        credit_debit: 'CRDT',
      },
    ])
  })

  it('reads a card entry', () => {
    expect(entry.technical_input_channel).toEqual({ type: 'code', value: 'CARD' })
    expect(entry.card_transaction).toMatchObject({
      card: {
        plain: { pan: '5555444433331111', expiry: '2028-09', effective: null },
        country: '056',
        brand: { id: 'MASTERCARD', scheme: null, issuer: null },
      },
      point_of_interaction: { id: { id: 'TERMINAL-7', short_name: 'Bakery' } },
      aggregated_entry: {
        type: 'aggregated',
        sequence_number_range: { first: '1', last: '3' },
        transaction_dates: { type: 'date', from: '2026-12-23', to: '2026-12-24' },
      },
    })
    expect(transaction.card_transaction?.transaction).toMatchObject({
      type: 'individual',
      sale_reference_number: 'SALE-9',
      transaction_id: { date_time: '2026-12-24T09:00:00', reference: 'TX-9' },
    })
  })

  it('reads where the remittance information is', () => {
    expect(transaction.related_remittance_information).toMatchObject([
      {
        id: 'REMITTANCE-1',
        locations: [
          { method: 'EMAL', electronic_address: 'invoices@example.com', postal_address: null },
          {
            method: 'POST',
            electronic_address: null,
            postal_address: { name: 'Bakery', address: { town_name: 'Gent', country: 'BE' } },
          },
        ],
      },
    ])
  })

  it('reads version 02 remittance locations as one location', () => {
    let [v02] = statements(
      sample('febelfin.xml').replace(
        '<RmtInf>',
        '<RltdRmtInf><RmtId>R-1</RmtId><RmtLctnMtd>URID</RmtLctnMtd><RmtLctnElctrncAdr>https://example.com/r1</RmtLctnElctrncAdr></RltdRmtInf><RmtInf>'
      )
    )
    expect(v02.entries[0].details[0].transactions[0].related_remittance_information).toEqual([
      {
        id: 'R-1',
        locations: [
          { method: 'URID', electronic_address: 'https://example.com/r1', postal_address: null },
        ],
      },
    ])
  })

  it('reads cash deposits', () => {
    expect(transaction.cash_deposits).toEqual([
      {
        note_denomination: { value: 5000, currency: 'EUR' },
        number_of_notes: '2',
        amount: { value: 10000, currency: 'EUR' },
      },
    ])
  })

  // Its envelope may hold any XML, so it stays an element
  it('keeps supplementary data as it is', () => {
    expect(transaction.supplementary_data).toMatchObject([
      {
        place_and_name: '/Document/Extra',
        envelope: {
          kind: 'element',
          name: 'Envlp',
          nodes: [{ name: 'Extra', namespace: 'urn:example' }],
        },
      },
    ])
    expect(message.supplementary_data).toMatchObject([
      { place_and_name: null, envelope: { nodes: [{ name: 'Note' }] } },
    ])
  })

  it('keeps the elements it skips in the record they are in', () => {
    expect(message.unread).toEqual([])
    expect(statement.unread).toEqual([])
    expect(entry.unread).toMatchObject([
      {
        path: 'Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/CardTx/POI/Cpblties',
        element: { name: 'Cpblties', nodes: [{ name: 'PrtLineWidth' }] },
      },
    ])
    expect(transaction.unread).toMatchObject([
      {
        path: 'Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/NtryDtls[1]/TxDtls[1]/SfkpgAcct',
        element: { name: 'SfkpgAcct' },
      },
    ])
  })
})

it('numbers unread elements of the same name by their position', () => {
  let [statement] = statements(
    VERSION_08.replace('<Ntry>', '<Foo/><Bar><Foo/></Bar><Foo><Baz/></Foo><Ntry>')
  )
  expect(statement.unread.map((unread) => unread.path)).toEqual([
    'Document/BkToCstmrStmt/Stmt[1]/Foo[1]',
    'Document/BkToCstmrStmt/Stmt[1]/Bar',
    'Document/BkToCstmrStmt/Stmt[1]/Foo[2]',
  ])
})

// Each unread element counted its siblings again for its path: 40,000 of them took 14 seconds
it('reads 40,000 unknown elements side by side in linear time', () => {
  let xml = VERSION_08.replace('<Ntry>', `${'<Foo/>'.repeat(40_000)}<Ntry>`)

  let start = performance.now()
  let [statement] = statements(xml)
  expect(performance.now() - start).toBeLessThan(500)
  expect(statement.unread).toHaveLength(40_000)
  expect(statement.unread[39_999].path).toBe('Document/BkToCstmrStmt/Stmt[1]/Foo[40000]')
})

it('reads a statement the same with a prefix or without a namespace', () => {
  let prefixed = VERSION_08.replace(/<(\/?)([A-Za-z]+)/g, '<$1camt:$2').replace(
    'xmlns="',
    'xmlns:camt="'
  )
  let withoutNamespace = VERSION_08.replace(/ xmlns="[^"]*"/, '')

  let expected = parse(VERSION_08)
  expect(parse(prefixed)).toEqual(expected)
  expected.version = null
  expect(parse(withoutNamespace)).toEqual(expected)
})

describe('throws with the element', () => {
  it.each([
    [
      ['<Amt Ccy="EUR">12.50</Amt>', '<Amt Ccy="EUR">12,50</Amt>'],
      'Expected an amount, got "12,50" in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Amt',
    ],
    [
      ['<Amt Ccy="EUR">12.50</Amt>', '<Amt Ccy="EUR">12.5001</Amt>'],
      'Expected an amount with at most 3 decimals, got "12.5001" in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Amt',
    ],
    [
      ['<Amt Ccy="EUR">12.50</Amt>', '<Amt>12.50</Amt>'],
      'Expected a Ccy attribute in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Amt',
    ],
    [
      ['<CdtDbtInd>DBIT</CdtDbtInd>', '<CdtDbtInd>DEBIT</CdtDbtInd>'],
      'Expected one of CRDT, DBIT, got "DEBIT" in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/CdtDbtInd',
    ],
    [
      ['<Dt>2026-12-23</Dt>', '<Dt>2026-02-30</Dt>'],
      'Expected a date, got "2026-02-30" in Document/BkToCstmrStmt/Stmt[1]/Bal[1]/Dt/Dt',
    ],
    [
      ['<IBAN>BE68539007547034</IBAN>', ''],
      'Expected either an IBAN or an Othr in Document/BkToCstmrStmt/Stmt[1]/Acct/Id',
    ],
    [['<Sts><Cd>BOOK</Cd></Sts>', ''], 'Expected Sts in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]'],
    [
      ['<MsgId>MSG-1</MsgId>', '<MsgId>MSG-1</MsgId><MsgId>MSG-2</MsgId>'],
      'Expected one MsgId in Document/BkToCstmrStmt/GrpHdr',
    ],
    [['camt.053.001.08', 'camt.052.001.08'], 'Expected a camt.053 message, got camt.052.001.08'],

    // `Date.UTC` reads the years 0 to 99 as 1900 to 1999, and xs:date has no year 0
    [
      ['<Dt>2026-12-23</Dt>', '<Dt>0004-02-29</Dt>'],
      'Expected a date, got "0004-02-29" in Document/BkToCstmrStmt/Stmt[1]/Bal[1]/Dt/Dt',
    ],
    [
      ['2026-12-24T10:30:00+01:00', '0000-12-24T10:30:00+01:00'],
      'Expected a date and time, got "0000-12-24T10:30:00+01:00" in Document/BkToCstmrStmt/GrpHdr/CreDtTm',
    ],
    // XML Schema allows time zones from -14:00 to +14:00
    [
      ['2026-12-24T10:30:00+01:00', '2026-12-24T10:30:00+14:30'],
      'Expected a date and time, got "2026-12-24T10:30:00+14:30" in Document/BkToCstmrStmt/GrpHdr/CreDtTm',
    ],
    // EntryStatus2Code, up to version 07
    [
      ['<Sts><Cd>BOOK</Cd></Sts>', '<Sts>BOOk</Sts>'],
      'Expected one of BOOK, PDNG, INFO, got "BOOk" in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Sts',
    ],
    [
      ['<Br>DEBT</Br>', '<Br>DEBT</Br><Tp><Cd>BRKF</Cd><Prtry><Id>FEE</Id></Prtry></Tp>'],
      'Expected either a Cd or a Prtry in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Chrgs[1]/Rcrd[1]/Tp',
    ],
    [
      [
        '</Chrgs>',
        '</Chrgs><Intrst><Rcrd><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Rate><Tp><Pctg>1.5</Pctg><Othr>Fixed</Othr></Tp></Rate></Rcrd></Intrst>',
      ],
      'Expected either a Pctg or an Othr in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Intrst[1]/Rcrd[1]/Rate[1]/Tp',
    ],
  ])('%j', ([search, replace], message) => {
    expect(() => parse(VERSION_08.replace(search, replace))).toThrowError(new Error(message))
  })

  // Only the start of the zone, which can be a long text with someone's payments
  it('with the start of a long value', () => {
    let xml = VERSION_08.replace('12.50</Amt>', `12.50 ${'for rent '.repeat(1000)}</Amt>`)
    expect(() => parse(xml)).toThrowError(
      new Error(
        'Expected an amount, got "12.50 for rent for rent for rent for ren…" in Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/Amt'
      )
    )
  })

  it('in the XML', () => {
    expect(() => parse(VERSION_08.replace('</Ntry>', '</Entry>'))).toThrowError(
      'Expected </Ntry>, got </Entry> on line 51, column 7'
    )
  })
})

// The bank transaction code of the entry in VERSION_08
const ESCT =
  '<BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>ICDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>'

describe('checks the summary', () => {
  let summary = (totals: string) =>
    VERSION_08.replace('<Ntry>', `<TxsSummry>${totals}</TxsSummry><Ntry>`)

  it('accepts a summary that matches the entries', () => {
    let [statement] = statements(
      summary(
        '<TtlNtries><NbOfNtries>1</NbOfNtries><Sum>12.50</Sum><TtlNetNtry><Amt>12.5</Amt><CdtDbtInd>DBIT</CdtDbtInd></TtlNetNtry></TtlNtries><TtlDbtNtries><NbOfNtries>1</NbOfNtries><Sum>12.50</Sum></TtlDbtNtries>'
      )
    )
    expect(statement.summary?.total).toEqual({
      count: 1,
      sum: 12500,
      net: { amount: 12500, credit_debit: 'DBIT' },
    })
  })

  it.each([
    [
      '<TtlNtries><NbOfNtries>2</NbOfNtries></TtlNtries>',
      'Expected 1 entries, got 2 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries/NbOfNtries',
    ],
    [
      '<TtlNtries><Sum>12.51</Sum></TtlNtries>',
      'Expected a sum of 12.500, got 12.510 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries/Sum',
    ],
    [
      '<TtlNtries><TtlNetNtry><Amt>12.50</Amt><CdtDbtInd>CRDT</CdtDbtInd></TtlNetNtry></TtlNtries>',
      'Expected a net amount of -12.500, got 12.500 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries',
    ],
    [
      '<TtlCdtNtries><NbOfNtries>1</NbOfNtries></TtlCdtNtries>',
      'Expected 0 entries, got 1 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlCdtNtries/NbOfNtries',
    ],
    [
      '<TtlNtries><TtlNetNtryAmt>12.50</TtlNetNtryAmt></TtlNtries>',
      'Expected a net amount of -12.500, got 12.500 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries',
    ],
    [
      '<TtlNtries><TtlNetNtryAmt>-12.50</TtlNetNtryAmt><CdtDbtInd>DBIT</CdtDbtInd></TtlNtries>',
      'Expected an amount, got "-12.50" in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries/TtlNetNtryAmt',
    ],
    [
      `<TtlNtriesPerBkTxCd><NbOfNtries>2</NbOfNtries>${ESCT}</TtlNtriesPerBkTxCd>`,
      'Expected 1 entries, got 2 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtriesPerBkTxCd[1]/NbOfNtries',
    ],
    [
      `<TtlNtriesPerBkTxCd><NbOfNtries>1</NbOfNtries>${ESCT}</TtlNtriesPerBkTxCd><TtlNtriesPerBkTxCd><Sum>1.00</Sum><BkTxCd><Prtry><Cd>01-50-000</Cd></Prtry></BkTxCd></TtlNtriesPerBkTxCd>`,
      'Expected a sum of 0.000, got 1.000 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtriesPerBkTxCd[2]/Sum',
    ],
    [
      `<TtlNtriesPerBkTxCd><DbtNtries><Sum>12.49</Sum></DbtNtries>${ESCT}</TtlNtriesPerBkTxCd>`,
      'Expected a sum of 12.500, got 12.490 in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtriesPerBkTxCd[1]/DbtNtries/Sum',
    ],
  ])('%s', (totals, message) => {
    expect(() => parse(summary(totals))).toThrowError(new Error(message))
  })

  // Version 02 writes the net amount with a sign when it has no credit debit indicator
  it('accepts a negative net amount without a credit debit indicator', () => {
    let [statement] = statements(
      summary('<TtlNtries><TtlNetNtryAmt>-12.50</TtlNetNtryAmt></TtlNtries>')
    )
    expect(statement.summary?.total?.net).toEqual({
      amount: -12500,
      credit_debit: null,
    })
  })

  // A forecast counts entries that aren't in the statement, and a date doesn't say which one
  it("doesn't check forecasts and totals for a date", () => {
    expect(() =>
      parse(
        summary(
          `<TtlNtriesPerBkTxCd><NbOfNtries>9</NbOfNtries><FcstInd>true</FcstInd>${ESCT}</TtlNtriesPerBkTxCd><TtlNtriesPerBkTxCd><NbOfNtries>9</NbOfNtries>${ESCT}<Dt><Dt>2026-12-24</Dt></Dt></TtlNtriesPerBkTxCd>`
        )
      )
    ).not.toThrow()
  })

  // Past 9,007,199,254,740.991 the credits round to 9,007,199,254,740.992, so the net amount of
  // 0.001 matched although it is 0.002
  it('throws when the entries add up past the safe integers', () => {
    let entry = (amount: string, creditDebit: string) =>
      `<Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${creditDebit}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>${ESCT}</Ntry>`
    let entries =
      entry('9007199254740.991', 'CRDT') +
      entry('0.002', 'CRDT') +
      entry('9007199254740.991', 'DBIT')
    let xml = VERSION_08.replace(
      /<Ntry>[\s\S]*<\/Ntry>/,
      `<TxsSummry><TtlNtries><TtlNetNtry><Amt>0.001</Amt><CdtDbtInd>CRDT</CdtDbtInd></TtlNetNtry></TtlNtries></TxsSummry>${entries}`
    )

    expect(() => parse(xml)).toThrowError(
      'Expected entries that add up to a smaller amount in Document/BkToCstmrStmt/Stmt[1]/TxsSummry/TtlNtries'
    )
  })
})

describe('sniff', () => {
  let samples = readdirSync(new URL('./samples/genkgo/', import.meta.url))
    .filter((file) => file.endsWith('.xml'))
    .map((file) => `genkgo/${file}`)
    .concat('febelfin.xml')

  it.each(samples)('recognizes %s', (file) => {
    expect(sniff(sample(file))).toBe(true)
  })

  it.each([
    ['version 08', VERSION_08],
    [
      'a prefix',
      VERSION_08.replace(/<(\/?)([A-Za-z]+)/g, '<$1camt:$2').replace('xmlns="', 'xmlns:camt="'),
    ],
    ['no namespace', VERSION_08.replace(/ xmlns="[^"]*"/, '')],
    ['no XML declaration', VERSION_08.replace(/^<\?xml[^>]*\?>\s*/, '')],
    ['a byte order mark', `\uFEFF${VERSION_08}`],
    [
      'a comment and a processing instruction',
      VERSION_08.replace('?>', '?>\n<!-- <Other> -->\n<?app x?>'),
    ],
    ['a > in an attribute', VERSION_08.replace('<Document', `<Document a="1 > 0" b='>'`)],
  ])('recognizes a statement with %s', (_, xml) => {
    expect(sniff(xml)).toBe(true)
  })

  it('recognizes a camt.052 report', () => {
    expect(sniff(VERSION_08.replaceAll('BkToCstmrStmt', 'BkToCstmrAcctRpt'))).toBe(true)
  })

  let coda = readdirSync(new URL('../../coda/src/samples/', import.meta.url)).map((file) =>
    readFileSync(new URL(`../../coda/src/samples/${file}`, import.meta.url), 'utf8')
  )

  it.each([
    ['a camt.054 notification', VERSION_08.replaceAll('BkToCstmrStmt', 'BkToCstmrDbtCdtNtfctn')],
    ['another root element', VERSION_08.replaceAll('Document', 'Envelope')],
    ['a document type declaration', VERSION_08.replace('?>', '?>\n<!DOCTYPE Document>')],
    ['text in front', `Statement\n${VERSION_08}`],
    ['the elements after 4 KB', VERSION_08.replace('?>', `?>\n<!--${' '.repeat(4096)}-->`)],
    ['an unclosed comment', VERSION_08.replace('?>', '?>\n<!-->')],
    ['an empty Document', '<Document/><BkToCstmrStmt>'],
    ['an empty BkToCstmrStmt', '<Document><BkToCstmrStmt/>'],
    ['an empty BkToCstmrAcctRpt', '<Document><BkToCstmrAcctRpt/>'],
    ['an MT940 file', ':20:STARTUMSE\n:25:BE68539007547034\n:28C:1/1\n:60F:C261223EUR100,00\n'],
    ['a CSV file', 'Datum;Bedrag;Omschrijving\n24/12/2026;-12,50;<Document><BkToCstmrStmt>\n'],
    ['nothing', ''],
  ])("doesn't recognize %s", (_, text) => {
    expect(sniff(text)).toBe(false)
  })

  it.each(coda.map((text, i) => [`sample${i + 1}`, text]))('rejects the CODA %s', (_, text) => {
    expect(sniff(text)).toBe(false)
  })
})
