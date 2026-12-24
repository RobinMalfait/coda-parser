# CSV parser

Not published yet. Reads the CSV exports of bank statements, with the columns given or guessed.

```ts
import { guess, parse } from '@robinmalfait/csv-parser'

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
`;`, `,`, tab or `|` as delimiter, and lines ending in CRLF, LF or a CR alone, as KBC exports them.
A file whose first line ends with a CR alone has to end every line that way. The header is the
first row that has every column `columns` names, so the lines some banks write above it end up in
`preamble`. Every field of a row is in its `cells`, also those of columns that `columns` doesn't name.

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

## Statements

`toStatements` maps the rows to the `Statement` and `Transaction` types of
`@robinmalfait/bank-statement-core`, so a CSV export reads like any other format. It makes one
statement per account, with its transactions in the order of the file, and every row is still in its
transaction's `source`. Rows of one IBAN are one account, also when some write it with spaces and
others without.

```ts
let statements = toStatements(parse(bytes, options), { currency: 'EUR' })
```

`account` and `currency` in the second argument are for exports without those columns, and only
count for rows without a value of their own. A row without either throws, and so does an empty
account or a currency that isn't an ISO 4217 code.

- Account numbers keep how they're written in `number`, and get an `iban` when they're a valid IBAN.
- A structured communication becomes `{ type: 'structured', scheme: 'BE' }` for `+++…+++`, or
  `scheme: 'RF'` for an ISO 11649 creditor reference, also when a bank writes it in the column of the
  free communication. There, a Belgian one has to be written with `+++` or `***`, because 1 in 97 of
  any 12 digits pass its check. A value in the column of structured communications that neither
  reads becomes `{ type: 'unknown' }`, and a row without a communication gets `null`.
- CSV exports have no opening or closing balance, so those are `null`. The balance some banks write
  on each row stays in `source`, because it isn't known yet whether it's the balance before or after
  the row.

## Guessing the columns

`guess` works out the options of a file without a preset: the delimiter, the header, the decimal
mark, the date format and which column holds what. It reads the column names in Dutch, French,
English and German, and checks them against the values in the first 200 rows. A column whose name
it doesn't know gets a role from its values: dates, amounts, currency codes, or the longest text as
the description.

```ts
let { options, assumed } = guess(bytes)
let { transactions } = parse(bytes, options)
```

`assumed` lists the settings no value settled, such as `'date'` when no day is above 12, or
`'decimal'` when every amount is a whole number or has 3 decimals, like `1.500`. They're the Belgian
defaults then, DMY and a decimal comma, and an app should let the user confirm them. Only the
columns of amounts, and those whose name it doesn't know, settle the decimal mark, so a reference
like `12.34` doesn't. Files without a header aren't supported.

## Specification

[RFC 4180](./resources/rfc4180.txt), from the [RFC Editor](https://www.rfc-editor.org/rfc/rfc4180),
whose distribution is unlimited. It describes CSV with a comma and CRLF. Bank exports also use `;`,
tab or `|`, and LF or CR, which the parser reads the same way. Banks don't publish the columns of
their exports, so those are in the presets of `@robinmalfait/bank-statements`, each with where its
columns come from.
