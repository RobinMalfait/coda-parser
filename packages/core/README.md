# Bank statement core

The types and helpers that every parser in this repository shares. Not published yet.

```ts
import { parseDate, parseDecimalAmount, isValidIban } from '@robinmalfait/bank-statement-core'
import { parseStructuredCommunication } from '@robinmalfait/bank-statement-core/be'

parseDecimalAmount('-1.234,56', { decimal: ',' }) // -1234560, in thousandths
parseDate('3/01/2026', { order: 'DMY', separator: '/' }) // '2026-01-03'
isValidIban('BE68539007547034') // true
parseStructuredCommunication('+++111/0509/40656+++') // '111050940656'
```

Every format parser maps its result to `Statement` and `Transaction`. A field means the same thing in
every format, and is `null` when the file doesn't carry it. What a format has beyond these is in
`source`, typed by that format's parser.

What's specific to one country goes in a subpath of its own, such as `/be` for Belgium.

## Where each field comes from

The CODA column names the record, such as 2.1 for the first part of a movement.

| Field                         | CODA                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `account.number`              | 1: account number                                                               |
| `account.iban`                | 1: the account number, for account structures 2 and 3                           |
| `account.bic`                 | 0: BIC of the bank holding the account                                          |
| `account.currency`            | 1: currency code                                                                |
| `sequence`                    | 1: sequence number of the statement on paper                                    |
| `created_at`                  | 0: creation date                                                                |
| `opening_balance`             | 1: old balance, `null` in a separate application                                |
| `closing_balance`             | 8: new balance, `null` in a separate application or an empty file               |
| `amount`                      | 2.1: amount and its sign                                                        |
| `booking_date`                | 2.1: entry date                                                                 |
| `value_date`                  | 2.1: value date                                                                 |
| `bank_reference`              | 2.1: reference number of the bank                                               |
| `end_to_end_id`               | 2.2: customer reference, except on a globalisation                              |
| `mandate_id`                  | 2.1: communication 127, mandate reference                                       |
| `creditor_id`                 | 2.1: communication 127, creditor's identification code                          |
| `code.proprietary`            | 2.1: family, transaction and category of the transaction code, issuer `BBA`     |
| `purpose`, `category_purpose` | 2.2                                                                             |
| `return`                      | 2.2: type of R-transaction and ISO reason return code                           |
| `instructed_amount`           | 2.1: communication 105, gross amount in the original currency                   |
| `counterparty.name`           | 2.3, or 3.1: communication 001                                                  |
| `counterparty.account`        | 2.3: account number and currency, 2.2: BIC                                      |
| `counterparty.address`        | 3.1: communication 001, street and locality                                     |
| `communication`               | 2.1: free communication, or communication 100 (`RF`), 101 and 102 (`BE`) or 127 |
| `details`                     | 2.1: the movements with the same sequence number                                |
