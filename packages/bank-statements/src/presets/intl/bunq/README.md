# bunq

**Unverified:** no export from one of us has confirmed this preset yet. Its layout comes from one MT940 export that a bunq customer posted on GitHub, which the preset reads completely and whose balances add up. Its tests use made-up values in that layout.

bunq exports PDF, CSV and MT940 from the app and from [bunq Web](https://help.bunq.com/articles/how-do-i-export-a-bank-statement), and accounting software such as Yuki also mentions CAMT.053. Only the MT940 export has a preset so far. bunq publishes no description of its MT940 export, so the layout below is what its files show. The MT940 format itself is in the [specification the parser follows](../../../../../mt940/README.md#specification).

## MT940

- The file starts with `BUNQNL2A`, `940` and `BUNQNL2A` on 3 lines, which the specification doesn't allow.
- The statement number is in field `:28:` instead of `:28C:`.
- `:25:` is the IBAN, a space and the currency: `NL86BUNQ2000000001 EUR`.
- Statement lines have no bank reference, only `NONREF`. Card payments have an entry date before their value date.
- `:86:` uses the code words `/IBAN/` (transfers only), `/NAME/` and `/REMI/`. A card payment in another currency adds the original amount and the rate on the next line: `17.98 USD, 1 USD = 0.98109 EUR`.
- Some `:86:` fields are followed by an empty line, and their lines are longer than the 65 characters the specification allows.

`toStatements` maps the statements to the shared types: `/NAME/` and `/IBAN/` are the counterparty, whose IBAN is only filled in when its check digits are right, `/REMI/` is the communication, and the original amount is the instructed amount, with the sign of the transaction because bunq writes it without one.
