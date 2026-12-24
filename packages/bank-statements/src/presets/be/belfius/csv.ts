import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/belfius/csv',
  bank: { name: 'Belfius', country: 'BE', bic: ['GKCCBEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Rekening',
        'Boekingsdatum',
        'Rekeninguittrekselnummer',
        'Transactienummer',
        'Rekening tegenpartij',
        'Naam tegenpartij bevat',
        'Straat en nummer',
        'Postcode en gemeente',
        'Transactie',
        'Valutadatum',
        'Bedrag',
        'Devies',
        'BIC',
        'Landcode',
        'Mededelingen',
      ],
    ],
  },
  options: {
    delimiter: ';',
    decimal: ',',
    date: { order: 'DMY', separator: '/' },
    columns: {
      account: 'Rekening',
      booking_date: 'Boekingsdatum',
      statement: 'Rekeninguittrekselnummer',
      bank_reference: 'Transactienummer',
      counterparty_account: 'Rekening tegenpartij',
      counterparty_name: 'Naam tegenpartij bevat',
      counterparty_address: ['Straat en nummer', 'Postcode en gemeente'],
      description: 'Transactie',
      value_date: 'Valutadatum',
      amount: 'Bedrag',
      currency: 'Devies',
      counterparty_bic: 'BIC',
      communication: 'Mededelingen',
    },
  },
}
