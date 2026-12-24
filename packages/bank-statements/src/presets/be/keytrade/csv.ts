import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/keytrade/csv',
  bank: { name: 'Keytrade Bank', country: 'BE', bic: ['KEYTBEBB'] },
  format: 'csv',
  match: {
    headers: [
      ['Uittreksel', 'Datum', 'Valutadatum', 'Rekening', 'Omschrijving', 'Bedrag', 'Valuta'],
    ],
  },
  options: {
    delimiter: ';',
    decimal: ',',
    date: { order: 'DMY', separator: '.' },
    columns: {
      statement: 'Uittreksel',
      booking_date: 'Datum',
      value_date: 'Valutadatum',
      counterparty_account: 'Rekening',
      description: 'Omschrijving',
      amount: 'Bedrag',
      currency: 'Valuta',
    },
  },
}
