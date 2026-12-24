import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/crelan/csv',
  bank: { name: 'Crelan', country: 'BE', bic: ['NICABEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Date',
        'Montant',
        'Solde apres operation',
        'Devise',
        'Contrepartie',
        'Compte contrepartie',
        "Type d'operation",
        'Communication',
        "Compte donneur d'ordre",
      ],
    ],
  },
  options: {
    delimiter: ';',
    decimal: '.',
    date: { order: 'DMY', separator: '/' },
    columns: {
      booking_date: 'Date',
      amount: 'Montant',
      balance: 'Solde apres operation',
      currency: 'Devise',
      counterparty_name: 'Contrepartie',
      counterparty_account: 'Compte contrepartie',
      description: "Type d'operation",
      communication: 'Communication',
    },
  },
}
