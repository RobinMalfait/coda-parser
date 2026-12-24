# Crelan

**Unverified**: no real export has confirmed these columns yet. The header comes from
[php-belgianbankstatement-parser](https://github.com/wimverstuyf/php-belgianbankstatement-parser):
French column names without accents, `;` as delimiter, dates as `DD/MM/YYYY` and a decimal point.
Only the column names come from there, the sample is our own.

Open:

- Whether `Compte donneur d'ordre` is always the account itself, or the payer's account for money
  that comes in. It stays in `cells`.
- Whether amounts above 1000 have a thousands separator.
- The Dutch headers, and whether accounts that came from AXA Bank export the same file.

## Documentation

Crelan publishes no description of its CSV export that we could find. Its [myCrelan Pro guide](https://www.crelan.be/sites/default/files/documents/myCrelan%20PRO%20FR.pdf) describes a CSV for uploading payments, which is another file.
