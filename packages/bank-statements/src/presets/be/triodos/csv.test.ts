import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export with every field quoted', () => {
    let file = readFileSync(new URL('./samples/triodos.csv', import.meta.url))

    let { transactions } = parse(file, csv.options)

    expect(
      transactions.map(
        ({ account, booking_date, amount, balance, counterparty, description, communication }) => ({
          account,
          booking_date,
          amount,
          balance,
          counterparty,
          description,
          communication,
        })
      )
    ).toEqual([
      {
        account: 'BE23523045678991',
        booking_date: '2026-01-14',
        amount: -12400,
        balance: 3087600,
        counterparty: { name: 'Bakkerij De Korenaar', account: null, bic: null, address: null },
        description: 'Bancontact',
        communication: 'BAKKERIJ DE KORENAAR LEUVEN 14-01-2026',
      },
      {
        account: 'BE23523045678991',
        booking_date: '2026-01-05',
        amount: 2650000,
        balance: 3100000,
        counterparty: {
          name: 'Zonnebloem NV',
          account: 'BE62510007547061',
          bic: 'GEBABEBB',
          address: ['Kerkstraat 1 1000 Brussel'],
        },
        description: 'SCT',
        communication: 'Loon december',
      },
      {
        account: 'BE23523045678991',
        booking_date: '2026-01-02',
        amount: -1120000,
        balance: 450000,
        counterparty: {
          name: 'Energie Vlaanderen',
          account: 'BE71096123456769',
          bic: 'GKCCBEBB',
          address: null,
        },
        description: 'SDD',
        communication: '+++090/9337/55493+++',
      },
    ])
  })
})
