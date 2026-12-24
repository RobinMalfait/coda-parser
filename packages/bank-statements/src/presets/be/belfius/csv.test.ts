import { parse } from '@robinmalfait/csv-parser'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { csv } from './csv.ts'

describe('unverified: no real export has confirmed these columns yet', () => {
  it('reads an export in Windows-1252, with the filters and the balance above the header', () => {
    let file = readFileSync(new URL('./samples/belfius.csv', import.meta.url))

    let { preamble, transactions } = parse(file, csv.options)

    expect(preamble).toContainEqual(['Laatste saldo', '1.234,56 EUR'])
    expect(preamble).toContainEqual(['Datum/uur van het laatste saldo', '31/01/2026 10:00:00'])
    expect(transactions.map(({ cells, ...transaction }) => transaction)).toEqual([
      {
        line: 14,
        account: 'BE14 0631 2345 6783',
        statement: null,
        bank_reference: null,
        booking_date: '2026-01-28',
        value_date: '2026-01-27',
        amount: -8400,
        currency: 'EUR',
        balance: null,
        counterparty: { name: 'Café Zoë', account: null, bic: null, address: ['9000 Gent'] },
        description:
          'DEBITMASTERCARD-BETALING 27/01 Café Zoë Gent BE 8,40 EUR KAART NR 1234 5678 9012 3456 - Pieter Maes REF. : 0101A1A100003 VAL. 27-01',
        communication: null,
        structured_communication: null,
      },
      {
        line: 15,
        account: 'BE14 0631 2345 6783',
        statement: '00001',
        bank_reference: '12',
        booking_date: '2026-01-26',
        value_date: '2026-01-26',
        amount: 2345670,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Zonnebloem NV',
          account: 'BE62 5100 0754 7061',
          bic: 'GEBABEBB',
          address: ['Kerkstraat 1', '1000        BRUSSEL'],
        },
        description:
          'STORTING VAN BE62 5100 0754 7061 Zonnebloem NV NAAR                  BE14 0631 2345 6783 Loon januari REF. : 00354852 VAL. 26-01',
        communication: 'Loon januari',
        structured_communication: null,
      },
      {
        line: 16,
        account: 'BE14 0631 2345 6783',
        statement: '00001',
        bank_reference: '3',
        booking_date: '2026-01-05',
        value_date: '2026-01-05',
        amount: -1120000,
        currency: 'EUR',
        balance: null,
        counterparty: {
          name: 'Energie Vlaanderen',
          account: 'BE71 0961 2345 6769',
          bic: 'GKCCBEBB',
          address: null,
        },
        description:
          'OVERSCHRIJVING BELFIUS MOBILE NAAR Energie Vlaanderen +++090/9337/55493+++ REF. : 0321548986Q285 VAL. 05-01',
        communication: '+++090/9337/55493+++',
        structured_communication: null,
      },
    ])
  })
})
