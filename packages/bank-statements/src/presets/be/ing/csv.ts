import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/ing/csv',
  bank: { name: 'ING Belgium', country: 'BE', bic: ['BBRUBEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Rekeningnummer',
        'Naam van de rekening',
        'Rekening tegenpartij',
        'Omzetnummer',
        'Boekingsdatum',
        'Valutadatum',
        'Bedrag',
        'Munteenheid',
        'Omschrijving',
        'Detail van de omzet',
        'Bericht',
      ],
    ],
  },
  options: {
    delimiter: ';',
    decimal: ',',
    date: { order: 'DMY', separator: '/' },
    columns: {
      account: 'Rekeningnummer',
      counterparty_account: 'Rekening tegenpartij',
      bank_reference: 'Omzetnummer',
      booking_date: 'Boekingsdatum',
      value_date: 'Valutadatum',
      amount: 'Bedrag',
      currency: 'Munteenheid',
      description: 'Detail van de omzet',
      communication: 'Bericht',
    },
  },
}
