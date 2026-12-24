# Triodos

**Unverified**: no real export has confirmed these columns yet. The header comes from
[php-belgianbankstatement-parser](https://github.com/wimverstuyf/php-belgianbankstatement-parser):
English column names, `,` as delimiter with every field in quotes, dates as `DD-MM-YYYY` and a
decimal comma. Only the column names come from there, the sample is our own.

Open:

- Whether `Date` is the booking date or the value date. The export has only one date.
- Whether `Balance` is the balance before or after its row.
- Whether amounts above 1000 have a thousands separator.

## Documentation

Triodos publishes no description of the columns. Its [FAQ on exporting](https://www.triodos.be/nl/meest-gestelde-vragen/kan-ik-gegevens-vanuit-internet-banking-naar-mijn-boekhoudpakket-exporteren?id=31b679c364da) only says the export is Excel, CSV or CODA.
