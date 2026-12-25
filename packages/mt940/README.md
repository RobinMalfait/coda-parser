# MT940 parser

Not published yet. Parses bank statements in the SWIFT [MT 940 Customer Statement Message](https://www2.swift.com/knowledgecentre/publications/us9m_20240719/2.0?topic=mt940.htm) format, as banks export them in `.sta`, `.940`, `.mt940` or `.txt` files, and intraday reports in the [MT 942 Interim Transaction Report](https://www2.swift.com/knowledgecentre/publications/us9m_20240719/2.0?topic=mt942.htm) format, in `.942` or `.mt942` files or as the `text/plain` answer of a PSD2 API.

```ts
import { parse } from '@robinmalfait/mt940-parser'

// A file can contain multiple statements, or multiple pages of one statement
for (let statement of parse(contents)) {
  if (statement.type !== 'statement') continue
  console.log(statement.account.identification, statement.closing_balance.amount)

  for (let transaction of statement.transactions) {
    console.log(transaction.value_date, transaction.amount / 1000, transaction.information)
  }
}
```

It reads every field of an MT940 message: `:20:`, `:21:`, `:25:` and `:25P:`, `:28C:`, `:60F:` and `:60M:`, `:61:` with the `:86:` that follows it, `:62F:` and `:62M:`, `:64:`, `:65:` and the `:86:` about the statement as a whole. Messages can be wrapped in the SWIFT envelope (`{1:…}{2:…}{4:` … `-}`), whose blocks are kept as they are.

### Interim transaction reports

An MT942 reports the entries since the last statement, during the day. `parse` returns it next to the statements, with `type: 'report'` instead of `'statement'`, the names `@robinmalfait/camt-parser` uses for camt.052 reports and camt.053 statements. It has the same `:20:` to `:28C:`, `:61:` and `:86:` as an MT940, and instead of balances:

- `floor_limits`, from `:34F:`: the smallest debit and credit the report has. One `:34F:` is the limit for both.
- `created_at`, from `:13D:`: when the bank created the report, with its offset, such as `'2009-06-26T12:00+03:00'`.
- `debit_entries` and `credit_entries`, from `:90D:` and `:90C:`: how many entries there are, and their sum without a sign. They also count the entries below the floor limit, which aren't in the report.

A statement line can also be an expected credit (`EC`) or debit (`ED`). Reversals count on the side they're booked on: `RC` is a debit and `RD` a credit, in the amounts and in the totals.

### Information to the account owner

Banks use `:86:` in their own way: some write free text, others code words such as `/NAME/…/REMI/…` or subfields such as `?20…?32…`. The parser keeps its lines as they are, joined with `\n`, and doesn't guess which layout it is. Presets for specific banks in [`@robinmalfait/bank-statements`](../bank-statements) read them.

### Shared statements

`toStatements` maps the parsed statements to the `Statement` and `Transaction` types that every parser in this repository shares, from [`@robinmalfait/bank-statement-core`](../core). What it doesn't map stays in `source`. `sniff` says whether a text looks like MT940 or MT942: a line that starts with `:20:` and, after it, one that starts with `:60F:` or `:60M:`, or `:34F:` for an MT942, in the first 4 KB.

```ts
import { parse, sniff, toStatements } from '@robinmalfait/mt940-parser'

if (sniff(contents)) {
  for (let statement of toStatements(parse(contents))) {
    console.log(statement.account.iban, statement.closing_balance?.amount)
  }
}
```

Core's README lists [where each field comes from](../core/README.md#where-each-field-comes-from).

Each message is one statement, also when it's one page of a statement in several messages: its balances are then the intermediate balances of that page. Field 86 has no layout of its own, so the counterparty is only filled in by the presets of the banks that structure it.

An MT942 becomes a statement without balances, whose `created_at` is the date of `:13D:`. Its expected entries aren't booked, so they're only in `source`. Its other entries come back in the next MT940, so an app that books both counts them twice.

### Amounts and dates

Amounts are whole numbers in thousandths, negative for debits, so they can be added without rounding errors: `-9680` is -9.68. A reversal of a credit (`RC`) is a debit and a reversal of a debit (`RD`) is a credit, and `mark` keeps which one it was.

Dates are strings such as `'2025-12-24'`, because MT940 has no timezone. The entry date of a statement line has no year, so it gets the year that puts it closest to the value date, which can be the previous or the next year around New Year.

### Errors

`parse` throws when a file doesn't follow the specification, instead of returning incomplete or incorrect data. The error contains the line number:

```
Expected a closing balance (:62F: or :62M:), got :86: on line 12
```

This includes files that don't add up: the opening balance and the statement lines have to equal the closing balance. In an MT942, every statement line is at least its floor limit, and the totals are the entries in the report plus the ones it left out, each below the floor limit. With a floor limit of 0, that's exactly the entries in the report. The lengths of text fields aren't checked, because banks write longer lines than the specification allows and a longer text doesn't change how the rest reads. Everything else is: tags, their order, dates, amounts, codes, the number of lines, and lines that start with `:` or `-` inside a field.

## Specification

The code cites these documents next to the fields it reads. They're linked rather than kept in this repository, because Swift and the banks don't allow redistributing them: Swift's guides are "all rights reserved", and the [Swift Standards IPR Policy](https://www.swift.com/about-us/legal/ipr-policies/swift-standards-ipr-policy-end-user-license-agreement) only licenses using the standards to build software.

- **Swift, Category 9 - Cash Management and Customer Status, Message Reference Guide, Standards MT November 2024** ([swift.com](https://www2.swift.com/go/book/cat9), behind a login; [public copy from BNP Paribas Poland](https://www.bnpparibas.pl/_fileserver/item/1547155)): the MT 940 Customer Statement Message, pages 45 to 58, and the MT 942 Interim Transaction Report, pages 74 to 89. This is the specification.
- **Swift, Standards MT November 2025, General Information** ([swift.com](https://www2.swift.com/knowledgecentre/rest/v1/publications/usgi_20250718/2.0/usgi_20250718.pdf)): 6.2 Field Structure, page 42, on tags, line breaks and the characters a line can't start with.
- **ING, Format Description Structured MT940 & MT942 (Version 4), v6.0** ([assets.ing.com](https://assets.ing.com/m/4dac40a51dd3ec00/original/ING-Format-Description-Structured-MT940-MT942-1.pdf)): the blocks around a message, page 12.
- **ING, Swift MT940 & MT942 reporting formats in InsideBusiness Payments** ([assets.ing.com](https://assets.ing.com/m/5f4411ca5643dd0d/original/MT940-MT942-Format-description-for-IBP.pdf)): the field examples the tests use, and the MT942 example in `src/samples/ing-mt942.sta`, with the `:13D:` the description says ING writes and the `:90D:` and `:90C:` of the format description above.
- **National Bank of Canada, Electronic statements in SWIFT format** ([nbc.ca](https://www.nbc.ca/content/dam/bnc/outils-apps/entreprises/guides/user-guide-mt940-mt101.pdf)): more examples the tests use.

bunq, Wise and Revolut publish no description of their MT940 exports. Their presets in [`@robinmalfait/bank-statements`](../bank-statements/src/presets/intl) describe what is known about each layout and where it comes from.

## Development

```sh
pnpm test
pnpm typecheck
pnpm bench
```
