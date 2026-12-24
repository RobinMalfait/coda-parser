# KBC

**Verified** against the header of a real export from KBC Touch in Dutch: `;` as delimiter, a
decimal comma, and dates as `D/MM/YYYY`, with or without a leading zero on the day. The sample file
is made up around that header.

A real export from December 2026 ends every line with a carriage return alone, without a line feed,
which the CSV parser reads too. The sample file ends its lines with a line feed.

The file name, `export_BE…_YYYYMMDD_HHMM.csv`, comes from
[bank2ynab](https://github.com/bank2ynab/bank2ynab) and the same real export.

Open:

- Whether `Saldo` is the balance before or after its row. Until that's known, it's only read as
  the `balance` of each row, and not checked against the amounts.
- The French and English headers, since KBC exports in the language of the app.
- KBC Brussels and CBC use the same online banking, and probably export the same file.

`credit` and `debet` repeat `Bedrag`, one of the two filled, so they stay in `cells`. So do
`Rubrieknaam` and `Naam`, the account's own type and holder.

## Documentation

KBC publishes no description of the columns. Its [overview of KBC Touch](https://multimediafiles.kbcgroup.eu/ng/published/KBC/PDF/TOUCH/kbc-touch-diensten.pdf) only says that search results export as PDF or CSV.
