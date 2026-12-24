import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/kbc/csv',
  bank: { name: 'KBC', country: 'BE', bic: ['KREDBEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Rekeningnummer',
        'Rubrieknaam',
        'Naam',
        'Munt',
        'Afschriftnummer',
        'Datum',
        'Omschrijving',
        'Valuta',
        'Bedrag',
        'Saldo',
        'credit',
        'debet',
        'rekeningnummer tegenpartij',
        'BIC tegenpartij',
        'Naam tegenpartij',
        'Adres tegenpartij',
        'gestructureerde mededeling',
        'Vrije mededeling',
      ],
    ],
    filename: 'export_BE##############_########_####.csv',
  },
  options: {
    delimiter: ';',
    decimal: ',',
    date: { order: 'DMY', separator: '/' },
    columns: {
      account: 'Rekeningnummer',
      currency: 'Munt',
      statement: 'Afschriftnummer',
      booking_date: 'Datum',
      description: 'Omschrijving',
      value_date: 'Valuta',
      // `credit` and `debet` repeat it, one of the two filled
      amount: 'Bedrag',
      balance: 'Saldo',
      counterparty_account: 'rekeningnummer tegenpartij',
      counterparty_bic: 'BIC tegenpartij',
      counterparty_name: 'Naam tegenpartij',
      counterparty_address: ['Adres tegenpartij'],
      structured_communication: 'gestructureerde mededeling',
      communication: 'Vrije mededeling',
    },
  },
}
