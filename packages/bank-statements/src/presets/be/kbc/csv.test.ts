import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { csv } from './csv.ts'

// Checked against the header of a real export. The sample file is made up.
it('reads an export', () => {
  let file = readFileSync(
    new URL('./samples/export_BE57734001234535_20260115_0930.csv', import.meta.url)
  )

  let { transactions } = parse(file, csv.options)

  expect(transactions.map(({ cells, ...transaction }) => transaction)).toEqual([
    {
      line: 2,
      account: 'BE57734001234535',
      statement: '02026003',
      bank_reference: null,
      booking_date: '2026-01-14',
      value_date: '2026-01-14',
      amount: -12400,
      currency: 'EUR',
      balance: 3087600,
      counterparty: { name: null, account: null, bic: null, address: null },
      description: 'BETALING VIA BANCONTACT              14-01 BAKKERIJ DE KORENAAR LEUVEN',
      communication: null,
      structured_communication: null,
    },
    {
      line: 3,
      account: 'BE57734001234535',
      statement: '02026002',
      bank_reference: null,
      booking_date: '2026-01-05',
      value_date: '2026-01-05',
      amount: 2650000,
      currency: 'EUR',
      balance: 3100000,
      counterparty: {
        name: 'Zonnebloem NV',
        account: 'BE62 5100 0754 7061',
        bic: 'GEBABEBB',
        address: ['Kerkstraat 1 1000 Brussel'],
      },
      description: 'EUROPESE OVERSCHRIJVING VAN          05-01',
      communication: 'Loon december',
      structured_communication: null,
    },
    {
      line: 4,
      account: 'BE57734001234535',
      statement: '02026001',
      bank_reference: null,
      booking_date: '2026-01-02',
      value_date: '2026-01-02',
      amount: -1120000,
      currency: 'EUR',
      balance: 450000,
      counterparty: {
        name: 'Energie Vlaanderen',
        account: 'BE71 0961 2345 6769',
        bic: 'GKCCBEBB',
        address: null,
      },
      description: 'EUROPESE DOMICILIERING               02-01',
      communication: null,
      structured_communication: '+++090/9337/55493+++',
    },
  ])
})

// A real export ended every line with a carriage return alone
it('reads an export whose lines end with a carriage return', () => {
  let file = readFileSync(
    new URL('./samples/export_BE57734001234535_20260115_0930.csv', import.meta.url),
    'latin1'
  )

  expect(parse(file.replaceAll('\n', '\r'), csv.options)).toEqual(parse(file, csv.options))
})
