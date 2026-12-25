import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse, toStatements } from './index.ts'

function sample(name: string) {
  return readFileSync(new URL(`./samples/${name}`, import.meta.url), 'utf8')
}

// The statements of a camt.053 message
function statements(xml: string) {
  let message = parse(xml)
  if (message.type !== 'statement') throw new Error(`Expected a statement, got a ${message.type}`)
  return message.statements
}

let noParty = { name: null, account: null, address: null, ultimate: null }

// The amounts and texts are those of the guideline's printed statements in chapter 7
describe('maps the Febelfin examples', () => {
  let [statement] = toStatements(parse(sample('febelfin.xml')))
  let { transactions } = statement

  it('maps the statement (7.3)', () => {
    expect(statement).toMatchObject({
      account: {
        number: 'BE55442968847144',
        iban: 'BE55442968847144',
        bic: 'ABANKBEB',
        currency: 'EUR',
      },
      sequence: '130',
      created_at: '2009-05-12',
      opening_balance: { amount: 1773750, currency: 'EUR', date: '2009-04-28' },
      closing_balance: { amount: -275707770, currency: 'EUR', date: '2009-04-29' },
    })
    expect(transactions).toHaveLength(10)
  })

  it('maps a single SEPA credit transfer to its creditor (7.4.1)', () => {
    expect(transactions[0]).toEqual({
      amount: -1024030,
      currency: 'EUR',
      status: 'booked',
      booking_date: '2008-10-20',
      value_date: '2008-10-19',
      bank_reference: 'Bank Reference',
      end_to_end_id: null,
      mandate_id: null,
      creditor_id: null,
      code: {
        iso: { domain: 'PMNT', family: 'ICDT', subfamily: 'ESCT' },
        proprietary: { issuer: 'BBA', code: '0101000' },
      },
      purpose: null,
      category_purpose: null,
      return: null,
      instructed_amount: null,
      counterparty: {
        name: 'HOTEL RESERVATION',
        account: {
          number: 'DE79370400440123619900',
          iban: 'DE79370400440123619900',
          bic: 'COBADEFF370',
          currency: null,
        },
        address: null,
        ultimate: null,
      },
      communication: { type: 'unstructured', value: 'INV 2150135' },
      details: [],
      source: statements(sample('febelfin.xml'))[0].entries[0],
    })
  })

  it('maps a batch in other currencies to its parts (7.4.2)', () => {
    let batch = transactions[1]
    expect(batch).toMatchObject({ amount: -29214470, counterparty: noParty, communication: null })
    expect(batch.details.map((part) => part.amount)).toEqual([-9514530, -10893470, -8800000, -6470])
    expect(batch.details[0]).toMatchObject({
      end_to_end_id: '5100071347',
      instructed_amount: { amount: -7500000, currency: 'GBP', rate: 0.788268 },
      counterparty: {
        name: 'IBOS',
        account: { number: 'GB46RBOS16040020177405', iban: 'GB46RBOS16040020177405' },
        address: {
          lines: ['LONDON WALL BUILDIN                      EC2M5PP LONDON  GB '],
          country: null,
        },
      },
      communication: { type: 'unstructured', value: '200815' },
      details: [],
    })
    // The example's French IBAN has wrong check digits
    expect(batch.details[2].counterparty.account).toEqual({
      number: 'FR7630004008001234567890143',
      iban: null,
      bic: 'BNPAFRPP',
      currency: null,
    })
  })

  // The Belgian structured communication is the creditor reference with the issuer BBA (4.2)
  it('maps received payments with a structured communication to their debtors (7.4.7)', () => {
    expect(transactions[6].amount).toBe(61150)
    expect(transactions[6].details).toMatchObject([
      {
        amount: 41100,
        counterparty: {
          name: 'HAYETTE CHRISTOPHE',
          account: { iban: 'BE35732016954237', bic: 'CREGBEBB' },
        },
        communication: { type: 'structured', scheme: 'BE', reference: '080872301868' },
      },
      {
        amount: 18300,
        counterparty: { name: 'THIRY FRANCOISE' },
        communication: { type: 'structured', scheme: 'BE', reference: '080762671458' },
      },
      {
        amount: 1750,
        counterparty: { name: 'VAN TIELEN ROGER' },
        communication: { type: 'structured', scheme: 'BE', reference: '080862098680' },
      },
    ])
  })

  // The creditor is the account holder, with its creditor number, so the debtor who didn't pay
  // is the counterparty. The example leaves the debtor out.
  it('maps unpaid direct debits to reversals (7.4.6)', () => {
    expect(transactions[5]).toMatchObject({
      amount: -148700,
      return: { type: 'reversal', reason: null },
    })
    expect(transactions[5].details.map((part) => [part.amount, part.counterparty])).toEqual([
      [-13050, noParty],
      [-23140, noParty],
      [-37770, noParty],
      [-74740, noParty],
    ])
  })

  it('maps an unpaid SEPA direct debit with its mandate and reason (7.4.9)', () => {
    expect(transactions[8]).toMatchObject({
      amount: -4870,
      booking_date: '2010-10-08',
      value_date: '2010-10-07',
      end_to_end_id: '0000337349',
      mandate_id: '300107',
      code: { iso: { domain: 'PMNT', family: 'IDDT', subfamily: 'ESDD' } },
      return: { type: 'reversal', reason: 'MS03' },
      communication: { type: 'unstructured', value: '/INV/00900509007724' },
      details: [],
    })
  })
})

