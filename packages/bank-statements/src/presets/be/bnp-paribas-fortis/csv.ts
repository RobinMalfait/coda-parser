import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/bnp-paribas-fortis/csv',
  bank: { name: 'BNP Paribas Fortis', country: 'BE', bic: ['GEBABEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Volgnummer',
        'Uitvoeringsdatum',
        'Valutadatum',
        'Bedrag',
        'Valuta rekening',
        'Rekeningnummer',
        'Type verrichting',
        'Tegenpartij',
        'Naam van de tegenpartij',
        'Mededeling',
        'Details',
        'Status',
        'Reden van weigering',
      ],
    ],
    filename: 'CSV_####-##-##-##.##.csv',
  },
  options: {
    delimiter: ';',
    decimal: ',',
    date: { order: 'DMY', separator: '/' },
    columns: {
      bank_reference: 'Volgnummer',
      booking_date: 'Uitvoeringsdatum',
      value_date: 'Valutadatum',
      amount: 'Bedrag',
      currency: 'Valuta rekening',
      account: 'Rekeningnummer',
      counterparty_account: 'Tegenpartij',
      counterparty_name: 'Naam van de tegenpartij',
      communication: 'Mededeling',
      description: 'Details',
    },
  },
}
