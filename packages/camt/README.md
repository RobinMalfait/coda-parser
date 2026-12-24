# CAMT parser

Not usable yet. This package will parse ISO 20022 bank statements, starting with CAMT.053 end-of-day statements.

It has to read the `camt.053.001.02` messages that Belgian banks send according to the [Febelfin guidelines](https://febelfin.be/nl/publicaties/2023/febelfin-standaarden-voor-online-bankieren), as well as `camt.053.001.08` and later versions that banks in other countries use.

## Resources

- `resources/xml-1.0-fifth-edition.html`: [Extensible Markup Language (XML) 1.0 (Fifth Edition)](https://www.w3.org/TR/xml/),
  © W3C, copied under the [W3C Document License](https://www.w3.org/copyright/document-license/)
- `resources/xml-names-1.0-third-edition.html`: [Namespaces in XML 1.0 (Third Edition)](https://www.w3.org/TR/xml-names/),
  under the same license
- `src/samples/w3c.json`: the cases of the [W3C XML Conformance Test Suite](https://www.w3.org/XML/Test/)
  ([xmlts20130923.tar.gz](https://www.w3.org/XML/Test/xmlts20130923.tar.gz)) that `scripts/w3c.ts` picks
