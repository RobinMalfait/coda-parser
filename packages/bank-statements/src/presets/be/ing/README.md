# ING Belgium

**Unverified**: no real export has confirmed these columns yet. The header comes from
[php-belgianbankstatement-parser](https://github.com/wimverstuyf/php-belgianbankstatement-parser),
which reads `;`, dates as `DD/MM/YYYY` and a decimal comma. Only the column names come from there,
the sample is our own.

Open:

- That project's sample has rows with a date and a text but without an amount, such as a notice
  about a new card. The parser throws on those. A real export has to show whether they're still in
  it.
- Its sample has account numbers in the old Belgian format, `378-1568321-22`, rather than IBANs.
- Both `Omschrijving` and `Detail van de omzet` describe the transaction. `Detail van de omzet` is
  the longer one, so it's the description, and `Omschrijving` stays in `cells`.
- The French and English headers. ING Belgium exports differ from ING Netherlands.

## Documentation

ING Belgium publishes no description of the columns. Its [help page on downloading transactions](https://www.ing.be/nl/professioneel/betalen/invoicemanager/verrichtingen-downloaden) only says the export is CSV or TXT, up to 10 years back.
