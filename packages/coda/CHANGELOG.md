# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add the multiple file code to the trailer, `multiple_file_code`
- Add the extension zone of an IBAN of a Belgian account number (account structure 2), `extension_zone`
- `toStatements` fills `counterparty.ultimate` with the ultimate debtor (009) of a credit and the ultimate creditor (008) of a debit
- `toStatements` reads the `return` from communication 127 when record 2.2 leaves it blank
- Add `toStatements`, which maps parsed statements to the shared `Statement` and `Transaction` types of `@robinmalfait/bank-statement-core`, with the IBAN of the account and the counterparty
- Add `sniff`, which tells whether a text looks like a CODA file without parsing it

### Changed

- The package is now published as `@robinmalfait/coda-parser`. `coda-parser` gets no new versions

```diff
- import { parse } from 'coda-parser'
+ import { parse } from '@robinmalfait/coda-parser'
```

- Depend on `@robinmalfait/bank-statement-core`
- The type of amount of a coupon (011) is its code, `amount_type`, with its description in `amount_type_description`, so `stringify` writes back a code other than 1 or 2 instead of `0`

```diff
- communication.amount_type // 'dividend'
+ communication.amount_type // 1
+ communication.amount_type_description // 'dividend'
```

- Two-digit years are always 20YY, instead of in the century of the clock when the package is loaded

### Fixed

- Throw when the header's version code isn't `2`, its application code isn't `05` or its zeros aren't zeros, instead of reading another layout as version 2
- Throw when a record is longer than 128 characters, instead of ignoring what comes after position 128
- Throw when a transaction code or the account structure isn't a number, instead of reading a blank account structure as a Belgian account number
- Count blank lines at the start of a file in the line numbers of errors
- Quote only the record identification of an unexpected record in its error, not the whole record
- Errors quote at most 40 characters of a value, such as one that doesn't fit in `stringify`
- Throw when a detail isn't preceded by its total outside a separate application, instead of returning a movement that isn't part of the totals and balances as a transaction
- Throw when the next code of a movement or information record doesn't match the parts that follow it
- Throw when an information record's detail number doesn't go up, instead of only when it repeats the previous one
- Throw when a statement follows a trailer whose multiple file code says it's the last file
- `stringify` throws on an IBAN of a Belgian account number longer than 31 characters, more than 4 lines in communication 002, 004 or 005, and free communications without a new balance, instead of writing what `parse` reads differently or rejects
- `toStatements` recognizes an RF creditor reference with spaces or lowercase letters, and returns it without them
- Remove the padding from the number of communication 103
- `stringify` starts the detail number of a long free communication at 0000 again after 9999, instead of throwing

## [1.0.1] - 2026-12-24

### Fixed

- Throw when a date in a structured communication is incomplete, instead of returning a wrong date

## [1.0.0] - 2026-12-24

### Added

- Add support for CODA 2.7
- Add `stringify` to create the contents of a `.cod` file
- Support files with multiple statements
- Export the `Statement`, `Movement`, `Information` and `Communication` types

### Changed

- `parse` returns an array of statements
- `parse` throws, with the line number, when a file doesn't follow the specification, or when its totals don't add up
- Amounts are whole numbers in thousandths, so you can add them without rounding errors
- Dates are strings instead of `Date` objects, because CODA doesn't specify a timezone
- Details are nested in the movement they belong to, and information in the movement it's about
- Communications always have a `type`: `unstructured`, `structured` or `unknown`

#### Upgrading from 0.0.3

```diff
- let statement = parse(contents)
+ for (let statement of parse(contents)) {
+   // A file can contain multiple statements
+ }

- statement.balance.old.account
+ statement.account

- movement.amount // 2767.82
+ movement.amount / 1000 // 2767.82, `amount` is 2767820

- movement.value_date // Date
+ movement.value_date // '2014-12-25'

- statement.information
+ movement.information

- movement.communication_type // 'unstructured'
- movement.communication // 'Some message'
+ movement.communication.type // 'unstructured'
+ movement.communication.value // 'Some message'

- movement.communication.type // 101
+ movement.communication.code // 101
```

- `statement.movements` only contains the movements themselves. If you filtered out details to calculate a total, you don't have to anymore: these are in `movement.details`.
- `balance.new` is `null` for files without movements.

### Removed

- Remove `record_identification`, `article_code`, `link_code` and `balance.new.account`

### Fixed

- Fix multiple fields that were read from the wrong position or with the wrong number of decimals, e.g. the old balance and the `sequence_number` of movements
- Fix counterparty accounts and unknown dates

[unreleased]: https://github.com/RobinMalfait/bank-statements/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/RobinMalfait/bank-statements/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/RobinMalfait/bank-statements/releases/tag/v1.0.0
