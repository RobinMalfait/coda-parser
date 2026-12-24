import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export', () => {
    let file = readFileSync(new URL('./samples/ing.csv', import.meta.url))

    let { transactions } = parse(file, csv.options)

    expect(
      transactions.map(
        ({
          account,
          bank_reference,
          booking_date,
          amount,
          counterparty,
          description,
          communication,
          cells,
        }) => ({
          account,
          bank_reference,
          booking_date,
          amount,
          counterparty: counterparty.account,
          description,
          communication,
          type: cells[8],
        })
      )
    ).toEqual([
      {
        account: 'BE35 3101 2345 6737',
        bank_reference: '3',
        booking_date: '2026-01-14',
        amount: -12400,
        counterparty: null,
        description:
          'Bancontact betaling Bakkerij De Korenaar Leuven 14/01/2026 kaart 1234 XXXX XXXX 5678',
        communication: null,
        type: 'Betaling met debetkaart',
      },
      {
        account: 'BE35 3101 2345 6737',
        bank_reference: '2',
        booking_date: '2026-01-05',
        amount: 2650000,
        counterparty: 'BE62 5100 0754 7061',
        description: 'Van Zonnebloem NV Kerkstraat 1 1000 Brussel',
        communication: 'Loon december',
        type: 'Overschrijving in euro',
      },
      {
        account: 'BE35 3101 2345 6737',
        bank_reference: '1',
        booking_date: '2026-01-02',
        amount: -1120000,
        counterparty: 'BE71 0961 2345 6769',
        description: 'Energie Vlaanderen schuldeiser BE12ZZZ0123456789 mandaat 12345',
        communication: '+++090/9337/55493+++',
        type: 'Europese domiciliëring',
      },
    ])
  })

  // Other exports have rows with a date and a text but without an amount, such as a notice that a
  // new card was sent. Whether ING Belgium writes those in its CSV export is what a real export
  // has to tell.
  it('throws on a row without an amount', () => {
    let file = [
      csv.match.headers[0].join(';'),
      'BE35 3101 2345 6737;AN JANSSENS;;4;15/01/2026;;;;;Uw nieuwe debetkaart is onderweg;',
    ].join('\n')

    expect(() => parse(file, csv.options)).toThrow('Expected a value in column "Bedrag" on line 2')
  })
})
