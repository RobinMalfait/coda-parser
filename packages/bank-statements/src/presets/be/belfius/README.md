# Belfius

**Unverified**: no real export has confirmed these columns yet. They come from the Belfius preset
in Finance OS's importer.

What we expect: `;` as delimiter, a decimal comma, dates as `DD/MM/YYYY`, Windows-1252 and CRLF. A
block of the filters used for the export comes above the header, with `Laatste saldo` and its date
in it. That's the balance at the time of the export, and stays in `preamble` until the shared
statements can carry it.

Open:

- Finance OS's samples also have booking dates with a 2-digit year (`05/01/26`), which the parser
  throws on.
- Whether `Landcode` is the country of the counterparty's address or of its account. It stays in
  `cells`.
- `Transactienummer` is empty for card payments, so it can't tell two of those apart.
- The French and English headers.

## Documentation

Belfius publishes no description of the columns. Its [help page on exporting](<https://www.belfius.be/webapps/nl/selfcare/belfius/rekeningen/saldo-historiek/Hoe-kan-ik-mijn-historiek-in-Belfius-Direct-Net-exporteren-naar-een-CSV-bestand-(Excel)>) only says the export is CSV or TXT, and that its file name holds the account number, the date, the time and a sequence number.
