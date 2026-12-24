import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export with a decimal point', () => {
    let file = readFileSync(new URL('./samples/crelan.csv', import.meta.url))

    let { transactions } = parse(file, csv.options)

    expect(
      transactions.map(
        ({
          booking_date,
          amount,
          balance,
          currency,
          counterparty,
          description,
          communication,
          cells,
        }) => ({
          booking_date,
          amount,
          balance,
          currency,
          counterparty: [counterparty.name, counterparty.account],
          description,
          communication,
          orderer: cells[8],
        })
      )
    ).toEqual([
      {
        booking_date: '2026-01-14',
        amount: -12400,
        balance: 3087600,
        currency: 'EUR',
        counterparty: ['BOULANGERIE DU PARC NAMUR', null],
        description: 'Paiement Bancontact',
        communication: 'BOULANGERIE DU PARC 14-01-2026 08:12 NAMUR 4871 04XX XXXX 1234',
        orderer: 'BE33 8501 2345 6746',
      },
      {
        booking_date: '2026-01-05',
        amount: 2650000,
        balance: 3100000,
        currency: 'EUR',
        counterparty: ['Zonnebloem NV', 'BE62 5100 0754 7061'],
        description: 'Virement européen reçu',
        communication: 'Salaire décembre',
        orderer: 'BE33 8501 2345 6746',
      },
      {
        booking_date: '2026-01-02',
        amount: -1120000,
        balance: 450000,
        currency: 'EUR',
        counterparty: ['Energie Wallonie', 'BE71 0961 2345 6769'],
        description: 'Domiciliation européenne',
        communication: '+++090/9337/55493+++',
        orderer: 'BE33 8501 2345 6746',
      },
    ])
  })
})
