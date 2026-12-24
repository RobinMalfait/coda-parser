import { parse as parseMT940 } from '@robinmalfait/mt940-parser'
import { describe, expect, it } from 'vitest'
import { parse, toStatements } from './mt940.ts'

// Unverified: this follows the layout of one bunq export that was posted online, with made-up names,
// accounts and amounts. Replace it with an anonymized export once someone shares one.
let file = [
  'BUNQNL2A',
  '940',
  'BUNQNL2A',
  ':20:3f2a9c1b7d4e5a60',
  ':25:NL86BUNQ2000000001 EUR',
  ':28:00002',
  ':60F:C250101EUR1000,00',
  ':61:2502010101D223,65NMSCNONREF',
  ':86:/NAME/GOOGLE*ADS1234567890/REMI/GOOGLE*ADS1234567890 CC GOOGLE.COM, IE',
  '',
  ':61:2501020102C3541,61NTRFNONREF',
  ':86:/IBAN/DK2489000000000001/NAME/Stripe Technology Europe Ltd/REMI/Shopify B4E9I5',
  ':61:2501030103C25,5NTRFNONREF',
  ':86:/IBAN/NL58ABNA0000000001/NAME/J. Peeters e/o A. Janssens/REMI/3 roses',
  ':61:2502010105D17,64NMSCNONREF',
  ':86:/NAME/Shopify* 123456789/REMI/Shopify* 123456789 Dublin, IE',
  '17.98 USD, 1 USD = 0.98109 EUR',
  ':61:2501070107C7,86NMSCNONREF',
  ':86:/IBAN/NL59BUNQ2000000002/NAME/bunq/REMI/bunq Payday 2025-01-07 EUR',
  ':62F:C250331EUR4333,68',
  '-',
  '',
].join('\n')

