import type { Preset } from '../../types.ts'

export const csv: Preset = {
  id: 'be/triodos/csv',
  bank: { name: 'Triodos', country: 'BE', bic: ['TRIOBEBB'] },
  format: 'csv',
  match: {
    headers: [
      [
        'Date',
        'Account',
        'Amount',
        'CounterpartyAccount',
        'BIC',
        'CounterpartyName',
        'Address',
        'TransactionType',
        'Communication',
        'Balance',
      ],
    ],
  },
  options: {
    delimiter: ',',
    decimal: ',',
    date: { order: 'DMY', separator: '-' },
    columns: {
      booking_date: 'Date',
      account: 'Account',
      amount: 'Amount',
      counterparty_account: 'CounterpartyAccount',
      counterparty_bic: 'BIC',
      counterparty_name: 'CounterpartyName',
      counterparty_address: ['Address'],
      description: 'TransactionType',
      communication: 'Communication',
      balance: 'Balance',
    },
  },
}
