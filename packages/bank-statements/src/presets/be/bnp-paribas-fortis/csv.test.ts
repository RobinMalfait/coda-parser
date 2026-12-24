import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export', () => {
    let file = readFileSync(new URL('./samples/CSV_2026-01-15-09.30.csv', import.meta.url))

    let { transactions } = parse(file, csv.options)

    expect(transactions.map(({ cells, ...transaction }) => transaction)).toEqual([
      {
        line: 2,
        account: 'BE77001456789042',
        statement: null,
        bank_reference: '2026-0003',
        booking_date: '2026-01-14',
        value_date: '2026-01-14',
        amount: -12400,
        currency: 'EUR',
        balance: null,
        counterparty: { name: null, account: null, bic: null, address: null },
        description:
          'BETALING MET DEBETKAART NUMMER 4871 04XX XXXX 1234 BAKKERIJ DE KORENAAR LEUVEN 14/01/2026',
        communication: null,
        structured_communication: null,
      },
      {
        line: 3,
        account: 'BE77001456789042',
        statement: null,
        bank_reference: '2026-0002',
        booking_date: '2026-01-05',
        value_date: '2026-01-05',
        amount: 2650000,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Zonnebloem NV',
          account: 'BE62510007547061',
          bic: null,
          address: null,
        },
        description: 'EUROPESE OVERSCHRIJVING VAN BE62 5100 0754 7061 ZONNEBLOEM NV LOON DECEMBER',
        communication: 'Loon december',
        structured_communication: null,
      },
      {
        line: 4,
        account: 'BE77001456789042',
        statement: null,
        bank_reference: '2026-0001',
        booking_date: '2026-01-02',
        value_date: '2026-01-02',
        amount: -1120000,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Energie Vlaanderen',
          account: 'BE71096123456769',
          bic: null,
          address: null,
        },
        description: 'EUROPESE DOMICILIERING ENERGIE VLAANDEREN MEDEDELING +++090/9337/55493+++',
        communication: '+++090/9337/55493+++',
        structured_communication: null,
      },
    ])
    // Status and the reason a payment was refused stay in the cells
    expect(transactions.map((transaction) => transaction.cells[11])).toEqual([
      'Geaccepteerd',
      'Geaccepteerd',
      'Geaccepteerd',
    ])
  })
})
