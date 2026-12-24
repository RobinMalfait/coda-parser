# Wise

**Unverified:** no export from one of us has confirmed this preset yet. Its layout comes from one MT940 export that an open source project anonymized ([kaleta](https://github.com/DawidAdamski/kaleta/blob/main/tests/e2e/fixtures/import/wise/NOTES.md)). Its tests use made-up values in that layout.

Wise exports PDF, CSV, XLSX, MT940, QIF and CAMT.053 (version 10) from the [website](https://wise.com/help/articles/2736049/how-do-i-download-a-statement), one statement for each currency. Only the MT940 export has a preset so far. Wise publishes no description of its MT940 export, so the layout below is what its files show. The MT940 format itself is in the [specification the parser follows](../../../../../mt940/README.md#specification).

## MT940

- The file is wrapped in the SWIFT envelope, `{1:F01TRWIGB2LAXXX…}{2:…}{4:` and `-}`, with CRLF line endings.
- `:20:` is the id of the balance, the year and a number: `12345678/26/1`. `:25:` is the IBAN, or the account number for currencies without one.
- The newest transaction comes first. The balance dates are the start and end of the period that was asked for.
- Every statement line is `FMSC` with `NONREF`, without entry date, followed by the id that Wise's CSV export has as well: `CARD-3802617048` or `TRANSFER-2134191896`.
- `:86:` is only there for conversions, with the exchange rate: `/EXCH/43,5034/`. Merchants and counterparties aren't in the file.
- With "fees shown separately", fees are their own statement lines. No sample has shown this yet.

`toStatements` maps the statements to the shared types, with the Wise id of each transaction as its bank reference.
