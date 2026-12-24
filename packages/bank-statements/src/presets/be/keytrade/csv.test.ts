import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export', () => {
    let file = readFileSync(new URL('./samples/export.csv', import.meta.url))

    let { transactions } = parse(file, csv.options)

    expect(
      transactions.map(
        ({ statement, booking_date, value_date, amount, currency, counterparty, description }) => ({
          statement,
          booking_date,
          value_date,
          amount,
          currency,
          counterparty: counterparty.account,
          description,
        })
      )
    ).toEqual([
      {
        statement: '2026-0003',
        booking_date: '2026-01-14',
        value_date: '2026-01-14',
        amount: -12400,
        currency: 'EUR',
        counterparty: null,
        description: 'BANCONTACT BAKKERIJ DE KORENAAR LEUVEN',
      },
      {
        statement: '2026-0002',
        booking_date: '2026-01-05',
        value_date: '2026-01-05',
        amount: 2650000,
        currency: 'EUR',
        counterparty: 'BE62 5100 0754 7061',
        description: 'OVERSCHRIJVING ZONNEBLOEM NV LOON DECEMBER',
      },
      {
        statement: '2026-0001',
        booking_date: '2026-01-02',
        value_date: '2026-01-02',
        amount: -1120000,
        currency: 'EUR',
        counterparty: 'BE71 0961 2345 6769',
        description: 'DOMICILIERING ENERGIE VLAANDEREN +++090/9337/55493+++',
      },
    ])
  })
})