describe('bunq MT940 (unverified)', () => {
  it("should be needed, because bunq's header doesn't follow the specification", () => {
    expect(() => parseMT940(file)).toThrow(
      'Expected a transaction reference number (:20:) on line 1'
    )
  })

  it('should read the account, the counterparties and the original amounts', () => {
    let [statement] = parse(file)

    expect(statement).toMatchObject({
      transaction_reference: '3f2a9c1b7d4e5a60',
      account: { number: 'NL86BUNQ2000000001', currency: 'EUR' },
      statement_number: '00002',
      opening_balance: { amount: 1000000, date: '2025-01-01', currency: 'EUR' },
      closing_balance: { amount: 4333680, date: '2025-03-31', currency: 'EUR' },
    })
    expect(
      statement.transactions.map(
        ({
          value_date,
          entry_date,
          amount,
          counterparty,
          remittance_information,
          instructed_amount,
        }) => ({
          value_date,
          entry_date,
          amount,
          counterparty,
          remittance_information,
          instructed_amount,
        })
      )
    ).toEqual([
      {
        // Card payments are booked before their value date
        value_date: '2025-02-01',
        entry_date: '2025-01-01',
        amount: -223650,
        counterparty: { name: 'GOOGLE*ADS1234567890', account: null },
        remittance_information: 'GOOGLE*ADS1234567890 CC GOOGLE.COM, IE',
        instructed_amount: null,
      },
      {
        value_date: '2025-01-02',
        entry_date: '2025-01-02',
        amount: 3541610,
        counterparty: { name: 'Stripe Technology Europe Ltd', account: 'DK2489000000000001' },
        remittance_information: 'Shopify B4E9I5',
        instructed_amount: null,
      },
      {
        value_date: '2025-01-03',
        entry_date: '2025-01-03',
        amount: 25500,
        counterparty: { name: 'J. Peeters e/o A. Janssens', account: 'NL58ABNA0000000001' },
        remittance_information: '3 roses',
        instructed_amount: null,
      },
      {
        value_date: '2025-02-01',
        entry_date: '2025-01-05',
        amount: -17640,
        counterparty: { name: 'Shopify* 123456789', account: null },
        remittance_information: 'Shopify* 123456789 Dublin, IE',
        instructed_amount: { amount: 17980, currency: 'USD', rate: 0.98109 },
      },
      {
        value_date: '2025-01-07',
        entry_date: '2025-01-07',
        amount: 7860,
        counterparty: { name: 'bunq', account: 'NL59BUNQ2000000002' },
        remittance_information: 'bunq Payday 2025-01-07 EUR',
        instructed_amount: null,
      },
    ])
  })

  it.each([
    ['another currency in the rate', '17.98 USD, 1 GBP = 0.98109 EUR'],
    ['an amount without decimals', '17. USD, 1 USD = 0.98109 EUR'],
    ['more after the rate', '17.98 USD, 1 USD = 0.98109 EUR today'],
  ])('should keep a last line with %s as remittance information', (_, line) => {
    let [{ transactions }] = parse(file.replace('17.98 USD, 1 USD = 0.98109 EUR', line))

    expect(transactions[3]).toMatchObject({
      remittance_information: `Shopify* 123456789 Dublin, IE\n${line}`,
      instructed_amount: null,
    })
  })

  it('should keep the line numbers of the file in errors', () => {
    expect(() => parse(file.replace(':62F:C250331EUR4333,68', ':62F:C250331EUR4333,67'))).toThrow(
      'Expected the closing balance to be 4333680, got 4333670 on line 20'
    )
  })

  it('should throw on an account without currency', () => {
    expect(() => parse(file.replace('NL86BUNQ2000000001 EUR', 'NL86BUNQ2000000001'))).toThrow(
      'Expected an IBAN and a currency, got "NL86BUNQ2000000001" in statement 1'
    )
  })

  it('should throw on an account with wrong check digits', () => {
    expect(() => parse(file.replace('NL86BUNQ2000000001 EUR', 'NL86BUNQ2000000002 EUR'))).toThrow(
      'Expected an IBAN and a currency, got "NL86BUNQ2000000002 EUR" in statement 1'
    )
  })

  it('should throw on an account with a currency in lowercase', () => {
    expect(() => parse(file.replace('NL86BUNQ2000000001 EUR', 'NL86BUNQ2000000001 eur'))).toThrow(
      'Expected an IBAN and a currency, got "NL86BUNQ2000000001 eur" in statement 1'
    )
  })

  it('should throw on information in another layout', () => {
    expect(() => parse(file.replace('/NAME/bunq/REMI/', '/NAAM/bunq/OMSCHRIJVING/'))).toThrow(
      'Expected /NAME/…/REMI/…, got "/IBAN/NL59BUNQ2000000002/NAAM/bunq/OMSCH…" in transaction 5 of statement 1'
    )
  })

  it('should map to the shared statements, with the counterparties and the original amounts', () => {
    let [statement] = toStatements(parse(file))

    expect(statement.account).toEqual({
      number: 'NL86BUNQ2000000001',
      iban: 'NL86BUNQ2000000001',
      bic: 'BUNQNL2A',
      currency: 'EUR',
    })
    expect(
      statement.transactions.map(({ counterparty, communication, instructed_amount }) => ({
        counterparty,
        communication,
        instructed_amount,
      }))
    ).toEqual([
      {
        counterparty: {
          name: 'GOOGLE*ADS1234567890',
          account: null,
          address: null,
          ultimate: null,
        },
        communication: { type: 'unstructured', value: 'GOOGLE*ADS1234567890 CC GOOGLE.COM, IE' },
        instructed_amount: null,
      },
      {
        counterparty: {
          name: 'Stripe Technology Europe Ltd',
          account: {
            number: 'DK2489000000000001',
            iban: 'DK2489000000000001',
            bic: null,
            currency: null,
          },
          address: null,
          ultimate: null,
        },
        communication: { type: 'unstructured', value: 'Shopify B4E9I5' },
        instructed_amount: null,
      },
      {
        counterparty: {
          name: 'J. Peeters e/o A. Janssens',
          account: {
            number: 'NL58ABNA0000000001',
            iban: 'NL58ABNA0000000001',
            bic: null,
            currency: null,
          },
          address: null,
          ultimate: null,
        },
        communication: { type: 'unstructured', value: '3 roses' },
        instructed_amount: null,
      },
      {
        counterparty: { name: 'Shopify* 123456789', account: null, address: null, ultimate: null },
        communication: { type: 'unstructured', value: 'Shopify* 123456789 Dublin, IE' },
        // A payment of 17.64 EUR, so the 17.98 USD it was in are a debit as well
        instructed_amount: { amount: -17980, currency: 'USD', rate: 0.98109 },
      },
      {
        counterparty: {
          name: 'bunq',
          account: {
            number: 'NL59BUNQ2000000002',
            iban: 'NL59BUNQ2000000002',
            bic: null,
            currency: null,
          },
          address: null,
          ultimate: null,
        },
        communication: { type: 'unstructured', value: 'bunq Payday 2025-01-07 EUR' },
        instructed_amount: null,
      },
    ])
  })

  it('should keep an original amount in the currency of the account out of the shared statements', () => {
    let [statement] = parse(
      file.replace('17.98 USD, 1 USD = 0.98109 EUR', '17.64 EUR, 1 EUR = 1.00000 EUR')
    )
    let [{ transactions }] = toStatements([statement])

    expect(statement.transactions[3].instructed_amount).toEqual({
      amount: 17640,
      currency: 'EUR',
      rate: 1,
    })
    expect(transactions[3].instructed_amount).toBe(null)
  })

  it('should throw on an original amount that is not a safe integer in thousandths', () => {
    expect(() => parse(file.replace('17.98 USD, 1 USD', '9007199254740.993 USD, 1 USD'))).toThrow(
      'Expected a smaller amount, got "9007199254740.993" in transaction 4 of statement 1'
    )
  })

  it('should read a file that starts with a byte order mark', () => {
    expect(parse(`\ufeff${file}`)).toHaveLength(1)
  })

  it('should keep a counterparty account with wrong check digits, without IBAN', () => {
    let [{ transactions }] = toStatements(
      parse(file.replace('DK2489000000000001', 'DK2489000000000002'))
    )

    expect(transactions[1].counterparty.account).toEqual({
      number: 'DK2489000000000002',
      iban: null,
      bic: null,
      currency: null,
    })
  })
})
