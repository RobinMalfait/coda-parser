# Keytrade Bank

**Unverified**: no real export has confirmed these columns yet. The header and the dates as
`DD.MM.YYYY` come from [bank2ynab](https://github.com/bank2ynab/bank2ynab).

Open:

- The delimiter: bank2ynab's header has `;`, but its config doesn't set one, so it would read the
  file with `,`.
- The decimal comma is an assumption.
- Whether `Rekening` is the account itself or the counterparty's. bank2ynab reads it as the payee,
  so it's mapped to the counterparty's account.
- `Valuta` is the currency here, not the value date as at KBC.
- The French and English headers.

## Documentation

Keytrade Bank publishes no description of its CSV export that we could find.
