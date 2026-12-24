# CSV parser

Not published yet. Reads the CSV exports of bank statements.

```ts
import { parse } from '@robinmalfait/csv-parser'

let { transactions } = parse(bytes, {
  delimiter: ';',
  decimal: ',',
  date: { order: 'DMY', separator: '/' },
  columns: { booking_date: 'Datum', amount: 'Bedrag', currency: 'Munt' },
})
transactions[0].amount // -8450, in thousandths: -8.45
transactions[0].booking_date // '2026-01-14'
```

`parse` takes the bytes of a file or its text. Bytes are read as UTF-8 when they're valid UTF-8, and
as Windows-1252 otherwise, which older Belgian exports use. A byte order mark is left out.

The file is read as [RFC 4180](./resources/rfc4180.txt) describes it, with any of
`;`, `,`, tab or `|` as delimiter, and lines ending in CRLF or LF. The header is the first row that
has every column `columns` names, so the lines some banks write above it end up in `preamble`.
Every field of a row is in its `cells`, also those of columns that `columns` doesn't name.

The parser throws instead of guessing: on a date or an amount it can't read, a row with a different
number of fields than the header, or a quote where RFC 4180 doesn't allow one. The error says the
column and the line, such as `Expected a date like DD/MM/YYYY, got "30/02/2026" in column "Datum" on line 2`.

## Columns

| Column                     | Value                                                             |
| -------------------------- | ----------------------------------------------------------------- |
| `booking_date`             | required, a date in the `date` format                             |
| `amount`                   | required, one signed amount, or `{ credit, debit }`               |
| `value_date`               | a date in the `date` format                                       |
| `currency`                 | an ISO 4217 code                                                  |
| `balance`                  | an amount, the balance the bank writes on each row                |
| `account`                  | the account's own number, as written                              |
| `statement`                | the number of the statement the row is on                         |
| `bank_reference`           | the bank's number for the transaction                             |
| `counterparty_name`        | text                                                              |
| `counterparty_account`     | the counterparty's account number, as written                     |
| `counterparty_bic`         | text                                                              |
| `counterparty_address`     | a list of columns, one per line of the address                    |
| `description`              | the bank's own description of the transaction                     |
| `communication`            | the free communication                                            |
| `structured_communication` | a structured reference, such as `+++090/9337/55493+++` or an `RF` |

With `{ credit, debit }`, each row fills one of the two. A debit is money that went out, whether
it's written with a minus or without.

## Specification

[RFC 4180](./resources/rfc4180.txt), from the [RFC Editor](https://www.rfc-editor.org/rfc/rfc4180),
whose distribution is unlimited. It describes CSV with a comma and CRLF. Bank exports also use `;`,
tab or `|`, and LF, which the parser reads the same way. Banks don't publish the columns of their
exports, so those are in the presets of `@robinmalfait/bank-statements`, each with where its columns
come from.
