# CAMT parser

Not released yet. This package parses ISO 20022 bank-to-customer statements, camt.053, into the
fields their specification has.

```ts
import { parse } from '@robinmalfait/camt-parser'

let message = parse(xml)
message.version // 'camt.053.001.02'
message.statements[0].entries[0].amount // { value: 8850, currency: 'EUR' }
```

It reads `camt.053.001.02`, which Belgian banks send according to the
[Febelfin guidelines](https://febelfin.be/nl/publicaties/2023/febelfin-standaarden-voor-online-bankieren),
as well as `camt.053.001.08` and the versions in between. Elements are read by their name, with or
without a namespace or a prefix. Amounts are whole numbers in thousandths, and a statement whose
summary doesn't match its entries throws.

The XML is read with a reader of our own in `src/xml.ts`, which refuses any `<!DOCTYPE>`.

## Resources

- `resources/camt.053.001.02.xsd` and `resources/camt.053.001.08.xsd`: the ISO 20022 schemas
- `resources/standard-camt053-statement-v2.1.pdf`: the Febelfin guideline
- `src/samples/genkgo/`: the camt.053 samples of [genkgo/camt](https://github.com/genkgo/camt)
  (MIT), with what that parser reads from them
- `src/samples/febelfin.xml`: the examples of the Febelfin guideline as one statement
- `resources/xml-1.0-fifth-edition.html`: [Extensible Markup Language (XML) 1.0 (Fifth Edition)](https://www.w3.org/TR/xml/),
  © W3C, copied under the [W3C Document License](https://www.w3.org/copyright/document-license/)
- `resources/xml-names-1.0-third-edition.html`: [Namespaces in XML 1.0 (Third Edition)](https://www.w3.org/TR/xml-names/),
  under the same license
- `src/samples/w3c.json`: the cases of the [W3C XML Conformance Test Suite](https://www.w3.org/XML/Test/)
  ([xmlts20130923.tar.gz](https://www.w3.org/XML/Test/xmlts20130923.tar.gz)) that `scripts/w3c.ts` picks
