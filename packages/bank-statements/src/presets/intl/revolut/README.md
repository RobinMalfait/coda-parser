# Revolut

**Unverified:** no real export has been seen yet. Its layout comes from a test in an open source project ([delegacje](https://github.com/KarolSzynkiewicz/delegacje/blob/main/tests/Unit/Mt940ParserTest.php)) and from the description of a commercial Odoo module for Revolut Business. Its tests use made-up values in that layout.

Revolut Business exports PDF, CSV, CAMT.053 (XML) and MT940 (TXT) from [Statements](https://help.revolut.com/business/help/managing-my-business/viewing-my-account-statements/how-to-get-a-monthly-statement), in UTC. Only the MT940 export has a preset so far. Revolut publishes no description of its MT940 export, so the layout below comes from the sources above. The MT940 format itself is in the [specification the parser follows](../../../../../mt940/README.md#specification).

## MT940

- The file has one `{4:` … `-}` message for each currency of the account, all with the same IBAN (`LT…3250…`, `REVOLT21`).
- Card payments have the merchant as the reference of the statement line: `:61:261029D12,50NMSCFORUM GDANSK`.
- `:86:` consists of subfields that start with `^` and 2 digits, each on its own line: `^20` and `^21` hold the description, `^22` the original amount and rate (`/OCMT/PLN 55.00/RATE/4.40`), `^23` the card, and `^32` and `^38` the name and IBAN of the counterparty. The preset keeps them by number until a real export confirms what they mean. A `^` and 2 digits inside a line throws, because it could be a subfield as well as part of a merchant's name.

`toStatements` maps the statements to the shared types, with `^32` and `^38` as the name and IBAN of the counterparty. Since only the sources above say that's what they hold, the IBAN is only used when its check digits are right.
