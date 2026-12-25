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

The CODA column names the record, such as 2.1 for the first part of a movement, and the MT940 column the field, such as `:61:`. MT940's counterparty is in `:86:`, which each bank lays out in its own way, so only the bank presets read it. The CAMT.053 column names the element, below `Stmt` or `Ntry` unless it starts there. A CAMT.052 report maps the same, below `Rpt`, and its interim balances, `ITBD` and `ITAV`, are neither balance. `TxDtls` is the only transaction details of an entry, or a part of a batch in `details`.

| Field                         | CODA                                                                                               | MT940                                                           | CAMT.053                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `account.number`              | 1: account number                                                                                  | `:25:` as written                                               | `Acct/Id/IBAN`, or `Acct/Id/Othr/Id`                                                           |
| `account.iban`                | 1: the account number, for account structures 2 and 3                                              | `:25:`, also with the currency after it                         | `Acct/Id/IBAN` when its check digits pass                                                      |
| `account.bic`                 | 0: BIC of the bank holding the account                                                             | `:25P:` identifier code                                         | `Acct/Svcr/FinInstnId/BIC` or `BICFI`                                                          |
| `account.currency`            | 1: currency code                                                                                   | `:60F:` or `:60M:` currency                                     | `Acct/Ccy`                                                                                     |
| `sequence`                    | 1: sequence number of the statement on paper                                                       | `:28C:` statement and sequence number                           | `LglSeqNb`                                                                                     |
| `created_at`                  | 0: creation date                                                                                   |                                                                 | The date of `CreDtTm`, or of `GrpHdr/CreDtTm` when it has none                                 |
| `opening_balance`             | 1: old balance, `null` in a separate application                                                   | `:60F:` or `:60M:`                                              | `Bal` of type `OPBD`, or `PRCD`                                                                |
| `closing_balance`             | 8: new balance, `null` in a separate application or an empty file                                  | `:62F:` or `:62M:`                                              | `Bal` of type `CLBD`                                                                           |
| `amount`                      | 2.1: amount and its sign                                                                           | `:61:` amount and debit/credit mark                             | `Ntry/Amt` and `CdtDbtInd`                                                                     |
| `status`                      |                                                                                                    |                                                                 | `booked` for `Ntry/Sts` `BOOK`, the other entries aren't mapped                                |
| `booking_date`                | 2.1: entry date                                                                                    | `:61:` entry date                                               | `Ntry/BookgDt`, without its time                                                               |
| `value_date`                  | 2.1: value date                                                                                    | `:61:` value date                                               | `Ntry/ValDt`, without its time                                                                 |
| `bank_reference`              | 2.1: reference number of the bank                                                                  | `:61:` reference of the account servicing institution           | `Ntry/AcctSvcrRef`, or `TxDtls/Refs/AcctSvcrRef`                                               |
| `end_to_end_id`               | 2.2: customer reference, except on a globalisation                                                 |                                                                 | `TxDtls/Refs/EndToEndId`, except `NOTPROVIDED`                                                 |
| `mandate_id`                  | 2.1: communication 127, mandate reference                                                          |                                                                 | `TxDtls/Refs/MndtId`                                                                           |
| `creditor_id`                 | 2.1: communication 127, creditor's identification code                                             |                                                                 | `Cdtr/Id/…/Othr/Id` with the scheme `SEPA`                                                     |
| `code.iso`                    |                                                                                                    |                                                                 | `BkTxCd/Domn`                                                                                  |
| `code.proprietary`            | 2.1: family, transaction and category of the transaction code, issuer `BBA`                        | `:61:` transaction type and identification code, issuer `SWIFT` | `BkTxCd/Prtry`, in Febelfin files the same 7 digits with issuer `BBA`                          |
| `purpose`, `category_purpose` | 2.2                                                                                                |                                                                 | `TxDtls/Purp`, no category purpose                                                             |
| `return`                      | 2.2: type of R-transaction and ISO reason return code, or 2.1: communication 127 when 2.2 is blank | `:61:` mark `RC` or `RD`, a reversal                            | `RvslInd` as a reversal, or `RtrInf` as a return, with `RtrInf/Rsn`                            |
| `instructed_amount`           | 2.1: communication 105, gross amount in the original currency                                      |                                                                 | `AmtDtls/InstdAmt` in another currency, with the rate of its `CcyXchg`                         |
| `counterparty.name`           | 2.3, or 3.1: communication 001                                                                     |                                                                 | `Cdtr/Nm` when money goes out, `Dbtr/Nm` when it comes in, the other way around for a reversal |
| `counterparty.account`        | 2.3: account number and currency, 2.2: BIC                                                         |                                                                 | `CdtrAcct` or `DbtrAcct`, with the BIC of `CdtrAgt` or `DbtrAgt`                               |
| `counterparty.address`        | 3.1: communication 001, street and locality                                                        |                                                                 | `Cdtr/PstlAdr` or `Dbtr/PstlAdr`                                                               |
| `counterparty.ultimate`       | 3.1: communication 009 (ultimate debtor) on a credit, 008 (ultimate creditor) on a debit           |                                                                 | `UltmtCdtr/Nm` or `UltmtDbtr/Nm`                                                               |
| `communication`               | 2.1: free communication, or communication 100 (`RF`), 101 and 102 (`BE`) or 127                    | `:86:` after the statement line                                 | `Strd/CdtrRefInf` with issuer `BBA` (`BE`) or `ISO` (`RF`), or the `Ustrd` lines               |
| `details`                     | 2.1: the movements with the same sequence number                                                   |                                                                 | `TxDtls` of an entry with several, when each has an amount                                     |
