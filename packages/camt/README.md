# CAMT parser

Not released yet. This package parses ISO 20022 bank-to-customer statements, camt.053, and account
reports, camt.052, into the fields their specification has.

```ts
import { parse } from '@robinmalfait/camt-parser'

let message = parse(xml)
message.type // 'statement'
message.version // 'camt.053.001.02'
message.statements[0].entries[0].amount // { value: 8850, currency: 'EUR' }
```

It reads `camt.053.001.02`, which Belgian banks send according to the
[Febelfin guidelines](https://febelfin.be/nl/publicaties/2023/febelfin-standaarden-voor-online-bankieren),
as well as `camt.053.001.08` and the versions in between, and camt.052 from version 02 to 08.
Elements are read by their name, with or without a namespace or a prefix. Amounts are whole numbers
in thousandths, and a statement whose summary doesn't match its entries throws. That includes the
totals per bank transaction code, except a forecast and totals for a date, which don't say which
entries they count.

A camt.052 report is what a bank sends during the day, or a PSD2 API returns as XML. It has the
elements of a statement, with `Rpt` for `Stmt` and `Report` for `Statement` in their names, such as
`RptPgntn` and `AddtlRptInf`, and its balances are optional. So a report has `type: 'report'`, and
its `reports` have the fields of a statement:

```ts
let message = parse(report)
message.type // 'report'
message.version // 'camt.052.001.08'
message.reports[0].balances // [], or interim balances such as ITBD
```

Nothing in a file is lost. The message, every statement, entry and transaction details have an
`unread` list with the elements in them that no field reads, such as a securities account or the
capabilities of a card terminal, each with its path and its element:

```ts
message.statements[0].entries[0].unread
// [{ path: 'Document/BkToCstmrStmt/Stmt[1]/Ntry[1]/CardTx/POI/Cpblties', element: { kind: 'element', name: 'Cpblties', … } }]
```

Supplementary data (`SplmtryData`) may hold any XML, so its envelope stays an element too. The
availability of balances and entries, the technical input channel, card transactions, related
remittance information and cash deposits have fields of their own.

The XML is read with a reader of our own in `src/xml.ts`, which refuses any `<!DOCTYPE>` and
elements nested more than 256 deep.

`sniff` tells whether a text looks like a camt.053 or camt.052 message, without parsing it: its
first two elements are `Document` and `BkToCstmrStmt` or `BkToCstmrAcctRpt`, with or without a prefix
or a namespace, in the first 4 KB.

```ts
import { sniff } from '@robinmalfait/camt-parser'

sniff(contents) // true
```

`toStatements` maps a message to the statements of `@robinmalfait/bank-statement-core`, the same
shape every parser in this repository returns, one for each statement or report:

```ts
import { parse, toStatements } from '@robinmalfait/camt-parser'

let [statement] = toStatements(parse(xml))
statement.opening_balance // { amount: 1773750, currency: 'EUR', date: '2009-04-28' }
statement.transactions[0].amount // -1024030, negative for a debit
statement.transactions[0].counterparty.name // 'HOTEL RESERVATION'
```

- Only booked entries (`Sts` `BOOK`) become transactions, because only those add up to the closing
  balance. The others stay in `source`.
- The opening balance is `OPBD`, or `PRCD` without one, and the closing balance is `CLBD`, in a
  report too. A report's interim balances, `ITBD` and `ITAV`, are neither: Swiss banks count pending
  entries in them, and a report of the entries since the previous report has one at either end. A
  report with only interim balances has neither balance, and stays in `source`.
- The opening balance and the booked entries add up to the closing balance, otherwise
  `toStatements` throws. A statement or report without both, whose balances and entries aren't all
  in one currency, that is one page of several, or that has an entry with a proprietary status
  isn't checked.
- The counterparty is the creditor when money goes out and the debtor when it comes in. A reversal
  (`RvslInd`) turns this around, because its original operation went the other way.
- An entry with one `TxDtls` takes its details. An entry with more is a batch, and each `TxDtls`
  becomes one of its `details`. The schema doesn't require a `TxDtls` to have an amount, so a batch
  with a part without one stays one transaction without `details`, and its parts stay in `source`.
- The creditor reference with the issuer `BBA` is a Belgian structured communication (`BE`), with
  `ISO` or starting with `RF` an ISO 11649 reference (`RF`), in its electronic form without spaces.
  Its check digits have to pass, otherwise it's `unknown`. Without a creditor reference the `Ustrd`
  lines are the communication.
- An IBAN whose check digits don't pass keeps its number, with `iban` set to `null`.

## Resources

Copies in `resources/`, kept where their terms allow it:

- `camt.053.001.02.xsd`, `camt.053.001.08.xsd`, `camt.052.001.02.xsd` and `camt.052.001.08.xsd`:
  the ISO 20022 schemas, as genkgo/camt keeps them
- `ISO20022_MDRPart2_BankToCustomerCashManagement_2018_2019_v1_0.pdf`: the ISO 20022 Message
  Definition Report that defines camt.053.001.08
- `xml-1.0-fifth-edition.html`: [Extensible Markup Language (XML) 1.0 (Fifth Edition)](https://www.w3.org/TR/xml/),
  © W3C, copied under the [W3C Document License](https://www.w3.org/copyright/document-license/)
- `xml-names-1.0-third-edition.html`: [Namespaces in XML 1.0 (Third Edition)](https://www.w3.org/TR/xml-names/),
  under the same license

The ISO 20022 material may be reproduced freely, but these copies aren't the official source. The
sole source of up-to-date ISO 20022 message standards is <https://www.iso20022.org/>.

Specifications that may not be redistributed, or are too large to keep here:

- [Febelfin standards for online banking](https://febelfin.be/en/publications/2023/febelfin-banking-standards-for-online-banking):
  "XML message for statements (CAMT053) - version 2.1", the Belgian subset of camt.053.001.02.
  Febelfin doesn't allow copies without its written consent.
- [ISO 20022 message archive](https://www.iso20022.org/catalogue-messages/iso-20022-messages-archive):
  the Message Definition Report of Payments Maintenance 2009, which defines camt.053.001.02
- [ISO 20022 external code sets](https://www.iso20022.org/catalogue/additional-content-messages/external-code-sets):
  the Bank Transaction Codes in `BkTxCd/Domn` and the other external codes
- [DFÜ-Abkommen Anlage 3](https://www.ebics.de/de/datenformate): the German rules for camt.053.001.08,
  in chapter 7, © Die Deutsche Kreditwirtschaft
- [Swiss Payment Standards, camt.052/053/054](https://www.six-group.com/dam/download/banking-services/standardization/sps/ig-cash-management-sps-2026-en.pdf),
  © SIX
- [Dutch implementation guide for camt.053](https://www.betaalvereniging.nl/en/knowledge-base/standards-in-payments/sepa-implementation-guidelines),
  © Betaalvereniging Nederland

Test data:

- `src/samples/genkgo/`: the camt.053 and camt.052 samples of [genkgo/camt](https://github.com/genkgo/camt)
  (MIT), with what that parser reads from them. Its camt.052 version 01 sample is left out, because
  version 01 has other elements, such as `BkToCstmrAcctRptV01`, and isn't read.
- `src/samples/febelfin.xml`: the examples of the Febelfin guideline as one statement
- `src/samples/w3c.json`: the cases of the [W3C XML Conformance Test Suite](https://www.w3.org/XML/Test/)
  ([xmlts20130923.tar.gz](https://www.w3.org/XML/Test/xmlts20130923.tar.gz)) that `scripts/w3c.ts` picks