// A shortened statement of version 08, with what the Febelfin examples don't have
let VERSION_08 = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr>
      <MsgId>MSG-1</MsgId>
      <CreDtTm>2026-12-24T10:30:00+01:00</CreDtTm>
    </GrpHdr>
    <Stmt>
      <Id>STMT-1</Id>
      <ElctrncSeqNb>12</ElctrncSeqNb>
      <Acct><Id><Othr><Id>0123456789</Id></Othr></Id><Ccy>CHF</Ccy></Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>PRCD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="CHF">100.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Dt><DtTm>2026-12-23T23:59:59</DtTm></Dt>
      </Bal>
      <Ntry>
        <Amt Ccy="CHF">12.50</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><DtTm>2026-12-24T09:00:00+01:00</DtTm></BookgDt>
        <AcctSvcrRef>REF-1</AcctSvcrRef>
        <BkTxCd><Prtry><Cd>DD</Cd></Prtry></BkTxCd>
        <NtryDtls>
          <TxDtls>
            <Refs><EndToEndId>NOTPROVIDED</EndToEndId><MndtId>MANDATE-1</MndtId></Refs>
            <Amt Ccy="CHF">12.50</Amt>
            <CdtDbtInd>DBIT</CdtDbtInd>
            <AmtDtls>
              <InstdAmt>
                <Amt Ccy="USD">14.00</Amt>
                <CcyXchg><SrcCcy>USD</SrcCcy><TrgtCcy>CHF</TrgtCcy><XchgRate>0.8929</XchgRate></CcyXchg>
              </InstdAmt>
            </AmtDtls>
            <RltdPties>
              <Dbtr><Pty><Nm>Account holder</Nm></Pty></Dbtr>
              <Cdtr>
                <Pty>
                  <Nm>Utility</Nm>
                  <PstlAdr><StrtNm>Bahnhofstrasse</StrtNm><BldgNb>1</BldgNb><PstCd>8001</PstCd><TwnNm>Zürich</TwnNm><Ctry>CH</Ctry></PstlAdr>
                  <Id><PrvtId><Othr><Id>CH12ZZZ00000012345</Id><SchmeNm><Prtry>SEPA</Prtry></SchmeNm></Othr></PrvtId></Id>
                </Pty>
              </Cdtr>
              <CdtrAcct><Id><IBAN>CH93 0076 2011 6238 5295 7</IBAN></Id></CdtrAcct>
              <UltmtCdtr><Pty><Nm>Utility group</Nm></Pty></UltmtCdtr>
            </RltdPties>
            <RltdAgts><CdtrAgt><FinInstnId><BICFI>UBSWCHZH80A</BICFI></FinInstnId></CdtrAgt></RltdAgts>
            <Purp><Cd>ELEC</Cd></Purp>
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
      <Ntry>
        <Amt Ccy="CHF">20.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>ICDT</Cd><SubFmlyCd>RRTN</SubFmlyCd></Fmly></Domn></BkTxCd>
        <NtryDtls>
          <TxDtls>
            <RltdPties>
              <Dbtr><Pty><Nm>Shop</Nm></Pty></Dbtr>
              <Cdtr><Pty><Nm>Account holder</Nm></Pty></Cdtr>
            </RltdPties>
            <RmtInf><Ustrd>Returned</Ustrd><Ustrd>order 42</Ustrd></RmtInf>
            <RtrInf><Rsn><Cd>AC04</Cd></Rsn></RtrInf>
          </TxDtls>
        </NtryDtls>
      </Ntry>
      <Ntry>
        <Amt Ccy="CHF">5.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>PDNG</Cd></Sts>
        <BkTxCd><Prtry><Cd>PENDING</Cd></Prtry></BkTxCd>
      </Ntry>
      <Ntry>
        <Amt Ccy="CHF">1.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts><Prtry>BOOKED</Prtry></Sts>
        <BkTxCd><Prtry><Cd>OTHER</Cd></Prtry></BkTxCd>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`

// genkgo/camt's report has one interim balance and one pending entry
describe('maps a camt.052 report', () => {
  let message = parse(sample('genkgo/camt052.v6.xml'))
  let [statement] = toStatements(message)

  // ITBD isn't a closing balance, Swiss banks count pending entries in it
  it('maps an interim balance to neither balance', () => {
    expect(statement).toMatchObject({
      account: { number: 'CH2801234000123456789', iban: 'CH2801234000123456789' },
      sequence: '12312',
      created_at: '2007-10-18',
      opening_balance: null,
      closing_balance: null,
    })
  })

  it('maps only the booked entries', () => {
    expect(statement.transactions).toEqual([])
    expect(statement.source.entries.map((entry) => entry.status)).toEqual([
      { type: 'code', value: 'PDNG' },
    ])
  })

  // The balances are those of a statement, at the path of the report. The sample is the second
  // page of a report, which isn't checked, so here it's the first.
  it('throws when its opening and closing balances don’t add up', () => {
    let balances =
      '<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2020-04-04</Dt></Dt></Bal>' +
      '<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CHF">90.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2020-04-04</Dt></Dt></Bal>'
    let xml = sample('genkgo/camt052.v6.xml')
      .replace('<PgNb>2</PgNb>', '<PgNb>1</PgNb>')
      .replace('<Bal>', `${balances}<Bal>`)

    expect(() => toStatements(parse(xml))).toThrowError(
      new Error(
        'Expected a closing balance of 100.000, got 90.000 in Document/BkToCstmrAcctRpt/Rpt[1]'
      )
    )
  })
})

describe('maps version 08', () => {
  let [statement] = toStatements(parse(VERSION_08))

  it('maps the statement', () => {
    expect(statement).toMatchObject({
      account: { number: '0123456789', iban: null, bic: null, currency: 'CHF' },
      // The electronic sequence number is no legal sequence number
      sequence: null,
      // The date as written, not moved to UTC
      created_at: '2026-12-24',
      opening_balance: { amount: -100000, currency: 'CHF', date: '2026-12-23' },
      closing_balance: null,
    })
  })

  // Only BOOK says the entry was booked, not PDNG or a proprietary status
  it('maps only the booked entries', () => {
    expect(statement.transactions.map((transaction) => transaction.amount)).toEqual([-12500, 20000])
  })

  it('maps a direct debit to its creditor', () => {
    expect(statement.transactions[0]).toEqual({
      amount: -12500,
      currency: 'CHF',
      status: 'booked',
      booking_date: '2026-12-24',
      value_date: null,
      bank_reference: 'REF-1',
      end_to_end_id: null,
      mandate_id: 'MANDATE-1',
      creditor_id: 'CH12ZZZ00000012345',
      code: { iso: null, proprietary: { issuer: null, code: 'DD' } },
      purpose: 'ELEC',
      category_purpose: null,
      return: null,
      instructed_amount: { amount: -14000, currency: 'USD', rate: 0.8929 },
      counterparty: {
        name: 'Utility',
        account: {
          number: 'CH9300762011623852957',
          iban: 'CH9300762011623852957',
          bic: 'UBSWCHZH80A',
          currency: null,
        },
        address: { lines: ['Bahnhofstrasse 1', '8001 Zürich'], country: 'CH' },
        ultimate: 'Utility group',
      },
      communication: { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' },
      details: [],
      source: statements(VERSION_08)[0].entries[0],
    })
  })

  // The schema doesn't require the parts of a batch to have an amount
  it('keeps a batch whose parts have no amount as one transaction', () => {
    let batch = VERSION_08.replace(
      '</TxDtls>\n        </NtryDtls>',
      '</TxDtls>\n          <TxDtls><RmtInf><Ustrd>Second</Ustrd></RmtInf></TxDtls>\n        </NtryDtls>'
    )
    let [transaction] = toStatements(parse(batch))[0].transactions
    expect(transaction).toMatchObject({
      amount: -12500,
      counterparty: { name: null, account: null, address: null, ultimate: null },
      communication: null,
      details: [],
    })
    expect(transaction.source).toMatchObject({ details: [{ transactions: [{}, {}] }] })
  })

  it('maps a debit of zero to 0, not -0', () => {
    let [statement] = toStatements(
      parse(
        VERSION_08.replace('<Amt Ccy="CHF">100.00</Amt>', '<Amt Ccy="CHF">0</Amt>').replaceAll(
          '12.50',
          '0'
        )
      )
    )
    expect(Object.is(statement.opening_balance?.amount, 0)).toBe(true)
    expect(Object.is(statement.transactions[0].amount, 0)).toBe(true)
  })

  it('maps a returned payment to its debtor', () => {
    expect(statement.transactions[1]).toMatchObject({
      amount: 20000,
      return: { type: 'return', reason: 'AC04' },
      counterparty: { name: 'Shop' },
      communication: { type: 'unstructured', value: 'Returned\norder 42' },
    })
  })
})

describe('checks that the balances add up', () => {
  // -100.00 + -12.50 + 20.00 is -92.50, without the pending entry
  let closing = (amount: string, creditDebit: string, currency = 'CHF') =>
    VERSION_08.replace('<Sts><Prtry>BOOKED</Prtry></Sts>', '<Sts><Cd>INFO</Cd></Sts>').replace(
      '<Ntry>',
      `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="${currency}">${amount}</Amt><CdtDbtInd>${creditDebit}</CdtDbtInd><Dt><Dt>2026-12-24</Dt></Dt></Bal><Ntry>`
    )

  it('accepts a closing balance that the booked entries add up to', () => {
    let [statement] = toStatements(parse(closing('92.50', 'DBIT')))
    expect(statement.closing_balance).toEqual({
      amount: -92500,
      currency: 'CHF',
      date: '2026-12-24',
    })
  })

  it('throws when they don’t', () => {
    expect(() => toStatements(parse(closing('92.50', 'CRDT')))).toThrowError(
      new Error(
        'Expected a closing balance of -92.500, got 92.500 in Document/BkToCstmrStmt/Stmt[1]'
      )
    )
  })

  it.each([
    ['the closing balance is in another currency', closing('92.50', 'CRDT', 'EUR')],
    // Its status doesn't say whether it was booked
    [
      'an entry has a proprietary status',
      closing('92.50', 'CRDT').replace('<Cd>INFO</Cd>', '<Prtry>BOOKED</Prtry>'),
    ],
    // A page has only some of the entries
    [
      'the statement is one page of several',
      closing('92.50', 'CRDT').replace(
        '<Id>STMT-1</Id>',
        '<Id>STMT-1</Id><StmtPgntn><PgNb>1</PgNb><LastPgInd>false</LastPgInd></StmtPgntn>'
      ),
    ],
  ])('skips the check when %s', (_, xml) => {
    expect(() => toStatements(parse(xml))).not.toThrow()
  })
})

describe('maps communications', () => {
  function communication(issuer: string | null, reference: string) {
    let xml = VERSION_08.replace(
      '<Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry><Issr>ISO</Issr></Tp>',
      `<Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry>${issuer === null ? '' : `<Issr>${issuer}</Issr>`}</Tp>`
    ).replace('<Ref>RF18539007547034</Ref>', `<Ref>${reference}</Ref>`)
    return toStatements(parse(xml))[0].transactions[0].communication
  }

  it.each([
    ['BBA', '080872301868', { type: 'structured', scheme: 'BE', reference: '080872301868' }],
    [
      'BBA',
      '+++080/8723/01868+++',
      { type: 'structured', scheme: 'BE', reference: '080872301868' },
    ],
    // The check digits of the Belgian structured communication are wrong
    ['BBA', '080872301869', { type: 'unknown', value: '080872301869' }],
    [null, 'RF18539007547034', { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' }],
    ['ISO', 'RF19539007547034', { type: 'unknown', value: 'RF19539007547034' }],
    // ISO 11649's print form, in groups of 4
    [
      'ISO',
      'RF18 5390 0754 7034',
      { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' },
    ],
    [null, 'rf18539007547034', { type: 'structured', scheme: 'RF', reference: 'RF18539007547034' }],
    ['ISO', 'RF19 5390 0754 7034', { type: 'unknown', value: 'RF19 5390 0754 7034' }],
    ['KID', '1234567890', { type: 'structured', scheme: 'KID', reference: '1234567890' }],
    [null, 'INVOICE 12', { type: 'unknown', value: 'INVOICE 12' }],
  ])('with the issuer %s and the reference %s', (issuer, reference, expected) => {
    expect(communication(issuer, reference)).toEqual(expected)
  })
})
