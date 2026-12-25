# Bank statements

Parsers for bank statement exports, published as separate npm packages.

| Package                                                       | Format                                                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [`@robinmalfait/coda-parser`](./packages/coda)                | Belgian CODA (`.cod`) statements, on npm as `coda-parser` until its next release                                  |
| [`@robinmalfait/bank-statement-core`](./packages/core)        | The shared types and helpers for amounts, dates, IBANs and references (not published yet)                         |
| [`@robinmalfait/camt-parser`](./packages/camt)                | ISO 20022 CAMT.053 statements and CAMT.052 reports (not published yet)                                            |
| [`@robinmalfait/csv-parser`](./packages/csv)                  | The CSV exports of banks (not published yet)                                                                      |
| [`@robinmalfait/mt940-parser`](./packages/mt940)              | SWIFT MT940 statements (not published yet)                                                                        |
| [`@robinmalfait/bank-statements`](./packages/bank-statements) | The presets of specific banks, and later reading any export with its format and bank detected (not published yet) |

This repository only holds bank statement formats, such as CODA, CAMT, MT940 and the CSV exports of banks, and presets for how specific banks use them. Parsers for anything else belong elsewhere.

## Development

How the code is written is in [principles](./docs/principles.md), and how the packages fit together
in [architecture](./docs/architecture.md).

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
pnpm format

# Detect the format and bank of real files, and show what each parser read
pnpm inspect path/to/file.csv path/to/other.xml
pnpm inspect path/to/file.csv --sniff
pnpm --silent inspect path/to/file.csv --json
```

`pnpm inspect` in a parser's package reads the files as that format only. `--sniff` shows only the
format, the accounts and how many statements and transactions there are. It takes `--format`,
`--preset`, `--account` and `--currency` too, see [`scripts/inspect.ts`](./scripts/inspect.ts).

Each package has its own version, and its own changelog once it's released. Packages are released
on their own, after the packages they depend on. Every parser depends on
`@robinmalfait/bank-statement-core`, which isn't published yet, so it has to be published first:

```sh
pnpm --filter @robinmalfait/coda-parser publish
git tag @robinmalfait/coda-parser@x.y.z
```
